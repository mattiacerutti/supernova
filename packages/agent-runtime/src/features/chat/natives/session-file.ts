import {type Context, withCancel} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import type {AgentState, EntryId, Harness, Registry, Report} from "@earendil-works/pi-durable";
import {createRegistry, defineExtension, Harness as HarnessFactory, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ForkSeed, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import {createTurnTask, TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {startTurn} from "@supernova/agent-runtime/features/chat/lib/turns/admission";
import {activeTask, idleSession, SessionBusy} from "@supernova/agent-runtime/features/chat/lib/commands/admission";
import {admitCompaction} from "@supernova/agent-runtime/features/chat/lib/commands/compaction";
import {createNavigationTask, NAVIGATION_TASK, type Navigation, navigationError} from "@supernova/agent-runtime/features/chat/lib/checkpoints/navigation";
import type {MessagePreparation} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";
import {type TurnCheckpoints, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import {createCodingTools} from "@supernova/agent-runtime/features/chat/tools/coding";
import {engineSettings} from "@supernova/agent-runtime/features/chat/lib/engine-settings";
import {getConversation, getConversationView, getEntries, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import type {PromptResources} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {createPromptSections} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {Transcript} from "@supernova/agent-runtime/features/chat/natives/transcript";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {durableStorage} from "@supernova/agent-runtime/lib/chord/store";
import type {Settings} from "@supernova/agent-runtime/features/settings/contract";

export interface SessionFileSetup extends MessagePreparation {
  readonly settings: () => Settings;
  readonly resources: () => PromptResources;
  readonly extensions: () => readonly SessionExtension[];
}

interface OpenSession extends SessionFileSetup {
  readonly sessionId: string;
  /** The session host's store: one host, so one writer, per session. */
  readonly store: ChordStore;
  readonly checkpoints: CheckpointStore;
  readonly onReport: (report: Report) => void;
  readonly onEntriesCommitted?: (at: string) => void;
}

export class SessionFile {
  public readonly transcript: Transcript;
  private readonly preparation: MessagePreparation;
  // Stop is available before the prepared message belongs to Durable.
  private cancelPreparation?: () => void;
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private readonly turn: ReturnType<typeof createTurnTask>;
  private readonly navigation: ReturnType<typeof createNavigationTask>;
  private builtIn: readonly SessionExtension[] = [];

  private constructor(input: OpenSession, harness: Harness, registry: Registry, env: NodeExecutionEnv) {
    this.preparation = input;
    this.harness = harness;
    this.registry = registry;
    this.env = env;
    this.turn = createTurnTask(input.sessionId, input.cwd, input.checkpoints);
    this.navigation = createNavigationTask(harness, input.sessionId, input.cwd, input.checkpoints);
    this.transcript = new Transcript({harness, models: input.models});
  }

  public static async open(input: OpenSession, context: Context): Promise<SessionFile> {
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
    const file = new SessionFile(input, harness, registry, env);
    file.replaceSetup(input);
    await harness.root(context, {agent: {cwd: input.cwd}});
    // An absent address cannot be observed: the state document exists from the start.
    await harness.commit(async (tx) => {
      await sessionDraft(tx);
    }, context);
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
      defineExtension({name: NAVIGATION_TASK, tasks: [this.navigation]}),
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

  public async send(input: SendMessagePayload, context: Context): Promise<void> {
    if (this.cancelPreparation) throw new SessionBusy();
    const preparation = withCancel(context);
    this.cancelPreparation = preparation.cancel;
    try {
      await startTurn(this.harness, this.turn, this.preparation, input, preparation.context);
    } finally {
      this.cancelPreparation = undefined;
      preparation.cancel();
    }
  }

  public async compact(model: ModelReference, context: Context): Promise<void> {
    if (this.cancelPreparation) throw new SessionBusy();
    const taskId = await this.harness.commit((tx) => admitCompaction(tx, this.preparation.models, model), context);
    const {outcome} = (await this.harness.waitForTask(taskId, context)).state;
    if (outcome.status === "aborted") return;
    if (outcome.status !== "completed") throw new Error(outcome.error?.message ?? `Compaction ${outcome.status}.`);
    const {submissionId} = outcome.result;
    if (submissionId !== undefined) await (await this.harness.submission(submissionId, context))?.wait(context);
  }

  public async stop(context: Context, archive: boolean): Promise<void> {
    this.cancelPreparation?.();
    await (await getConversation(this.harness, (await getState(this.harness, context)).conversation, context)).abort(context);
    if (!archive) return;
    // Conversation.abort skips background work. Drain navigation before releasing checkpoint refs.
    const navigation = await this.harness.commit((tx) => activeTask(tx, NAVIGATION_TASK), context);
    if (navigation !== undefined) await this.harness.waitForTask(navigation, context);
  }

  public async navigate(input: Navigation, context: Context): Promise<void> {
    if (this.cancelPreparation) throw new SessionBusy();
    const id = await this.harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      // Stop must not interrupt a restore, and a new process must never replay it with old force consent.
      return tx.createTask(this.navigation, input, {ownership: {kind: "conversation"}, conversationId: conversation, background: true, abandonOnRestart: true});
    }, context);
    const {outcome} = (await this.harness.waitForTask(id, context)).state;
    if (outcome.status === "failed") throw navigationError(outcome.error);
    if (outcome.status !== "completed") throw new Error("Checkpoint navigation was interrupted.");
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
    // Documents reject `undefined`.
    return JSON.parse(JSON.stringify({entries: [...entries], checkpoints, ...(model ? {model} : {})})) as ForkSeed;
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
      Object.assign((await sessionDraft(tx)).checkpoints, checkpoints);
    }, context);

    if (seed.model) {
      const {provider, modelId, thinkingLevel} = seed.model;
      await root.configure({model: {provider, modelId}, thinkingLevel: thinkingLevel as NonNullable<AgentState["thinkingLevel"]>}, context);
    }
  }

  public async close(context: Context): Promise<void> {
    this.cancelPreparation?.();
    await this.harness.close(context);
    await this.env.cleanup(context);
  }
}
