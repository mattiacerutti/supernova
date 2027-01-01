import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {isDeepStrictEqual} from "node:util";
import type {Api, AssistantMessage as PiAssistantMessage, Context as PiContext, FauxProviderHandle, Model, ModelsSimpleStreamOptions, Provider} from "@earendil-works/pi-ai";
import {fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall, InMemoryModelsStore} from "@earendil-works/pi-ai";
import type {Resources, Skill} from "@supernova/engine/features/workspace/lib/prompt/resources";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {Watchable} from "@earendil-works/chord";
import {openStore, sqliteBackend} from "@earendil-works/chord";
import {openNodeSqliteDatabase} from "@earendil-works/chord/sqlite/node";
import {createModels} from "@earendil-works/pi-ai/models";
import {createRegistry, Harness} from "@earendil-works/pi-durable";
import {durableStorage, STORE_FILE} from "@supernova/engine/lib/chord/store";
import {Providers} from "@supernova/engine/features/providers/natives/providers";
import type {SettingsData} from "@supernova/engine/features/settings/lib/schema";
import type {SessionState} from "@supernova/engine/features/chat/persistence/state";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import {SessionStateDoc} from "@supernova/engine/features/chat/persistence/state";
import {expectGranted} from "@supernova/engine/lib/chord/principals";
import {SessionHostsNative} from "@supernova/engine/hosts/contract";
import {CatalogOperations, CatalogNative, SessionStatusNative, SessionStatusState} from "@supernova/engine/features/catalog/contract";
import type {StatusChange} from "@supernova/engine/features/catalog/natives/session-status";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";
import type {CompactSessionPayload, LoadHistoryPayload, RevertToMessagePayload, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ChatOwner} from "@supernova/contracts/services/chat/services";
import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {SessionStatuses} from "@supernova/contracts/services/catalog/services";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {CatalogService} from "@supernova/contracts/services/catalog/services";
import type {
  ArchiveSessionPayload,
  CreateSessionPayload,
  ForkSessionPayload,
  SessionIdPayload,
  PinSessionPayload,
  RenameSessionPayload,
  SearchSessionsPayload,
} from "@supernova/contracts/services/catalog/procedures";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import type {AssistantMessage} from "@supernova/contracts/services/chat/schemas";
import {waitUntil} from "@tests/support/async";
import {startTestServerHost} from "@tests/support/server-host";

export {fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, waitUntil};
export type {PiAssistantMessage, PiContext};

async function follow<T>(source: Watchable<T>, listener: (value: T) => void): Promise<() => void> {
  const watch = await source.watch(BACKGROUND_CONTEXT);
  listener(watch.value);
  watch.start(async (call) => {
    if (call.kind === "value") listener(call.value);
  });
  return () => void watch.stop();
}

export interface Observation {
  readonly versions: ChatView[];
  readonly board: SessionStatuses[];
  readonly stop: () => void;
}

export function turnContents(session: Pick<ChatView, "entries">) {
  return session.entries.items.flatMap((entry) => {
    const user = userEntryData(entry);
    return user ? [user.contentParts] : [];
  });
}

export function undoneContents(session: Pick<ChatView, "undone">) {
  return turnContents({entries: session.undone});
}

export function turnIds(session: Pick<ChatView, "entries">): string[] {
  return session.entries.items.flatMap((entry) => (userEntryData(entry) ? [String(entry.id)] : []));
}

