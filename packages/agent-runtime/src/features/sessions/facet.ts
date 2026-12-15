import type {Facet, FacetHost} from "@earendil-works/chord";
import {allow, constant, defineFacet, deny} from "@earendil-works/chord";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {SessionStatuses} from "@supernova/contracts/services/sessions/services";
import {SessionsService, SessionStatusService} from "@supernova/contracts/services/sessions/services";
import {ChatRuntimeNative} from "@supernova/agent-runtime/features/chat/contract";
import {PiExtensionsNative} from "@supernova/agent-runtime/features/extensions/contract";
import {ProvidersNative} from "@supernova/agent-runtime/features/providers/contract";
import {RuntimeConfig, SessionHostsNative} from "@supernova/agent-runtime/hosts/contract";
import {SessionsData, SessionOperations, SessionsNative, SessionStatusNative, SessionStatusState} from "@supernova/agent-runtime/features/sessions/contract";
import {archiveSession} from "@supernova/agent-runtime/features/sessions/operations/archive-session";
import {createSession} from "@supernova/agent-runtime/features/sessions/operations/create-session";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {forkSession} from "@supernova/agent-runtime/features/sessions/operations/fork-session";
import {Sessions} from "@supernova/agent-runtime/features/sessions/natives/sessions";
import {BY_RECENT, CATALOG_WINDOW, SessionRows} from "@supernova/agent-runtime/features/sessions/lib/catalog";
import {SessionStatus} from "@supernova/agent-runtime/features/sessions/natives/session-status";
import {action, method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";
import {derivedState} from "@supernova/agent-runtime/lib/chord/state";

export const sessionsFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveSessionsData(host);
  serveStatusState(host);
  serveOperations(host);
  serveStatusService(host);
  serveSessionsService(host);
});

function serveSessionsData(host: FacetHost<RuntimePrincipal>): void {
  serveNative(host, SessionsNative);

  host.serve(SessionsData, (_params, self) => {
    const config = self.get(RuntimeConfig, {});
    const providers = nativeOf(self, ProvidersNative);
    const chatRuntime = nativeOf(self, ChatRuntimeNative);
    const piExtensions = nativeOf(self, PiExtensionsNative);
    const table = self.table(SessionRows);
    const rows = self.query(table, BY_RECENT, CATALOG_WINDOW);

    const sessions = self.open(
      async (context) =>
        new Sessions(
          {
            root: config.paths.value.sessionsRoot,
            table,
            tx: (fn, ctx) => self.tx(fn, ctx),
            context,
            resources: chatRuntime().resources,
            providers: providers(),
            piExtensions: piExtensions(),
          },
          () => rows.value
        ),
      () => undefined
    );
    self.contribute(SessionsNative, sessions);

    return {rows: derivedState(self, [rows], ([value]) => value)};
  });
}

function serveStatusState(host: FacetHost<RuntimePrincipal>): void {
  serveNative(host, SessionStatusNative);

  host.serve(SessionStatusState, (_params, self) => {
    const statuses = self.writable<SessionStatuses>({sessions: {}});

    const status = self.open(
      async () => new SessionStatus(statuses),
      () => undefined
    );
    self.contribute(SessionStatusNative, status);

    return {statuses: derivedState(self, [statuses], ([value]) => value)};
  });
}

function serveOperations(host: FacetHost<RuntimePrincipal>): void {
  host.serve(SessionOperations, (_params, self) => {
    self.get(SessionsData, {});
    self.get(SessionStatusState, {});
    const config = self.get(RuntimeConfig, {});
    const chatRuntime = nativeOf(self, ChatRuntimeNative);
    const starting = self.open(
      async () => new Map<string, () => void>(),
      (pending) => pending.forEach((cancel) => cancel())
    );
    const deps: OperationDeps = {
      sessions: nativeOf(self, SessionsNative),
      status: nativeOf(self, SessionStatusNative),
      starting: () => starting.value,
      hosts: nativeOf(self, SessionHostsNative),
      checkpoints: () => chatRuntime().checkpointStore,
      worktreesRoot: () => config.paths.value.worktreesRoot,
    };

    return {
      create: async (input, ctx) => {
        await createSession(input, deps, ctx);
        return null;
      },
      abort: async ({sessionId}) => {
        const cancel = starting.value.get(sessionId);
        if (cancel) cancel();
        else await deps.hosts().abort(sessionId);
        return null;
      },
      fork: (input, ctx) => forkSession(input, deps, ctx),
      archive: (input, ctx) => archiveSession(input, deps, ctx),
    };
  });
}

