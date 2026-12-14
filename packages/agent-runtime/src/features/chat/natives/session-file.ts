import type {Context} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import type {ImageContent, Models, TextContent} from "@earendil-works/pi-ai";
import type {AgentState, CompactionResult, Conversation, ConversationId, EntryId, Harness, Registry, Report} from "@earendil-works/pi-durable";
import {AgentDoc, createRegistry, defineExtension, Harness as HarnessFactory, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import type {ForkSeed} from "@supernova/contracts/services/chat/procedures";
import {CheckpointConflictError, CheckpointInheritedError, CheckpointUncapturedError} from "@supernova/contracts/services/chat/procedures";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {createTurnTask, TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {hasActiveWork, startTurn} from "@supernova/agent-runtime/features/chat/lib/turns/admission";
import type {CheckpointRef, SessionState, TurnCheckpoints, TurnPosition} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {SessionStateDoc, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {dropRedo} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import {createCodingTools} from "@supernova/agent-runtime/features/chat/tools/coding";
import {engineSettings} from "@supernova/agent-runtime/features/chat/lib/engine-settings";
import {getConversation, getConversationView, getEntries, getFirstEntryId, getLastEntryId, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import type {PromptResources} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {createPromptSections} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {Transcript} from "@supernova/agent-runtime/features/chat/natives/transcript";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {durableStorage} from "@supernova/agent-runtime/lib/chord/store";
import type {Settings} from "@supernova/agent-runtime/features/settings/contract";

export interface SessionFileSetup {
  readonly cwd: string;
  readonly models: Models;
  readonly settings: () => Settings;
  readonly images: ImageProcessor | undefined;
  readonly resources: () => PromptResources;
  readonly extensions: () => readonly SessionExtension[];
}

export interface SessionModel {
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevel: string;
}

function strictJson<T>(value: T): T {
  // Documents reject `undefined`.
  return JSON.parse(JSON.stringify(value)) as T;
}

export class SessionFile {
  public readonly transcript: Transcript;
  private readonly sessionId: string;
  private readonly cwd: string;
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private readonly checkpoints: CheckpointStore;
  private readonly turn: ReturnType<typeof createTurnTask>;
  private builtIn: readonly SessionExtension[] = [];

  private constructor(input: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly models: Models;
    readonly harness: Harness;
    readonly registry: Registry;
    readonly env: NodeExecutionEnv;
    readonly checkpoints: CheckpointStore;
  }) {
    this.sessionId = input.sessionId;
    this.cwd = input.cwd;
    this.harness = input.harness;
    this.registry = input.registry;
    this.env = input.env;
    this.checkpoints = input.checkpoints;
    this.turn = createTurnTask(input.sessionId, input.cwd, input.checkpoints);
    this.transcript = new Transcript({harness: input.harness, models: input.models});
  }

  public static async open(
    input: SessionFileSetup & {
      readonly sessionId: string;
      /** The session host's store: one host, so one writer, per session. */
      readonly store: ChordStore;
      readonly checkpoints: CheckpointStore;
      readonly onReport: (report: Report) => void;
      readonly onEntriesCommitted?: (at: string) => void;
    },
    context: Context
  ): Promise<SessionFile> {
    // The shell is the environment's, chosen once per open: a `shellPath` edit applies when the session opens again.
    const env = new NodeExecutionEnv({cwd: input.cwd, shellPath: input.settings().shellPath});
    const registry = createRegistry();
    const harness = await HarnessFactory.open(
      await durableStorage(input.store, context),
      {
        models: input.models,
        registry,
        settings: engineSettings(input.settings),
        env: () => env,
        onReport: input.onReport,
      },
      context
    );

    const file = new SessionFile({sessionId: input.sessionId, cwd: input.cwd, models: input.models, harness, registry, env, checkpoints: input.checkpoints});
    file.replaceSetup(input);

    await harness.root(context, {agent: {cwd: input.cwd}});
    // An absent address cannot be observed: the state document exists from the start.
    await file.update(() => undefined, context);
    const reportEntries = input.onEntriesCommitted;
    if (reportEntries) {
      harness.observeCommits({
        advance: ({changes}) => {
          if (!changes.some((change) => change.type === "entry")) return;
          const at = new Date().toISOString();
          queueMicrotask(() => reportEntries(at));
        },
        end: () => undefined,
      });
    }
    harness.resume();

    return file;
  }

  public replaceSetup(setup: SessionFileSetup): void {
    this.builtIn = [
      defineExtension({name: TURN_TASK, tasks: [this.turn]}),
      defineExtension({name: "coding-tools", tools: createCodingTools({settings: setup.settings, images: setup.images})}),
      defineExtension({name: "prompt", sections: createPromptSections({cwd: setup.cwd, resources: setup.resources})}),
    ];
    this.replaceExtensions(setup.extensions());
  }

  /** Installs `extensions` beside the built-in ones and uninstalls the rest. */
  public replaceExtensions(more: readonly SessionExtension[]): void {
    // A same-named `install` replaces in place, so this is also how a reload swaps code; running work keeps the old.
    const extensions = [...this.builtIn, ...more];
    for (const extension of extensions) this.registry.install(extension);

    const names = new Set(extensions.map((extension) => extension.name));
    for (const extension of this.registry.snapshot().installed()) {
      if (!names.has(extension.name)) this.registry.uninstall(extension);
    }
  }

  public send(
    input: {
      readonly content: string | (TextContent | ImageContent)[];
      readonly contentParts: readonly UserMessageContentPart[];
      readonly captureCheckpoint: boolean;
      readonly model: SessionModel;
    },
    context: Context
  ): Promise<void> {
    return startTurn(this.harness, this.turn, {...input, agent: agentChange(input.model)}, context);
  }

  public async compact(model: SessionModel, context: Context): Promise<void> {
    const conversation = await this.harness.commit(async (tx) => {
      const state = (await tx.doc(SessionStateDoc)) as unknown as SessionState;
      await dropRedo(tx, state);
      return state.conversation;
    }, context);
    const target = await getConversation(this.harness, conversation, context);
    await target.configure(agentChange(model), context);
    const taskId = await target.compact(undefined, context);
    const {outcome} = (await this.harness.waitForTask(taskId, context)).state;
    if (outcome.status === "aborted") return;
    if (outcome.status !== "completed") throw new Error(outcome.error?.message ?? `Compaction ${outcome.status}.`);

    const {submissionId} = outcome.result as CompactionResult;
    if (submissionId !== undefined) await (await this.harness.submission(submissionId, context))?.wait(context);
  }

  public async stop(context: Context): Promise<void> {
    await (await getConversation(this.harness, (await getState(this.harness, context)).conversation, context)).abort(context);
  }

  public async isRunning(context: Context): Promise<boolean> {
    return this.harness.commit(hasActiveWork, context);
  }

  /**
   * Undo, redo and revert: shows the first `target(position)` turns of the current and undone ones together. Restores
   * the workspace to the checkpoint there first, then moves to a conversation that ends there: one that
   * already ends there, else a fork.
   */
  public async navigate(force: boolean, target: (position: {readonly turns: readonly TurnPosition[]; readonly active: number}) => number, context: Context): Promise<void> {
    const state = await getState(this.harness, context);
    const fullConversation = state.redoConversation ?? state.conversation;
    const end = await getLastEntryId(this.harness, state.conversation, context);
    const turns = turnPositions(await getEntries(this.harness, fullConversation, {}, context), state.checkpoints);
    const active = turns.filter((turn) => end !== undefined && Number(turn.turnId) <= end).length;

    const count = target({turns, active});
    const boundary = count < active ? turns[count]?.checkpoints?.before : turns[count - 1]?.checkpoints?.after;
    // An unfinished turn can still have its before-tree recorded as the current workspace in older sessions.
    const unfinished = active === turns.length && !turns.at(-1)?.checkpoints?.after;
    // Restore first: a failed restore leaves the session where it was.
    if (boundary?.status === "captured") await this.restore(boundary, unfinished ? undefined : state.workspaceCheckpoint, force);

    const fullEnd = await getLastEntryId(this.harness, fullConversation, context);
    const point = count >= turns.length ? (fullEnd ?? null) : (turns[count - 1]?.endId ?? null);
    const conversation =
      point === (fullEnd ?? null) ? fullConversation : point === (end ?? null) ? state.conversation : await this.conversationEndingAt(fullConversation, point, context);
    // One commit, so no frame shows a recorded fork the session is not on yet.
    await this.update((draft) => {
      draft.conversation = conversation;
      if (conversation === fullConversation) delete draft.redoConversation;
      else draft.redoConversation = fullConversation;
      if (conversation !== fullConversation) draft.forks[String(point)] = conversation;
      if (boundary) draft.workspaceCheckpoint = boundary;
      else delete draft.workspaceCheckpoint;
    }, context);
  }

  public async forkSeed(turnId: string, context: Context): Promise<ForkSeed> {
    const state = await getState(this.harness, context);
    const shown = await getEntries(this.harness, state.conversation, {}, context);
    const turn = turnPositions(shown, state.checkpoints).find((candidate) => candidate.turnId === turnId);
    if (!turn) throw new Error("This message cannot be forked.");

    const agent = (await getConversationView(this.harness, state.conversation, context)).docs["pi.agent"] as AgentState | undefined;
    const entries = shown.filter((entry) => entry.id <= turn.endId && entry.kind !== "pi.system");
    const checkpoints = Object.fromEntries(entries.flatMap((entry) => (state.checkpoints[String(entry.id)] ? [[String(entry.id), state.checkpoints[String(entry.id)]!]] : [])));
    const model = agent?.model ? {provider: agent.model.provider, modelId: agent.model.modelId, thinkingLevel: agent.thinkingLevel ?? "off"} : undefined;
    return strictJson({entries: [...entries], checkpoints, ...(model ? {model} : {})});
  }

  public async seed(seed: ForkSeed, context: Context): Promise<void> {
    const root = await getConversation(this.harness, ROOT_CONVERSATION_ID, context);
    const ids = new Map<number, number>();
    await root.commit(async (tx) => {
      const checkpoints: Record<string, TurnCheckpoints> = {};
      for (const entry of seed.entries) {
        const head = entry.head === undefined ? undefined : entry.head === entry.id ? "self" : ids.get(entry.head);
        const copied = await tx.appendEntry(root.id, {
          kind: entry.kind,
          ...(entry.model ? {model: entry.model} : {}),
          ...(entry.data === undefined ? {} : {data: entry.data}),
          ...(head === undefined ? {} : {head: head as EntryId | "self"}),
        });
        ids.set(entry.id, copied.id);
        const record = seed.checkpoints[String(entry.id)] as TurnCheckpoints | undefined;
        if (record) checkpoints[String(copied.id)] = record;
      }
      Object.assign(((await tx.doc(SessionStateDoc)) as unknown as SessionState).checkpoints, checkpoints);
    }, context);

    if (seed.model) await root.configure(agentChange(seed.model), context);
  }

  public async close(context: Context): Promise<void> {
    await this.harness.close(context);
    await this.env.cleanup(context);
  }

  private async restore(boundary: CheckpointRef, workspaceCheckpoint: CheckpointRef | undefined, force: boolean): Promise<void> {
    // A fork copies the history, not the workspace snapshots behind it.
    if (boundary.sessionId !== this.sessionId) throw new CheckpointInheritedError({message: "This message came from the session this one was forked from."});
    const workspaceCaptured = workspaceCheckpoint?.status === "captured" && workspaceCheckpoint.sessionId === this.sessionId;
    if (!workspaceCaptured && !force) {
      throw new CheckpointUncapturedError({message: "The current checkpoint has no workspace snapshot. Restoring may discard uncaptured changes."});
    }

    try {
      await this.checkpoints.restore({
        checkpointId: boundary.checkpointId,
        force,
        fromCheckpointId: workspaceCaptured ? workspaceCheckpoint.checkpointId : undefined,
        projectRoot: this.cwd,
        sessionId: this.sessionId,
      });
    } catch (cause) {
      if (cause instanceof CheckpointConflictError) throw cause;
      throw new Error("Failed to restore workspace checkpoint.");
    }
  }

  private async update(change: (state: SessionState) => void, context: Context): Promise<void> {
    await this.harness.commit(async (tx) => {
      change((await tx.doc(SessionStateDoc)) as unknown as SessionState);
    }, context);
  }

  /**
   * `fullConversation` up to `point` (`null`: before its first entry): a fork navigation made, else a new one. Entry IDs
   * are session-wide, so any conversation ending at `point` has the same history.
   */
  private async conversationEndingAt(fullConversation: ConversationId, point: number | null, context: Context): Promise<ConversationId> {
    const known = (await getState(this.harness, context)).forks[String(point)];
    // A send since then made it grow past `point`.
    if (known !== undefined && ((await getLastEntryId(this.harness, known, context)) ?? null) === point) return known;

    const created =
      point === null
        ? await this.harness.createConversation({ownership: {kind: "ownerless"}, agent: {cwd: this.cwd}}, context)
        : await (await getConversation(this.harness, fullConversation, context)).fork(point as EntryId, {ownership: {kind: "ownerless"}}, context);
    // Before the first turn there is no entry to fork at: the new conversation takes the agent as that turn began.
    if (point === null) await this.copyAgent(fullConversation, created, context);
    return created.id;
  }

  private async copyAgent(from: ConversationId, to: Conversation, context: Context): Promise<void> {
    const first = await getFirstEntryId(this.harness, from, context);
    const agent = first === undefined ? undefined : await this.harness.snapshotAsOf(AgentDoc, from, first as EntryId, context);
    if (agent?.model) await to.configure({model: agent.model, thinkingLevel: agent.thinkingLevel ?? "off"}, context);
  }
}

function agentChange(model: SessionModel) {
  return {model: {provider: model.provider, modelId: model.modelId}, thinkingLevel: model.thinkingLevel as NonNullable<AgentState["thinkingLevel"]>};
}
