import {type Context, withCancel} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import {copyJson} from "@earendil-works/chord/json";
import type {Api, Model} from "@earendil-works/pi-ai";
import {CodemodeSandbox} from "@earendil-works/pi-codemode";
import {createCodemodeExtension} from "@earendil-works/pi-durable/codemode";
import type {AgentState, EntryId, Harness, Registry, Report} from "@earendil-works/pi-durable";
import {configure, createRegistry, defineExtension, Harness as HarnessFactory, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ForkHistory, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {SessionBusy} from "@supernova/engine/features/chat/lib/active-work";
import {admitCompaction} from "@supernova/engine/features/chat/lib/compaction/admission";
import {durableSettings} from "@supernova/engine/features/chat/lib/durable-settings";
import {navigate, type Navigation} from "@supernova/engine/features/chat/lib/navigation/turns";
import type {PromptResources} from "@supernova/engine/features/chat/lib/prompt/system-prompt";
import {createPromptSections} from "@supernova/engine/features/chat/lib/prompt/system-prompt";
import {getConversation, getConversationView, getEntries, getState} from "@supernova/engine/features/chat/lib/storage/reads";
import {initializeSession, SessionStateDoc} from "@supernova/engine/features/chat/persistence/state";
import {isTurnStart} from "@supernova/engine/features/chat/lib/transcript/history-pages";
import {startTurn, type TurnSetup} from "@supernova/engine/features/chat/lib/turns/admission";
import type {MessagePreparation} from "@supernova/engine/features/chat/lib/user-message/prepare";
import {Transcript} from "@supernova/engine/features/chat/natives/transcript";
import {createCodingTools} from "@supernova/engine/features/chat/tools/coding";
import type {SessionExtension} from "@supernova/engine/features/chat/tools/prompted-tool";
import type {Settings} from "@supernova/engine/features/settings/contract";
import {durableStorage} from "@supernova/engine/lib/chord/store";

export interface SessionFileSetup extends MessagePreparation {
  readonly settings: () => Settings;
  readonly resources: () => PromptResources;
  readonly extensions: () => readonly SessionExtension[];
}

interface OpenSession extends SessionFileSetup {
  readonly sessionId: string;
  /** The session host's store: one host, so one writer, per session. */
  readonly store: ChordStore;
  readonly onUnanswered?: (message: string) => void;
  readonly onReport: (report: Report) => void;
  readonly onEntriesCommitted?: (at: string) => void;
  /** Once per send, after its message is placed. */
  readonly onPlaced: (model: Model<Api>, contentParts: SendMessagePayload["contentParts"]) => void;
}

export class SessionFile {
  public readonly transcript: Transcript;
  private readonly preparation: TurnSetup;
  private readonly sandbox: CodemodeSandbox;
  private readonly codemode: SessionExtension;
  private readonly onPlaced: OpenSession["onPlaced"];
  // Preparation runs before Durable has the message, so only this process knows a send is in progress.
  private cancelPreparation?: () => void;
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private builtIn: readonly SessionExtension[] = [];

  private constructor(input: OpenSession, harness: Harness, registry: Registry, env: NodeExecutionEnv) {
    const {cwd, models, skills, images, settings} = input;
    // Workers and WASM are only loaded when a script starts. Keep the heap cap stable for replay.
    this.sandbox = new CodemodeSandbox({memoryLimitBytes: 64 * 1024 * 1024});
    this.codemode = createCodemodeExtension({sandbox: this.sandbox, models: false});
    this.preparation = {cwd, models, skills, images, settings, codemode: this.codemode};
    this.onPlaced = input.onPlaced;
    this.harness = harness;
    this.registry = registry;
    this.env = env;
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
        settings: durableSettings(input.settings),
        env: () => env,
        onReport: input.onReport,
      },
      context
    );
    const file = new SessionFile(input, harness, registry, env);
    file.replaceSetup(input);
    await harness.root(context, {agent: {cwd: input.cwd}});
    // An absent address cannot be observed: the state document exists from the start.
    await harness.commit((tx) => initializeSession(tx, input.sessionId), context);
    // Observe before resume: a recovered run has no caller waiting for its settlement.
    harness.observeCommits({
      advance: ({changes}) => {
        let entries = false;
        for (const change of changes) {
          if (change.type === "entry") entries = true;
          if (change.type !== "submission" || change.value.type !== "input" || change.value.status !== "unanswered") continue;
          const {reason, detail} = change.value;
          // Aborts are intentional and provider failures already appear in the turn.
          if (reason !== "aborted" && reason !== "model_error") {
            queueMicrotask(() => input.onUnanswered?.(typeof detail === "string" ? detail : `The message was not answered (${reason}).`));
          }
        }
        if (entries) queueMicrotask(() => input.onEntriesCommitted?.(new Date().toISOString()));
      },
      end: () => undefined,
    });
    harness.resume();
    return file;
  }

  private replaceSetup(setup: SessionFileSetup): void {
    this.builtIn = [
      defineExtension({name: "coding-tools", tools: createCodingTools({settings: setup.settings, images: setup.images})}),
      defineExtension({name: "prompt", sections: createPromptSections({cwd: setup.cwd, resources: setup.resources})}),
      this.codemode,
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
      const model = await startTurn(this.harness, this.preparation, input, preparation.context);
      this.onPlaced(model, input.contentParts);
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

  public async navigate(input: Navigation, context: Context): Promise<void> {
    this.rejectDuringPreparation();
    await navigate(this.harness, this.preparation.cwd, input, context);
  }

  public async historyUntil(turnId: string, context: Context): Promise<ForkHistory> {
    const state = await getState(this.harness, context);
    const shown = await getEntries(this.harness, state.conversation, {}, context);
    const turn = shown.findIndex((entry) => isTurnStart(entry) && String(entry.id) === turnId);
    if (turn < 0) throw new Error("This message cannot be forked.");
    const next = shown.findIndex((entry, index) => index > turn && isTurnStart(entry));

    const agent = (await getConversationView(this.harness, state.conversation, context)).docs["pi.agent"] as AgentState | undefined;
    const entries = shown.filter((entry, index) => (next < 0 || index < next) && entry.kind !== "pi.system");
    const model = agent?.model ? {provider: agent.model.provider, modelId: agent.model.modelId, thinkingLevel: agent.thinkingLevel ?? "off"} : undefined;
    // Documents reject `undefined`.
    return copyJson({entries, ...(model ? {model} : {})}, {omitUndefinedProperties: true}) as unknown as ForkHistory;
  }

  public async importHistory(seed: ForkHistory, context: Context): Promise<void> {
    const root = await getConversation(this.harness, ROOT_CONVERSATION_ID, context);
    const ids = new Map<number, number>();
    await root.commit(async (tx) => {
      // Undo reads the agent as of the copied entry, so a later configuration would be lost.
      if (seed.model) {
        const {provider, modelId, thinkingLevel} = seed.model;
        await configure(tx, root.id, {model: {provider, modelId}, thinkingLevel: thinkingLevel as NonNullable<AgentState["thinkingLevel"]>});
      }
      let lastCopiedTurnId: EntryId | undefined;
      for (const entry of seed.entries) {
        const head = entry.head === undefined ? undefined : entry.head === entry.id ? "self" : ids.get(entry.head);
        const copied = await tx.appendEntry(root.id, {
          kind: entry.kind,
          ...(entry.model ? {model: entry.model} : {}),
          ...(entry.data === undefined ? {} : {data: entry.data}),
          ...(head === undefined ? {} : {head: head as EntryId | "self"}),
        });
        ids.set(entry.id, copied.id);
        if (isTurnStart(copied)) lastCopiedTurnId = copied.id;
      }
      if (lastCopiedTurnId !== undefined) (await tx.doc(SessionStateDoc)).lastCopiedTurnId = lastCopiedTurnId;
    }, context);
  }

  public async close(context: Context): Promise<void> {
    this.cancelPreparation?.();
    await this.harness.close(context);
    await this.sandbox.close();
    await this.env.cleanup(context);
  }

  private rejectDuringPreparation(): void {
    if (this.cancelPreparation) throw new SessionBusy();
  }
}
