import type {Context} from "@earendil-works/chord/context";
import type {ChordStore} from "@earendil-works/chord";
import {copyJson} from "@earendil-works/chord/json";
import type {Api, Model} from "@earendil-works/pi-ai";
import {CodemodeSandbox} from "@earendil-works/pi-codemode";
import {createCodemodeExtension} from "@earendil-works/pi-durable/codemode";
import type {AgentState, ConversationId, EntryId, LiveState, Observer, Harness, Registry, Report} from "@earendil-works/pi-durable";
import {
  AgentDoc,
  LiveDoc,
  InboxDoc,
  configure,
  createRegistry,
  defineExtension,
  Harness as HarnessFactory,
  ROOT_CONVERSATION_ID,
  ToolTask,
  type ToolTaskInput,
} from "@earendil-works/pi-durable";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import type {ForkHistory, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {getValidatedSession, mainSession} from "@supernova/engine/features/chat/lib/active-work";
import {admitCompaction} from "@supernova/engine/features/chat/lib/compaction/admission";
import {durableSettings} from "@supernova/engine/features/chat/lib/durable-settings";
import {navigate, type Navigation} from "@supernova/engine/features/chat/lib/navigation/turns";
import {createPromptSections} from "@supernova/engine/features/chat/lib/prompt/system-prompt";
import {getConversation, getEntries, getLastTurn, getState} from "@supernova/engine/features/chat/lib/storage/reads";
import {initializeSession, type SessionState, SessionStateDoc} from "@supernova/engine/features/chat/persistence/state";
import {isTurnStart} from "@supernova/engine/features/chat/lib/transcript/history-pages";
import {agentFor, authorizedModel} from "@supernova/engine/features/chat/lib/model-selection";
import {isPendingInput} from "@supernova/engine/features/chat/lib/turns/pending";
import {Inbox} from "@supernova/engine/features/chat/natives/inbox";
import type {MessagePreparation} from "@supernova/engine/features/chat/lib/user-message/prepare";
import {Transcript} from "@supernova/engine/features/chat/natives/transcript";
import {subagents} from "@supernova/engine/features/chat/tools/subagents/extension";
import {createCodingTools} from "@supernova/engine/features/chat/tools/coding";
import type {SessionExtension} from "@supernova/engine/features/chat/tools/prompted-tool";
import type {Settings} from "@supernova/engine/features/settings/contract";
import {durableStorage} from "@supernova/engine/lib/chord/store";

export interface SessionFileSetup extends MessagePreparation {
  readonly cwd: string;
  readonly settings: () => Settings;
  readonly extensions: () => readonly SessionExtension[];
}

interface OpenSession extends SessionFileSetup {
  readonly sessionId: string;
  /** The session host's store: one host, so one writer, per session. */
  readonly store: ChordStore;
  readonly onLive?: (live: LiveState, sentAt?: number) => void;
  readonly onUnanswered?: (message: string) => void;
  readonly onReport: (report: Report) => void;
  readonly onEntriesCommitted?: (at: string) => void;
  /** Only immediate placement can supply the session's initial title. */
  readonly onPlaced: (model: Model<Api>, contentParts: SendMessagePayload["contentParts"]) => void;
}

export class SessionFile {
  public readonly inbox: Inbox;

  private readonly models: SessionFileSetup["models"];
  private readonly codemode: readonly SessionExtension[];
  private readonly sandbox: CodemodeSandbox;
  private readonly onPlaced: OpenSession["onPlaced"];
  private readonly harness: Harness;
  private readonly registry: Registry;
  private readonly env: NodeExecutionEnv;
  private builtIn: readonly SessionExtension[] = [];

  private constructor(input: OpenSession, harness: Harness, registry: Registry, env: NodeExecutionEnv) {
    const {prompt, models, images, settings} = input;
    // Workers and WASM are only loaded when a script starts. Keep the heap cap stable for replay.
    this.sandbox = new CodemodeSandbox({memoryLimitBytes: 64 * 1024 * 1024});
    const codemode = createCodemodeExtension({sandbox: this.sandbox, models: false});

    this.models = models;
    this.codemode = [codemode, subagents(input.sessionId, codemode)];
    this.inbox = new Inbox(harness, {prompt, models, images, settings, codemode: this.codemode});

    this.onPlaced = input.onPlaced;
    this.harness = harness;
    this.registry = registry;
    this.env = env;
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
    let main = await harness.commit((tx) => initializeSession(tx, input.sessionId), context);
    await file.inbox.recover(main, context);

    const initial = await harness.snapshot(LiveDoc, main, context);
    const sentAt = initial?.run ? (await getLastTurn(harness, main, initial.run.first, context))?.model?.[0]?.timestamp : undefined;
    input.onLive?.(initial ?? {}, sentAt);

    // Observe before resume: a recovered run has no caller waiting for its settlement.
    harness.observeCommits({
      advance: ({changes}) => {
        // A commit can also create the new main conversation. Durable doesn't order changes within it.
        for (const change of changes) {
          if (change.type === "document" && change.kind === "change" && change.record.kind === SessionStateDoc.definition.kind) main = change.value.conversation as ConversationId;
        }
        let entries = false;
        let live: LiveState | undefined;
        let placedAt: number | undefined;
        for (const change of changes) {
          if (change.type === "entry") {
            entries = true;
            if (change.value.conversationId === main && isTurnStart(change.value)) placedAt = change.value.model?.[0]?.timestamp;
          }
          if (change.type === "document" && change.kind === "change" && change.record.kind === LiveDoc.definition.kind && change.conversationId === main)
            live = change.value as LiveState;
          if (change.type !== "submission" || change.value.conversationId !== main || change.value.type !== "input" || change.value.status !== "unanswered") continue;
          const {reason, detail} = change.value;
          // Aborts are intentional and provider failures already appear in the turn.
          if (reason !== "aborted" && reason !== "model_error" && reason !== "run_failed") {
            queueMicrotask(() => input.onUnanswered?.(typeof detail === "string" ? detail : `The message was not answered (${reason}).`));
          }
        }
        if (live) queueMicrotask(() => input.onLive?.(live, placedAt));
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
      defineExtension({name: "prompt", sections: createPromptSections(setup.cwd, setup.prompt)}),
      ...this.codemode,
      this.inbox.delivery(),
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

  public observeState(observer: Observer<SessionState>, context: Context) {
    return this.harness.observeDoc(SessionStateDoc, observer, context);
  }

  public isSubagent(target: ConversationId, context: Context): Promise<boolean> {
    return this.harness.commit(async (tx) => {
      const owner = (await tx.conversation(target))?.owner;
      if (!owner) return false;
      const task = await tx.task(owner.taskId);
      if (task?.kind !== ToolTask.definition.name || task.conversationId !== owner.conversationId) return false;
      const input = task.input as ToolTaskInput;
      return input.kind === "nested" && input.call.name === "agent" && input.parent === task.owner;
    }, context);
  }

  public transcript(target: ConversationId): Transcript {
    return new Transcript(target, {harness: this.harness, models: this.models});
  }

  public async send(target: ConversationId, input: SendMessagePayload, context: Context): Promise<void> {
    const model = await this.inbox.send(target, input, context);
    if (model) this.onPlaced(model, input.contentParts);
  }

  public async selectModel(target: ConversationId, reference: ModelReference, context: Context) {
    const model = await authorizedModel(this.models, reference, context);

    await this.harness.commit(async (tx) => {
      this.inbox.assertNotPreparing();
      await mainSession(tx, target);

      const {items} = await tx.doc(InboxDoc, target);
      if (!model.input.includes("image") && items.some((item) => isPendingInput(item) && typeof item.content !== "string" && item.content.some((part) => part.type === "image")))
        throw new Error("This model cannot accept queued images.");

      await configure(tx, target, agentFor(model, reference.thinkingLevel));
    }, context);
  }

  public async compact(target: ConversationId, model: ModelReference, context: Context): Promise<void> {
    this.inbox.assertNotPreparing();
    const taskId = await this.harness.commit((tx) => admitCompaction(tx, target, this.models, model), context);

    const {outcome} = (await this.harness.waitForTask(taskId, context)).state;
    if (outcome.status === "aborted") return;
    if (outcome.status !== "completed") throw new Error(outcome.error?.message ?? `Compaction ${outcome.status}.`);
    const {submissionId} = outcome.result;
    if (submissionId !== undefined) await (await this.harness.submission(submissionId, context))?.wait(context);
  }

  public async abort(target: ConversationId, context: Context): Promise<void> {
    this.inbox.cancelPreparation(target);
    await (await getConversation(this.harness, target, context)).abort(context);
  }

  public async navigate(target: ConversationId, input: Navigation, context: Context): Promise<void> {
    this.inbox.assertNotPreparing();
    await navigate(this.harness, target, this.env.cwd, input, context);
  }

  public async history(turnId: string, context: Context): Promise<ForkHistory> {
    const state = await getState(this.harness, context);
    const live = await this.harness.snapshot(LiveDoc, state.conversation, context);
    const shown = await getEntries(this.harness, state.conversation, {}, context);

    const turn = shown.findIndex((entry) => isTurnStart(entry) && String(entry.id) === turnId);
    if (turn < 0 || (live?.run?.first !== undefined && shown[turn]!.id >= live.run.first)) throw new Error("This message cannot be forked.");

    const next = shown.findIndex((entry, index) => index > turn && isTurnStart(entry));

    const agent = await this.harness.snapshot(AgentDoc, state.conversation, context);
    const entries = shown.filter((entry, index) => (next < 0 || index < next) && entry.kind !== "pi.system");
    const model = agent?.model ? {provider: agent.model.provider, modelId: agent.model.modelId, thinkingLevel: agent.thinkingLevel ?? "off"} : undefined;
    // Documents reject `undefined`.
    return copyJson({entries, ...(model ? {model} : {})}, {omitUndefinedProperties: true}) as unknown as ForkHistory;
  }

  public async seed(seed: ForkHistory, context: Context): Promise<void> {
    this.inbox.assertNotPreparing();
    const root = await getConversation(this.harness, ROOT_CONVERSATION_ID, context);
    const ids = new Map<number, number>();
    await root.commit(async (tx) => {
      const state = await getValidatedSession(tx, root.id);
      if (state.redoConversation !== undefined || (await tx.latestEntryId(root.id)) !== undefined) throw new Error("Cannot seed a non-empty session.");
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
      if (lastCopiedTurnId !== undefined) state.lastCopiedTurnId = lastCopiedTurnId;
    }, context);
  }

  public async close(context: Context): Promise<void> {
    this.inbox.cancelPreparation();
    await this.harness.close(context);
    await this.sandbox.close();
    await this.env.cleanup(context);
  }
}
