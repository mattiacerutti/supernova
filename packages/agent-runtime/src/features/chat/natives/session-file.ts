import {randomUUID} from "node:crypto";
import type {Context} from "@earendil-works/chord/context";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import type {ImageContent, Models, TextContent} from "@earendil-works/pi-ai";
import type {AgentState, CompactionResult, Conversation, ConversationId, EntryId, Harness, Registry} from "@earendil-works/pi-durable";
import {AgentDoc, ConversationBusy, createRegistry, defineExtension, Harness as HarnessFactory, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import type {ForkSeed} from "@supernova/contracts/services/chat/procedures";
import {CheckpointConflictError, CheckpointInheritedError, CheckpointUncapturedError} from "@supernova/contracts/services/chat/procedures";
import type {UserEntryData, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {CheckpointRef, CheckpointStatus, SessionState, TurnCheckpoints, TurnPosition} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {SessionStateDoc, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import {createCodingTools} from "@supernova/agent-runtime/features/chat/tools/coding";
import {engineSettings} from "@supernova/agent-runtime/features/chat/lib/engine-settings";
import {getConversation, getConversationView, getEntries, getFirstEntryId, getLastEntryId, getLastTurn, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import type {PromptResources} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {createPromptSections} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import type {TurnStart} from "@supernova/agent-runtime/features/chat/lib/checkpoints/turn-start";
import {createTurnStartExtension} from "@supernova/agent-runtime/features/chat/lib/checkpoints/turn-start";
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

export interface SentMessage {
  readonly answered: () => Promise<{readonly status: string; readonly reason?: string; readonly detail?: unknown}>;
}

function strictJson<T>(value: T): T {
  // Documents reject `undefined`.
  return JSON.parse(JSON.stringify(value)) as T;
}

function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, {once: true});
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export class SessionFile {
  public readonly transcript: Transcript;
  private readonly sessionId: string;
  private readonly cwd: string;
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private readonly checkpoints: CheckpointStore;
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
    this.transcript = new Transcript({harness: input.harness, models: input.models});
  }

  public static async open(
    input: SessionFileSetup & {
      readonly sessionId: string;
      /** The session host's store: one host, so one writer, per session. */
      readonly store: ChordStore;
      readonly checkpoints: CheckpointStore;
      readonly onReport: (error: unknown) => void;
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
      defineExtension({name: "coding-tools", tools: createCodingTools({settings: setup.settings, images: setup.images})}),
      defineExtension({name: "prompt", sections: createPromptSections({cwd: setup.cwd, resources: setup.resources})}),
      createTurnStartExtension((turn, context) => this.recordTurnStart(turn, context)),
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

  public async send(
    input: {
      readonly content: string | (TextContent | ImageContent)[];
      readonly contentParts: readonly UserMessageContentPart[];
      readonly captureCheckpoint: boolean;
      readonly model: SessionModel;
    },
    context: Context
  ): Promise<SentMessage> {
    const conversation = await this.conversationFor(input.model, context);
    const previous = userEntryData(await getLastTurn(this.harness, conversation.id, undefined, context));
    const data: UserEntryData = {
      contentParts: [...input.contentParts],
      turnIndex: (previous?.turnIndex ?? -1) + 1,
      ...(input.captureCheckpoint ? {} : {captureCheckpoint: false as const}),
    };

    let submission;
    try {
      submission = await conversation.submit({type: "input", content: input.content, whenBusy: "reject", entry: {kind: USER_ENTRY_KIND, data: strictJson(data) as never}}, context);
      const placed = await submission.status(context);
      if (placed.type !== "input" || placed.entry === undefined) throw new Error("The message was not placed.");
    } catch (error) {
      throw error instanceof ConversationBusy ? new Error("Session already has active work.") : error;
    }

    return {answered: () => submission.wait(context)};
  }

  public async compact(model: SessionModel, context: Context): Promise<void> {
    const taskId = await (await this.conversationFor(model, context)).compact(undefined, context);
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
    const view = await getConversationView(this.harness, (await getState(this.harness, context)).conversation, context);
    return view.docs["pi.live"]?.run !== undefined;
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
    const snapshotAt = (position: number) => (position < turns.length ? turns[position]?.checkpoints?.before : turns[position - 1]?.checkpoints?.after);
    const boundary = snapshotAt(count);
    const restoring = boundary?.status === "captured";
    // A fork copies the history, not the workspace snapshots behind it.
    if (restoring && boundary.sessionId !== this.sessionId) throw new CheckpointInheritedError({message: "This message came from the session this one was forked from."});

    const latest = turns.at(-1);
    const leavingEnd = active === turns.length && count < active && latest !== undefined && latest.checkpoints?.after === undefined;
    const endCapture = leavingEnd ? await this.checkpoint(latest.checkpoints?.capture ?? true) : undefined;
    const current = endCapture ?? snapshotAt(active);

    // Restore first: a failed restore leaves the session where it was.
    if (restoring) await this.restore(boundary, current, force);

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
      const record = endCapture && draft.checkpoints[latest!.turnId];
      if (record) draft.checkpoints[latest!.turnId] = strictJson({...record, after: endCapture});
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

    if (seed.model) await this.configure(root, seed.model, context);
  }

  public async close(context: Context): Promise<void> {
    await this.harness.close(context);
    await this.env.cleanup(context);
  }

  private async recordTurnStart(turn: TurnStart, context: Context): Promise<void> {
    const turnId = String(turn.entryId);
    // Durable asks again after a crash: the snapshot is keyed by the turn.
    if ((await getState(this.harness, context)).checkpoints[turnId]) return;

    const record = (before: CheckpointRef, recordContext: Context) =>
      this.update((state) => {
        state.checkpoints[turnId] ??= strictJson({capture: turn.captureCheckpoint, before} satisfies TurnCheckpoints);
      }, recordContext);
    const capturing = this.checkpoint(turn.captureCheckpoint, `turn-${turnId}`);
    try {
      await record(await abortable(capturing, context.abortSignal), context);
    } catch (error) {
      // Stop ends the wait, not git.
      if (context.abortSignal?.aborted) void capturing.then((before) => record(before, BACKGROUND_CONTEXT)).catch(() => undefined);
      throw error;
    }
  }

  private async checkpoint(capture: boolean, checkpointId: string = randomUUID()): Promise<CheckpointRef> {
    const status: CheckpointStatus = !capture
      ? "disabled"
      : await this.checkpoints
          .capture({checkpointId, projectRoot: this.cwd, sessionId: this.sessionId})
          .then(() => "captured" as const)
          .catch(() => "failed" as const);
    return {checkpointId, sessionId: this.sessionId, status};
  }

  private async restore(boundary: CheckpointRef, current: CheckpointRef | undefined, force: boolean): Promise<void> {
    const currentCaptured = current?.status === "captured" && current.sessionId === this.sessionId;
    if (!currentCaptured && !force) {
      throw new CheckpointUncapturedError({message: "The current checkpoint has no workspace snapshot. Restoring may discard uncaptured changes."});
    }

    try {
      await this.checkpoints.restore({
        checkpointId: boundary.checkpointId,
        force,
        fromCheckpointId: currentCaptured ? current.checkpointId : undefined,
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

  private async configure(conversation: Conversation, model: SessionModel, context: Context): Promise<void> {
    await conversation.configure(
      {model: {provider: model.provider, modelId: model.modelId}, thinkingLevel: model.thinkingLevel as NonNullable<AgentState["thinkingLevel"]>},
      context
    );
  }

  private async conversationFor(model: SessionModel, context: Context): Promise<Conversation> {
    const {conversation, redoConversation} = await getState(this.harness, context);
    // Acting on the shown turns drops the undone ones and their checkpoints: nothing reaches them again.
    if (redoConversation !== undefined) {
      const end = await getLastEntryId(this.harness, conversation, context);
      await this.update((state) => {
        for (const turnId of Object.keys(state.checkpoints)) if (end === undefined || Number(turnId) > end) delete state.checkpoints[turnId];
        delete state.redoConversation;
      }, context);
    }

    const target = await getConversation(this.harness, conversation, context);
    await this.configure(target, model, context);
    return target;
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
    if (agent?.model) await this.configure(to, {provider: agent.model.provider, modelId: agent.model.modelId, thinkingLevel: agent.thinkingLevel ?? "off"}, context);
  }
}
