import {type Context, withCancel} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import {copyJson} from "@earendil-works/chord/json";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {AgentState, EntryId, Harness, Registry, Report} from "@earendil-works/pi-durable";
import {createRegistry, defineExtension, Harness as HarnessFactory, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ForkSeed, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import {activeTask, NAVIGATION_TASK, SessionBusy, TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/active-work";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/lib/checkpoints/store";
import {admitCompaction} from "@supernova/agent-runtime/features/chat/lib/compaction/admission";
import {engineSettings} from "@supernova/agent-runtime/features/chat/lib/engine-settings";
import {admitNavigation} from "@supernova/agent-runtime/features/chat/lib/navigation/admission";
import {createNavigationTask, type Navigation, navigationError, type NavigationTask} from "@supernova/agent-runtime/features/chat/lib/navigation/task";
import type {PromptResources} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {createPromptSections} from "@supernova/agent-runtime/features/chat/lib/prompt/system-prompt";
import {getConversation, getConversationView, getEntries, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {type TurnCheckpoints, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import {startTurn} from "@supernova/agent-runtime/features/chat/lib/turns/admission";
import {createTurnTask, type TurnTask} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import type {MessagePreparation} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";
import {Transcript} from "@supernova/agent-runtime/features/chat/natives/transcript";
import {createCodingTools} from "@supernova/agent-runtime/features/chat/tools/coding";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import type {Settings} from "@supernova/agent-runtime/features/settings/contract";
import {durableStorage} from "@supernova/agent-runtime/lib/chord/store";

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
  /** Once per send, after its message is placed. */
  readonly onPlaced: (model: Model<Api>, contentParts: SendMessagePayload["contentParts"]) => void;
}

export class SessionFile {
  public readonly transcript: Transcript;
  private readonly preparation: MessagePreparation;
  private readonly onPlaced: OpenSession["onPlaced"];
  // Preparation runs before Durable has the message, so only this process knows a send is in progress.
  private cancelPreparation?: () => void;
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private readonly turn: TurnTask;
  private readonly navigation: NavigationTask;
  private builtIn: readonly SessionExtension[] = [];

  private constructor(input: OpenSession, harness: Harness, registry: Registry, env: NodeExecutionEnv) {
    const {cwd, models, skills, images, settings} = input;
    this.preparation = {cwd, models, skills, images, settings};
    this.onPlaced = input.onPlaced;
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
    this.rejectDuringPreparation();
    const preparation = withCancel(context);
    this.cancelPreparation = preparation.cancel;
    try {
      const onPlaced = (model: Model<Api>) => this.onPlaced(model, input.contentParts);
      await startTurn({harness: this.harness, task: this.turn, preparation: this.preparation, onPlaced}, input, preparation.context);
    } finally {
      this.cancelPreparation = undefined;
      preparation.cancel();
    }
  }

  public async compact(model: ModelReference, context: Context): Promise<void> {
    this.rejectDuringPreparation();
    const taskId = await this.harness.commit((tx) => admitCompaction(tx, this.preparation.models, model), context);
    const {outcome} = (await this.harness.waitForTask(taskId, context)).state;
    if (outcome.status === "aborted") return;
    if (outcome.status !== "completed") throw new Error(outcome.error?.message ?? `Compaction ${outcome.status}.`);
    const {submissionId} = outcome.result;
    if (submissionId !== undefined) await (await this.harness.submission(submissionId, context))?.wait(context);
  }

  public async stop(context: Context): Promise<void> {
    this.cancelPreparation?.();
    await (await getConversation(this.harness, (await getState(this.harness, context)).conversation, context)).abort(context);
  }

  /** Stop skips a restore, which runs in the background so Stop can't interrupt it. */
  public async finishRestore(context: Context): Promise<void> {
    const navigation = await this.harness.commit((tx) => activeTask(tx, NAVIGATION_TASK), context);
    if (navigation !== undefined) await this.harness.waitForTask(navigation, context);
  }

  public async navigate(input: Navigation, context: Context): Promise<void> {
    this.rejectDuringPreparation();
    const id = await this.harness.commit((tx) => admitNavigation(tx, this.navigation, input), context);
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
    return copyJson({entries: [...entries], checkpoints, ...(model ? {model} : {})}, {omitUndefinedProperties: true}) as unknown as ForkSeed;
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

  private rejectDuringPreparation(): void {
    if (this.cancelPreparation) throw new SessionBusy();
  }
}
