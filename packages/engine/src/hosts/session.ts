import type {Host, Link, PluginFacet, RouteHandle, ChordStore} from "@earendil-works/chord";
import {createHost, memoryLinkPair} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {SessionHost as SessionHostKind} from "@supernova/contracts/lib/protocol";
import {ChatService, SessionService} from "@supernova/contracts/services/chat/services";
import {expectGranted} from "@supernova/engine/lib/chord/principals";
import {SessionRuntime} from "@supernova/engine/features/chat/contract";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";

interface SessionHost {
  readonly generation: number;
  readonly host: Host<RuntimePrincipal>;
  readonly link: Link;
  readonly store: ChordStore;
}

export interface SessionHostsDeps {
  readonly server: Host<RuntimePrincipal>;
  readonly find: (sessionId: string, context: Context) => Promise<SessionRecord | undefined>;
  /** The session's store: opened before its host, closed after it, one host at a time. */
  readonly openStore: (sessionId: string, context: Context) => Promise<ChordStore>;
  readonly facets: (record: SessionRecord, store: ChordStore) => readonly PluginFacet<RuntimePrincipal>[];
  readonly onHostClosed: (sessionId: string) => void;
}

const RELEASE_READY_MS = 1_000;
const RELOAD_READY_MS = 5_000;

export class SessionHosts {
  private readonly deps: SessionHostsDeps;
  // A start is in the map from its first await on, so concurrent resolves share one host and one store.
  private readonly hosts = new Map<string, Promise<SessionHost>>();
  private readonly generations = new Map<string, number>();
  private readonly route: RouteHandle<typeof SessionHostKind>;
  private generation = 0;

  // Before the server host loads: Chord takes routes only then.
  public constructor(deps: SessionHostsDeps, context: Context) {
    this.deps = deps;
    this.route = deps.server.route(
      SessionHostKind,
      {
        authorize: (principal, address) => principal.kind === "owner" || principal.kind === "server" || (principal.kind === "worker" && principal.sessionId === address.params.id),
        resolve: async (address, resolving) => {
          const {generation, link} = await this.hostOf(address.params.id, resolving);
          return {link, principal: workerPrincipal(address.params.id, generation), trusted: true};
        },
      },
      context
    );
  }

  public async release(sessionId: string, options?: {readonly abort?: boolean}): Promise<void> {
    const starting = this.hosts.get(sessionId);

    // Before the suspension, which would hold the abort back with every other call.
    if (starting && options?.abort) await this.abort(sessionId, RELEASE_READY_MS).catch(() => undefined);
    this.route.suspend(SessionHostKind({id: sessionId}));
    if (!starting) return;

    this.hosts.delete(sessionId);
    this.generations.delete(sessionId);
    const running = await starting.catch(() => undefined);
    if (!running) return;
    this.deps.onHostClosed(sessionId);
    await running.host.close(BACKGROUND_CONTEXT).catch((error: unknown) => console.error("[sessions]", error));
    await running.store.close(BACKGROUND_CONTEXT).catch((error: unknown) => console.error("[sessions]", error));
  }

  public current(sessionId: string, generation: number): boolean {
    return this.generations.get(sessionId) === generation;
  }

  // Pi extensions: their update reloads every open session's.
  public async reload(): Promise<void> {
    await Promise.all(
      [...this.hosts.keys()].map(async (sessionId) => {
        const session = await this.deps.server.get(SessionService, {sessionId}, BACKGROUND_CONTEXT, {readyTimeout: RELOAD_READY_MS}).catch(() => undefined);
        if (!session) return;
        try {
          await session.reloadExtensions(BACKGROUND_CONTEXT).catch(() => undefined);
        } finally {
          session.release();
        }
      })
    );
  }

  public async close(): Promise<void> {
    await Promise.all([...this.hosts.keys()].map((sessionId) => this.release(sessionId)));
  }

  public async abort(sessionId: string, readyTimeout?: number): Promise<void> {
    // Don't open a host for a late Stop. A restarted host may be ahead of the catalog.
    const current = this.hosts.get(sessionId);
    if (!current) return;
    const {host} = await current;
    const runtime = await host.get(SessionRuntime, {}, BACKGROUND_CONTEXT, {readyTimeout});
    let conversationId: number;
    try {
      conversationId = runtime.sessionState.value.conversation;
    } finally {
      runtime.release();
    }
    if (current !== this.hosts.get(sessionId)) return;
    const chat = await this.deps.server.get(ChatService, {sessionId, conversationId}, BACKGROUND_CONTEXT, {readyTimeout});
    try {
      await expectGranted(chat, "server").abort(BACKGROUND_CONTEXT);
    } finally {
      chat.release();
    }
  }

  private hostOf(sessionId: string, context: Context): Promise<SessionHost> {
    const existing = this.hosts.get(sessionId);
    if (existing) return existing;

    const generation = ++this.generation;
    const starting = this.start(sessionId, generation, context);
    this.hosts.set(sessionId, starting);
    this.generations.set(sessionId, generation);
    // A start that failed leaves nothing behind: the next resolve tries again.
    starting.catch(() => {
      if (this.hosts.get(sessionId) === starting) {
        this.hosts.delete(sessionId);
        this.generations.delete(sessionId);
      }
    });
    return starting;
  }

  private async start(sessionId: string, generation: number, context: Context): Promise<SessionHost> {
    const record = await this.deps.find(sessionId, context);
    if (!record || record.archivedAt !== undefined) throw new Error("Session not found.");

    const store = await this.deps.openStore(sessionId, context);
    const [up, down] = memoryLinkPair();
    const host = createHost<RuntimePrincipal>({
      address: SessionHostKind({id: sessionId}),
      principal: workerPrincipal(sessionId, generation),
      store,
      onError: (error) => console.error(`[session ${sessionId}]`, error),
    });
    host.connect(down, {principal: {kind: "server"}, trusted: true}, BACKGROUND_CONTEXT);
    const running: SessionHost = {generation, host, link: up, store};

    // A session that fails to open fails its chat; only an undeclarable facet rejects here.
    void host.load(this.deps.facets(record, store), BACKGROUND_CONTEXT).catch((error: unknown) => {
      console.error(`[session ${sessionId}]`, error);
      if (this.generations.get(sessionId) === generation) void this.release(sessionId);
    });
    return running;
  }
}

function workerPrincipal(sessionId: string, generation: number): RuntimePrincipal {
  return {kind: "worker", sessionId, generation};
}
