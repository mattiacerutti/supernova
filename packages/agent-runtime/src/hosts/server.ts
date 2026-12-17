import {join} from "node:path";
import type {Host, PluginFacet, ChordStore} from "@earendil-works/chord";
import {createHost} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import {createNodePhotonImages} from "@earendil-works/pi-durable/images/node";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {ServerHost} from "@supernova/contracts/lib/protocol";
import {TERMINAL_CLOSED_CODE} from "@supernova/contracts/services/workspace/schemas";
import {inactiveBusy} from "@supernova/agent-runtime/features/chat/contract";
import {chatFacet} from "@supernova/agent-runtime/features/chat/facet";
import type {Resources} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
import {createResources} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {FileCheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {SupernovaTools} from "@supernova/agent-runtime/features/chat/tools/web-fetch/tool";
import {extensionsFacet} from "@supernova/agent-runtime/features/extensions/facet";
import {PiExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";
import {foldersFacet} from "@supernova/agent-runtime/features/folders/facet";
import {providersFacet} from "@supernova/agent-runtime/features/providers/facet";
import {applyHttpProxySettings, configureHttpDispatcher} from "@supernova/agent-runtime/lib/http";
import {MODELS_FILE} from "@supernova/agent-runtime/features/providers/lib/custom/file";
import {Providers} from "@supernova/agent-runtime/features/providers/natives/providers";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {SessionOperations, SessionsNative, SessionStatusNative} from "@supernova/agent-runtime/features/sessions/contract";
import {sessionsFacet} from "@supernova/agent-runtime/features/sessions/facet";
import {settingsFacet} from "@supernova/agent-runtime/features/settings/facet";
import {SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";
import {TerminalsNative} from "@supernova/agent-runtime/features/workspace/contract";
import {workspaceFacet} from "@supernova/agent-runtime/features/workspace/facet";
import type {TerminalSocket} from "@supernova/agent-runtime/features/workspace/natives/terminal/terminal-viewer";
import type {TerminalAdmission, Terminals} from "@supernova/agent-runtime/features/workspace/natives/terminal/terminals";
import type {RuntimePaths} from "@supernova/agent-runtime/hosts/contract";
import type {ProcessInstances} from "@supernova/agent-runtime/hosts/facet";
import {serverHostFacet, sessionHostFacet} from "@supernova/agent-runtime/hosts/facet";
import {SessionHosts} from "@supernova/agent-runtime/hosts/session";
import {openHostStore} from "@supernova/agent-runtime/lib/chord/store";
import {FileLockedError, lockFile} from "@supernova/agent-runtime/lib/file-lock";
import {migrateUserData} from "@supernova/agent-runtime/migrations/user-data/migrate";

export interface ServerHostOptions {
  readonly root: string;
  /** Tests only. */
  readonly providers?: () => Providers;
  readonly checkpointStore?: CheckpointStore;
  readonly resources?: Resources;
  readonly home?: () => string;
}

export interface TerminalSockets {
  readonly admit: (token: string) => Promise<TerminalAdmission>;
  readonly connect: (token: string, socket: TerminalSocket) => Promise<void>;
}

export interface ServerHostHandle {
  readonly host: Host<RuntimePrincipal>;
  readonly terminals: TerminalSockets;
  readonly close: () => Promise<void>;
}

const LOCK_FILE = "supernova.lock";
/** A restarting server may still be exiting. */
const LOCK_WAIT_MS = 1_000;

const SERVER_FEATURES: readonly PluginFacet<RuntimePrincipal>[] = [
  // Pi extensions.
  {name: "@supernova/extensions", facet: extensionsFacet},
  {name: "@supernova/folders", facet: foldersFacet},
  {name: "@supernova/providers", facet: providersFacet},
  {name: "@supernova/sessions", facet: sessionsFacet},
  {name: "@supernova/settings", facet: settingsFacet},
  {name: "@supernova/workspace", facet: workspaceFacet},
];

async function lockRoot(root: string): Promise<() => void> {
  try {
    return await lockFile(join(root, LOCK_FILE), {waitMs: LOCK_WAIT_MS});
  } catch (error) {
    if (error instanceof FileLockedError) throw new Error(`Another Supernova server is using ${root}.`, {cause: error});
    throw error;
  }
}

export async function startServerHost(options: ServerHostOptions): Promise<ServerHostHandle> {
  const unlock = await lockRoot(options.root);
  try {
    return await startLockedServerHost(options, unlock);
  } catch (error) {
    unlock();
    throw error;
  }
}

async function images(): Promise<ImageProcessor | undefined> {
  return createNodePhotonImages().catch((error: unknown) => {
    console.warn("[runtime] Images cannot be resized or converted:", error);
    return undefined;
  });
}

async function startLockedServerHost(options: ServerHostOptions, unlock: () => void): Promise<ServerHostHandle> {
  const {root} = options;
  const serverStore = await openHostStore(join(root, "server"), BACKGROUND_CONTEXT);
  try {
    return await startServer(options, serverStore, unlock);
  } catch (error) {
    await serverStore.close(BACKGROUND_CONTEXT).catch(() => undefined);
    throw error;
  }
}

async function startServer(options: ServerHostOptions, serverStore: ChordStore, unlock: () => void): Promise<ServerHostHandle> {
  const {root} = options;
  // Before any host: the migration is the store's only writer while it runs.
  const migration = await migrateUserData({root, serverStore});
  if (migration) console.info(`[migration] ${JSON.stringify(migration)}`);
  for (const failed of migration?.sessions.failed ?? []) console.error(`[migration] Session ${failed.id} keeps its old file: ${failed.error}`);

  const paths: RuntimePaths = {
    sessionsRoot: join(root, "sessions"),
    worktreesRoot: join(root, "worktrees"),
  };
  const settings = new SettingsFiles(root);
  const global = settings.current();
  applyHttpProxySettings(global.httpProxy);
  configureHttpDispatcher(global.httpIdleTimeoutMs);

  const providers = options.providers?.() ?? new Providers({modelsPath: join(root, MODELS_FILE)});
  const home = options.home ?? (() => process.env.HOME || process.env.USERPROFILE || "");
  const instances: ProcessInstances = {
    providers,
    settings,
    chat: {
      resources: options.resources ?? createResources({home}),
      checkpointStore: options.checkpointStore ?? new FileCheckpointStore(join(root, "checkpoints")),
      extensions: [SupernovaTools],
      images: await images(),
    },
    piExtensions: new PiExtensions({root, providers}),
  };

  const host = createHost<RuntimePrincipal>({
    address: ServerHost(),
    principal: {kind: "server"},
    store: serverStore,
    onError: (error) => console.error("[runtime]", error),
  });

  const hosts = new SessionHosts(
    {
      server: host,
      find: async (sessionId, context) => (await host.registry(SessionsNative, context)).value?.value.find(sessionId),
      inactiveBusy: (id) => inactiveBusy(join(paths.sessionsRoot, id), providers.models),
      openStore: (sessionId, context) => openHostStore(join(paths.sessionsRoot, sessionId), context),
      facets: (record, store) => sessionFacets(paths, instances, record, store),
      onHostClosed: (sessionId) =>
        void host
          .registry(SessionStatusNative, BACKGROUND_CONTEXT)
          .then((status) => status.value?.value.change(sessionId, {kind: "unavailable"}))
          .catch(() => undefined),
    },
    BACKGROUND_CONTEXT
  );

  const report = await host.load([{name: "@supernova/hosts", facet: serverHostFacet(paths, instances, hosts)}, ...SERVER_FEATURES], BACKGROUND_CONTEXT);
  if (report.failed.length > 0) {
    await hosts.close();
    await host.close(BACKGROUND_CONTEXT);
    throw new AggregateError(
      report.failed.map((failure) => failure.error),
      `Failed to load ${report.failed.map((failure) => failure.plugin).join(", ")}.`
    );
  }

  const operations = await host.get(SessionOperations, {}, BACKGROUND_CONTEXT);
  const maintain = () => operations.maintain(BACKGROUND_CONTEXT).catch((error: unknown) => console.error("[cleanup]", error));
  let maintenance = maintain();
  const timer = setInterval(
    () => {
      maintenance = maintenance.then(maintain);
    },
    24 * 60 * 60 * 1000
  );
  timer.unref();

  const terminals = async (): Promise<Terminals | undefined> => (await host.registry(TerminalsNative, BACKGROUND_CONTEXT)).value?.value;

  return {
    host,
    terminals: {
      admit: async (token) => (await terminals())?.admit(token) ?? {kind: "refused", status: 404},
      connect: async (token, socket) => {
        const opened = await terminals();
        if (opened) opened.connect(token, socket);
        else socket.close(TERMINAL_CLOSED_CODE);
      },
    },
    close: async () => {
      clearInterval(timer);
      await maintenance;
      operations.release();
      await hosts.close();
      await host.close(BACKGROUND_CONTEXT);
      await serverStore.close(BACKGROUND_CONTEXT);
      unlock();
    },
  };
}

function sessionFacets(paths: RuntimePaths, instances: ProcessInstances, record: SessionRecord, store: ChordStore): readonly PluginFacet<RuntimePrincipal>[] {
  return [
    {name: "@supernova/hosts", facet: sessionHostFacet(paths, instances, record, store)},
    {name: "@supernova/chat", facet: chatFacet},
  ];
}
