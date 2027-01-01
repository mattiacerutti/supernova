import type {Facet, FacetHost} from "@earendil-works/chord";
import {allow, constant, defineFacet, deny} from "@earendil-works/chord";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {SessionStatuses} from "@supernova/contracts/services/catalog/services";
import {CatalogService, SessionReportsService} from "@supernova/contracts/services/catalog/services";
import {RuntimeConfig, SessionHostsNative} from "@supernova/engine/hosts/contract";
import {CatalogData, CatalogOperations, CatalogNative, SessionStatusNative, SessionStatusState} from "@supernova/engine/features/catalog/contract";
import {archiveSession} from "@supernova/engine/features/catalog/operations/archive";
import {createSession} from "@supernova/engine/features/catalog/operations/create";
import type {OperationDeps} from "@supernova/engine/features/catalog/operations/deps";
import {forkSession} from "@supernova/engine/features/catalog/operations/fork";
import {Catalog} from "@supernova/engine/features/catalog/natives/catalog";
import {BY_RECENT, CATALOG_WINDOW, SessionRows} from "@supernova/engine/features/catalog/persistence/sessions";
import {SessionStatus} from "@supernova/engine/features/catalog/natives/session-status";
import {method} from "@supernova/engine/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/engine/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/engine/lib/chord/principals";
import {derivedState} from "@supernova/engine/lib/chord/state";

export const catalogFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveCatalogData(host);
  serveStatusState(host);
  serveOperations(host);
  serveReportsService(host);
  serveCatalogService(host);
});

function serveCatalogData(host: FacetHost<RuntimePrincipal>): void {
  serveNative(host, CatalogNative);

  host.serve(CatalogData, (_params, self) => {
    const config = self.get(RuntimeConfig, {});
    const table = self.table(SessionRows);
    const rows = self.query(table, BY_RECENT, CATALOG_WINDOW);

    const catalog = self.open(
      async (context) =>
        new Catalog({
          root: config.paths.value.sessionsRoot,
          table,
          tx: (fn, ctx) => self.tx(fn, ctx),
          context,
          rows,
        }),
      () => undefined
    );
    self.contribute(CatalogNative, catalog);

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
  host.serve(CatalogOperations, (_params, self) => {
    self.get(CatalogData, {});
    self.get(SessionStatusState, {});
    const config = self.get(RuntimeConfig, {});
    const starting = self.open(
      async () => new Map<string, () => void>(),
      (pending) => pending.forEach((cancel) => cancel())
    );
    const deps: OperationDeps = {
      catalog: nativeOf(self, CatalogNative),
      status: nativeOf(self, SessionStatusNative),
      starting: () => starting.value,
      hosts: nativeOf(self, SessionHostsNative),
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

function serveReportsService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(
    SessionReportsService,
    (_params, principal, _admitted, self) => {
      self.get(CatalogData, {});
      self.get(SessionStatusState, {});
      const hosts = nativeOf(self, SessionHostsNative);
      const catalog = nativeOf(self, CatalogNative);
      const status = nativeOf(self, SessionStatusNative);

      return {
        report: method(async (report) => {
          // Only the worker tick gives `report`; this narrows the principal to the session it reports on.
          if (principal.kind !== "worker") throw forbidden("Only a session host reports its session's status.");
          const {generation, sessionId} = principal;
          // Drops a report of a host that stopped while it travelled.
          if (!hosts().current(sessionId, generation)) return;

          switch (report.kind) {
            case "conversation":
              return catalog().setConversation(sessionId, report.conversation);
            case "activity":
              status().change(sessionId, report);
              if (report.activity === "idle" && report.at !== undefined) await catalog().touch({sessionId, at: report.at});
              return;
            case "notice":
              return status().change(sessionId, {kind: "notice", notice: report.notice});
            case "entries":
              return catalog().touch({sessionId, at: report.at});
            case "title":
              return catalog().proposeTitle({sessionId, title: report.title});
          }
        }),
      };
    },
    {
      admit: (_params, principal) => constant(principal.kind === "worker" ? allow({granted: [principal.kind]}) : deny("Only session hosts report status.")),
    }
  );
}

interface Shown {
  readonly projects: Readonly<Record<string, number>>;
  readonly openId: string | null;
}

function serveCatalogService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(
    CatalogService,
    (_params, principal, self) => {
      if (!isOwner(principal)) throw forbidden("Only the owner manages sessions.");

      const data = self.get(CatalogData, {});
      const status = self.get(SessionStatusState, {});
      const operations = self.get(CatalogOperations, {});
      const catalog = nativeOf(self, CatalogNative);
      const shown = self.writable<Shown>({projects: {}, openId: null});

      const projects = (change: (projects: Record<string, number>) => void) => {
        const next = {...shown.value.projects};
        change(next);
        shown.set({...shown.value, projects: next});
      };

      return {
        statuses: status.statuses,
        view: derivedState(self, [data.rows, shown, status.statuses], ([, value, board]) => {
          const anchors = new Map<string, string>();
          for (const [id, entry] of Object.entries(board.sessions)) {
            if (entry.activeTurnSentAt !== undefined) anchors.set(id, entry.activeTurnSentAt);
          }
          return catalog().view(value as Shown, anchors);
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

        select: method(async ({sessionId}) => {
          if (sessionId !== null && !catalog().summary(sessionId)) throw new Error("Session not found.");
          shown.set({...shown.value, openId: sessionId});
        }),

        // Accepted work outlives the browser's call.
        create: method((input, ctx) => operations.create(input, withoutAbortSignal(ctx))),
        abort: method((input, ctx) => operations.abort(input, withoutAbortSignal(ctx))),
        fork: method((input, ctx) => operations.fork(input, withoutAbortSignal(ctx))),
        rename: method((input) => catalog().rename(input)),
        pin: method((input) => catalog().pin(input)),
        archive: method((input, ctx) => operations.archive(input, withoutAbortSignal(ctx))),
        search: method((input) => catalog().search(input)),
      };
    },
    // A reloaded page takes its view back within this.
    {linger: 10_000}
  );
}