function serveStatusService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(
    SessionStatusService,
    (_params, principal, _admitted, self) => {
      self.get(SessionsData, {});
      const state = self.get(SessionStatusState, {});
      const hosts = nativeOf(self, SessionHostsNative);
      const sessions = nativeOf(self, SessionsNative);
      const status = nativeOf(self, SessionStatusNative);

      return {
        statuses: () => state.statuses,
        report: method(async (report) => {
          // Only the worker tick gives `report`; this narrows the principal to the session it reports on.
          if (principal.kind !== "worker") throw forbidden("Only a session host reports its session's status.");
          const {generation, sessionId} = principal;
          // Drops a report of a host that stopped while it travelled.
          if (!hosts().current(sessionId, generation)) return;

          switch (report.kind) {
            case "activity":
              status().change(sessionId, report);
              if (report.activity === "idle" && report.at !== undefined) await sessions().touch({sessionId, at: report.at});
              return;
            case "notice":
              return status().change(sessionId, {kind: "notice", notice: report.notice});
            case "entries":
              return sessions().touch({sessionId, at: report.at});
            case "title":
              return sessions().proposeTitle({sessionId, title: report.title});
          }
        }),
      };
    },
    {
      admit: (_params, principal) =>
        constant(principal.kind === "owner" || principal.kind === "worker" ? allow({granted: [principal.kind]}) : deny("Only the owner reads session status.")),
    }
  );
}

interface Shown {
  readonly projects: Readonly<Record<string, number>>;
  readonly openId: string | null;
}

function serveSessionsService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(
    SessionsService,
    (_params, principal, self) => {
      if (!isOwner(principal)) throw forbidden("Only the owner manages sessions.");

      const catalog = self.get(SessionsData, {});
      const status = self.get(SessionStatusState, {});
      const operations = self.get(SessionOperations, {});
      const sessions = nativeOf(self, SessionsNative);
      const shown = self.writable<Shown>({projects: {}, openId: null});

      const projects = (change: (projects: Record<string, number>) => void) => {
        const next = {...shown.value.projects};
        change(next);
        shown.set({...shown.value, projects: next});
      };

      return {
        view: derivedState(self, [catalog.rows, shown, status.statuses], ([, value, board]) => {
          const anchors = new Map<string, string>();
          for (const [id, entry] of Object.entries(board.sessions)) {
            if (entry.activeTurnSentAt !== undefined) anchors.set(id, entry.activeTurnSentAt);
          }
          return sessions().view(value as Shown, anchors);
        }),

        showProject: method(async ({depth, projectPath}) => {
          projects((next) => {
            next[projectPath] = depth;
          });
        }),

        hideProject: method(async ({projectPath}) => {
          projects((next) => {
            delete next[projectPath];
          });
        }),

        loadMore: method(async ({by, projectPath}) => {
          projects((next) => {
            const depth = next[projectPath];
            if (depth !== undefined) next[projectPath] = depth + by;
          });
        }),

        openSession: method(async ({sessionId}) => {
          shown.set({...shown.value, openId: sessionId});
        }),

        closeSession: action(async () => {
          shown.set({...shown.value, openId: null});
        }),

        // Accepted work outlives the browser's call.
        create: method((input, ctx) => operations.create(input, withoutAbortSignal(ctx))),
        abort: method((input, ctx) => operations.abort(input, withoutAbortSignal(ctx))),
        fork: method((input, ctx) => operations.fork(input, withoutAbortSignal(ctx))),
        rename: method((input) => sessions().rename(input)),
        pin: method((input) => sessions().pin(input)),
        archive: method((input, ctx) => operations.archive(input, withoutAbortSignal(ctx))),
        search: method((input) => sessions().search(input)),
        listModels: method((input) => sessions().listModels(input)),
        listComposerSuggestions: method((input) => sessions().listComposerSuggestions(input)),
      };
    },
    // A reloaded page takes its view back within this.
    {linger: 10_000}
  );
}