export function assistantTexts(session: Pick<ChatView, "entries">): string[] {
  return session.entries.items.flatMap((entry) => {
    const message = entry.model?.[0];
    if (entry.kind !== "pi.assistant" || message?.role !== "assistant") return [];
    return [(message as AssistantMessage).content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}
export const selectedPiModel = {
  api: "faux:test" as Api,
  baseUrl: "https://faux.local",
  contextWindow: 200_000,
  cost: {cacheRead: 0, cacheWrite: 0, input: 0, output: 0},
  id: "claude-sonnet",
  input: ["text", "image"] as const,
  maxTokens: 8192,
  name: "Claude Sonnet",
  provider: "anthropic",
  reasoning: true,
};
export const selectedModelReference: ModelReference = {id: "claude-sonnet", providerId: "anthropic", thinkingLevel: "high"};

export const imageAttachment = {
  contentBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  id: "image-1",
  kind: "image" as const,
  mime: "image/png",
  name: "diagram.png",
  size: 12,
  type: "attachment" as const,
};

/** The faux provider as the provider a test's models list it: its models, a stored key, and a name. */
function fauxAnthropic(faux: FauxProviderHandle): Provider {
  return {...faux.provider, name: "Anthropic", auth: {apiKey: {name: "Anthropic API key", resolve: async () => ({auth: {apiKey: "faux-key"}})}}};
}

export async function createPiTestRuntime(input?: {
  readonly tokensPerSecond?: number;
  /** The global settings.json; `setSettings` changes it as a user edits the file. */
  readonly settings?: SettingsData;
  readonly skillContentByPath?: Readonly<Record<string, string>>;
  readonly skills?: readonly Skill[];
  /** The data root; a test that restarts the server passes the same one twice. */
  readonly root?: string;
  /** More providers besides the faux Anthropic, as built-in ones. */
  readonly providers?: readonly Provider[];
  /** Pi extension files, as the global settings' `extensions` list. */
  readonly extensionPaths?: readonly string[];
}) {
  const root = input?.root ?? mkdtempSync(join(tmpdir(), "supernova-root-"));
  const sessionStorageRoot = join(root, "sessions");
  const defaultProjectRoot = mkdtempSync(join(tmpdir(), "supernova-test-project-")).split(sep).join("/");
  const setSettings = (settings: SettingsData) =>
    writeFileSync(join(root, "settings.json"), JSON.stringify({...settings, ...(input?.extensionPaths ? {extensions: input.extensionPaths} : {})}));
  if (input?.settings || input?.extensionPaths) setSettings(input?.settings ?? {});
  const faux = fauxProvider({
    api: selectedPiModel.api,
    models: [
      {
        contextWindow: selectedPiModel.contextWindow,
        cost: selectedPiModel.cost,
        id: selectedPiModel.id,
        input: [...selectedPiModel.input],
        maxTokens: selectedPiModel.maxTokens,
        name: selectedPiModel.name,
        reasoning: selectedPiModel.reasoning,
      },
    ],
    provider: selectedPiModel.provider,
    ...(input?.tokensPerSecond ? {tokenSize: {max: 8, min: 4}, tokensPerSecond: input.tokensPerSecond} : {}),
  });
  let refreshCount = 0;
  // A test stubs `titles.next` to change the generated title or make it fail.
  const titles = {next: async (): Promise<string> => "Generated title"};
  let providers: Providers | undefined;
  const providersOf = (): Providers => {
    const created = new Providers({
      modelsStore: new InMemoryModelsStore(),
      modelsPath: join(root, "models.json"),
      providers: [fauxAnthropic(faux), ...(input?.providers ?? [])],
    });
    // Tests never reach the network; the refresh that would is counted.
    const refresh = created.refresh.bind(created);
    created.refresh = async (options) => {
      if (options?.allowNetwork) refreshCount++;
      return refresh({...options, allowNetwork: false});
    };
    // The title request would take the faux response a test scripted for its first turn.
    const completeSimple = created.models.completeSimple.bind(created.models);
    created.models.completeSimple = async (model: Model<Api>, context: PiContext, options?: ModelsSimpleStreamOptions) =>
      context.systemPrompt?.startsWith("Generate a concise title") ? fauxAssistantMessage(await titles.next()) : completeSimple(model, context, options);
    providers = created;
    return created;
  };
  let loadCount = 0;
  const resources: Resources = {
    load: async () => {
      loadCount++;
      return {contextFiles: [], skills: input?.skills ?? []};
    },
    listSkills: async () => input?.skills ?? [],
    readSkillContent: async (skill) => {
      const content = input?.skillContentByPath?.[skill.filePath];
      if (content === undefined) throw new Error(`Missing test skill content for ${skill.filePath}`);
      return content;
    },
  };

  const server = await startTestServerHost({root, providers: providersOf, resources});
  await providers!.refresh({allowNetwork: false});
  const ctx = BACKGROUND_CONTEXT;
  const owner = server.client;
  const host = server.serverHost.host;
  // The server's own natives, as its objects reach them.
  const catalog = (await host.registry(CatalogNative, ctx)).value!.value;
  const statusNative = (await host.registry(SessionStatusNative, ctx)).value!.value;
  const sessionHosts = (await host.registry(SessionHostsNative, ctx)).value!.value;
  const status = await host.get(SessionStatusState, {}, ctx);
  const sessionOperations = await host.get(CatalogOperations, {}, ctx);

  // The operations as the server runs them, without a browser's call.
  const operations = {
    create: (payload: CreateSessionPayload) => sessionOperations.create(payload, ctx),
    archive: (payload: ArchiveSessionPayload) => sessionOperations.archive(payload, ctx),
  };

  // What the server's own objects read and do, for tests that check them beside the client's view.
  const store = {
    find: async (sessionId: string): Promise<SessionRecord | undefined> => catalog.find(sessionId),
    exists: async (sessionId: string): Promise<boolean> => catalog.find(sessionId) !== undefined,
    record: async (sessionId: string) => catalog.summary(sessionId),
    delete: (sessionId: string) => catalog.delete({sessionId}),
    changeStatus: async (sessionId: string, change: StatusChange) => statusNative.change(sessionId, change),
  };

  const reports: string[] = [];
  const seen = new Set<string>();
  const stopReports = await follow(status.statuses, (statuses) => {
    for (const entry of Object.values(statuses.sessions)) {
      for (const notice of entry.notices) {
        if (seen.has(notice.id)) continue;
        seen.add(notice.id);
        reports.push(notice.extensionPath ? `Extension ${notice.extensionPath} ${notice.message}` : notice.message);
      }
    }
  });
  const sessionsOwner = await owner.get(CatalogService, {clientId: "tests"}, ctx);

  // An unknown session's route waits instead of failing, so this checks the catalog first.
  const withChat = async <T>(sessionId: string, call: (chat: ChatOwner) => Promise<T>): Promise<T> => {
    const record = catalog.find(sessionId);
    if (!record) throw new Error("Session not found.");
    const chat = await owner.get(ChatService, {sessionId, conversationId: record.conversation}, ctx);
    try {
      return await call(expectGranted(chat, "owner"));
    } finally {
      chat.release();
    }
  };
  const committed = async (sessionId: string) => {
    // A second, read-only connection: the session's host is its store's only writer. Without a lock wait: SQLite's
    // wait is synchronous and would hold the session's own commits on this thread.
    const db = await openNodeSqliteDatabase(join(sessionStorageRoot, sessionId, STORE_FILE), {mode: "read-only", busyTimeoutMs: 0});
    const readStore = await openStore(sqliteBackend(db), ctx);
    const viewer = await Harness.open(await durableStorage(readStore, ctx), {models: createModels(), registry: createRegistry(), readOnly: true}, ctx);
    try {
      const state = (await viewer.snapshot(SessionStateDoc, ctx)) as SessionState | undefined;
      if (!state) return undefined;
      const conversation = await viewer.conversation(state.conversation, ctx);
      const recentEntries = (await conversation?.entries({}, 8, undefined, ctx))?.items.filter((entry) => entry.kind !== "pi.system") ?? [];
      return {state, lastEntryId: recentEntries[0]?.id, recentEntries} as const;
    } finally {
      await viewer.close(ctx);
      await readStore.close(ctx);
    }
  };
  // A read that meets the session's write lock fails at once; the next one runs after the commit.
  const readCommitted = async (sessionId: string) => {
    let read: Awaited<ReturnType<typeof committed>>;
    await waitUntil(async () => {
      read = await committed(sessionId);
    });
    return read;
  };

  const chat = {
    sendMessage: ({sessionId, ...input}: SendMessagePayload & {readonly sessionId: string}) => withChat(sessionId, (chat) => chat.send(input, ctx)),
    compact: ({sessionId, ...input}: CompactSessionPayload & {readonly sessionId: string}) => withChat(sessionId, (chat) => chat.compact(input, ctx)),
    // A navigation's document follows its reply, once the conversation it moved to is attached.
    undo: ({sessionId}: SessionIdPayload) =>
      navigated(
        sessionId,
        withChat(sessionId, (chat) => chat.undo(ctx))
      ),
    redo: ({sessionId}: SessionIdPayload) =>
      navigated(
        sessionId,
        withChat(sessionId, (chat) => chat.redo(ctx))
      ),
    revertToMessage: ({sessionId, ...input}: RevertToMessagePayload & {readonly sessionId: string}) =>
      navigated(
        sessionId,
        withChat(sessionId, (chat) => chat.revert(input, ctx))
      ),
    loadHistory: ({sessionId, ...input}: LoadHistoryPayload & {readonly sessionId: string}) => withChat(sessionId, (chat) => chat.history(input, ctx)),
    current: (sessionId: string): Promise<ChatView> => withChat(sessionId, async (chat) => chat.view.value),
    // Pi extensions.
    reloadExtensions: async () => {
      await sessionHosts.reload();
    },
    stop: async (sessionId: string) => {
      await sessionHosts.release(sessionId, {abort: false});
    },
    dispose: () => server.close(),
  };

  const sessionsFeature = {
    create: async (payload: CreateSessionPayload) => {
      await sessionsOwner.create(payload, ctx);
      return chat.current(payload.id);
    },
    abort: (payload: SessionIdPayload) => sessionsOwner.abort(payload, ctx),
    fork: (payload: ForkSessionPayload) => sessionsOwner.fork(payload, ctx),
    rename: (payload: RenameSessionPayload) => sessionsOwner.rename(payload, ctx),
    get: ({sessionId}: SessionIdPayload) => chat.current(sessionId),
    record: ({sessionId}: SessionIdPayload) => store.record(sessionId),
    pin: (payload: PinSessionPayload) => sessionsOwner.pin(payload, ctx),
    archive: (payload: ArchiveSessionPayload) => sessionsOwner.archive(payload, ctx),
    exists: ({sessionId}: SessionIdPayload) => store.exists(sessionId),
    // The open session file must close first: Windows refuses to delete it.
    delete: async ({sessionId}: SessionIdPayload) => {
      await sessionHosts.release(sessionId, {abort: false});
      await store.delete(sessionId);
    },
  };

  const list = async (projectPath: string, depth = 100): Promise<SessionSummary[]> => {
    const view = await owner.get(CatalogService, {clientId: `list:${crypto.randomUUID()}`}, ctx);
    try {
      await view.showProject({projectPath, depth}, ctx);
      // The view's state reaches this client after the call's result.
      await waitUntil(() => {
        if (view.view.value.projects[projectPath]?.loading !== false) throw new Error("The window has not arrived yet.");
      });
      return [...view.view.value.projects[projectPath]!.items];
    } finally {
      view.release();
    }
  };

  const search = async (payload: SearchSessionsPayload) => (await sessionsOwner.search(payload, ctx)).sessions;

  const observe = async (sessionId: string): Promise<Observation> => {
    const record = catalog.find(sessionId);
    if (!record) throw new Error("Session not found.");
    const versions: ChatView[] = [];
    const board: SessionStatuses[] = [];
    const chat = expectGranted(await owner.get(ChatService, {sessionId, conversationId: record.conversation}, ctx), "owner");
    const stopTranscript = await follow(chat.view, (value) => void versions.push(value));
    const stopBoard = await follow(sessionsOwner.statuses, (value) => void board.push(value));
    return {
      versions,
      board,
      stop: () => {
        stopTranscript();
        stopBoard();
        chat.release();
      },
    };
  };

  const observeWhile = async (sessionId: string, work: () => Promise<unknown>, settled: (observation: Observation) => void | Promise<void> = () => undefined) => {
    const observation = await observe(sessionId);
    try {
      await work();
      await waitUntil(() => settled(observation));
      return observation;
    } finally {
      observation.stop();
    }
  };

  const settled = async (sessionId: string, timeoutMs = 10_000): Promise<void> => {
    await waitUntil(
      async () => {
        const session = await chat.current(sessionId);
        if (session.live.run) throw new Error("Session is still running.");
        await showsCurrentConversation(sessionId, (await committed(sessionId))?.lastEntryId);
      },
      {timeoutMs}
    );
  };

  const showsCurrentConversation = async (sessionId: string, lastEntryId: number | undefined) => {
    if ((await chat.current(sessionId)).entries.items.at(-1)?.id !== lastEntryId) throw new Error("The document does not show the current conversation yet.");
  };

  const navigated = async <T>(sessionId: string, command: Promise<T>): Promise<T> => {
    const result = await command;
    const lastEntryId = (await readCommitted(sessionId))?.lastEntryId;
    await waitUntil(() => showsCurrentConversation(sessionId, lastEntryId));
    return result;
  };

  const lastError = (sessionId: string) => sessionsOwner.statuses.value.sessions[sessionId]?.notices.findLast((notice) => notice.level === "error")?.message ?? null;

  const sendMessage = async (
    messageInput: Omit<SendMessagePayload, "contentParts"> & {readonly sessionId: string; readonly contentParts?: SendMessagePayload["contentParts"]; readonly message?: string}
  ) => {
    const {message, ...payload} = messageInput;
    const observation = await observeWhile(
      payload.sessionId,
      async () => {
        await chat.sendMessage({contentParts: message ? [{text: message, type: "text"}] : [], ...payload});
        await settled(payload.sessionId);
      },
      async (seen) => {
        if (!isDeepStrictEqual(seen.versions.at(-1), await chat.current(payload.sessionId))) throw new Error("The final value was not delivered yet.");
      }
    );
    // A status entry leaves once idle with nothing to show; the last error is read once its notice landed.
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {versions: observation.versions, board: observation.board, session: observation.versions.at(-1)!, error: lastError(payload.sessionId)};
  };

  const createSession = async (projectPath = defaultProjectRoot) => {
    const id = crypto.randomUUID();
    await sessionsFeature.create({id, projectPath});
    return {info: {id, cwd: projectPath}};
  };

  const appendConversation = async (sessionId: string, options?: {readonly assistantText?: string; readonly requestText?: string}) => {
    faux.setResponses([fauxAssistantMessage(options?.assistantText ?? "Existing response")]);
    await sendMessage({message: options?.requestText ?? "Existing request", modelReference: selectedModelReference, sessionId});
  };

  return {
    statuses: () => sessionsOwner.statuses.value,
    reports,
    appendConversation,
    createSession,
    lastError,
    observe,
    observeWhile,
    defaultProjectRoot,
    store,
    faux,
    get loadCount() {
      return loadCount;
    },
    providers: providers!,
    models: providers!.models,
    credentials: providers!.stored.credentials,
    list,
    search,
    operations,
    server,
    get refreshCount() {
      return refreshCount;
    },
    resources,
    chat,
    sessionStorageRoot,
    sendMessage,
    settled,
    setSettings,
    sessions: sessionsFeature,
    titles,
    readCommitted,
    unregister: async () => {
      stopReports();
      sessionsOwner.release();
      status.release();
      sessionOperations.release();
      await server.close();
      if (!input?.root) rmSync(root, {force: true, recursive: true});
      rmSync(defaultProjectRoot, {force: true, recursive: true});
    },
  };
}
