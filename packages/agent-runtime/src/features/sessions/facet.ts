import type {Facet, FacetHost} from "@earendil-works/chord";
import {allow, constant, defineFacet, deny} from "@earendil-works/chord";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {SessionStatuses} from "@supernova/contracts/services/sessions/services";
import {CleanupService, SessionsService, SessionStatusService} from "@supernova/contracts/services/sessions/services";
import {Cleanup} from "@supernova/agent-runtime/features/sessions/natives/cleanup";
import {CleanupDocument} from "@supernova/agent-runtime/features/sessions/lib/retention/policy";
import {deleteSession} from "@supernova/agent-runtime/features/sessions/operations/delete-session";
import {TerminalsNative, TerminalsState} from "@supernova/agent-runtime/features/workspace/contract";
import {archivedEntries, ChatRuntimeNative} from "@supernova/agent-runtime/features/chat/contract";
import {PiExtensionsNative} from "@supernova/agent-runtime/features/extensions/contract";
import {ProvidersNative} from "@supernova/agent-runtime/features/providers/contract";
import {RuntimeConfig, SessionHostsNative} from "@supernova/agent-runtime/hosts/contract";
import {CleanupData, SessionsData, SessionOperations, SessionsNative, SessionStatusNative, SessionStatusState} from "@supernova/agent-runtime/features/sessions/contract";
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
  host.serve(CleanupService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner manages cleanup.");
    const data = self.get(CleanupData, {});
    const operations = self.get(SessionOperations, {});
    return {
      settings: data.settings,
      preview: method((input, ctx) => operations.preview(input, ctx)),
      confirm: method((input, ctx) => operations.confirm(input, withoutAbortSignal(ctx))),
    };
  });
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
  host.serve(CleanupData, (_params, self) => {
    const settings = self.document(CleanupDocument);
    return {
      settings: derivedState(self, [settings], ([value]) => value),
      saveCleanup: async (input, ctx) => {
        await self.tx(async (tx) => {
          Object.assign(await tx.draft(settings), input);
        }, ctx);
        return null;
      },
    };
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
    const data = self.get(CleanupData, {});
    self.get(SessionStatusState, {});
    self.get(TerminalsState, {});
    const providers = nativeOf(self, ProvidersNative);
    const config = self.get(RuntimeConfig, {});
    const chatRuntime = nativeOf(self, ChatRuntimeNative);
    const deps: OperationDeps = {
      sessions: nativeOf(self, SessionsNative),
      status: nativeOf(self, SessionStatusNative),
      hosts: nativeOf(self, SessionHostsNative),
      checkpoints: () => chatRuntime().checkpointStore,
      worktreesRoot: () => config.paths.value.worktreesRoot,
      terminals: nativeOf(self, TerminalsNative),
    };

    const cleanup = self.open(
      async (context) =>
        new Cleanup({
          ...deps,
          current: () => data.settings.value,
          save: async (state) => {
            await data.saveCleanup(state, context);
          },
        }),
      () => undefined
    );
    return {
      create: async (input, ctx) => {
        await deps.sessions().exclusive(input.id, () => createSession(input, deps, ctx));
        return null;
      },
      fork: (input, ctx) => deps.sessions().exclusive(input.sessionId, () => forkSession(input, deps, ctx)),
      archive: (input) => archiveSession(input, deps),
      restore: (input) =>
        deps.sessions().exclusive(input.sessionId, async () => {
          await deps.sessions().restore(input);
          return null;
        }),
      delete: (input) => deleteSession(input, deps),
      readArchive: ({sessionId, edge}) =>
        deps.sessions().exclusive(sessionId, async () => {
          if (deps.sessions().find(sessionId)?.disposition !== "archive") throw new Error("Archived chat not found.");
          return archivedEntries(deps.sessions().directory(sessionId), providers().models, edge);
        }),
      preview: async (input) => cleanup.value.preview(input),
      confirm: async (input) => {
        await cleanup.value.confirm(input);
        return null;
      },
      maintain: async () => {
        await cleanup.value.maintain();
        return null;
      },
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
        fork: method((input, ctx) => operations.fork(input, withoutAbortSignal(ctx))),
        rename: method((input) => sessions().rename(input)),
        pin: method((input) => sessions().pin(input)),
        archive: method((input, ctx) => operations.archive(input, withoutAbortSignal(ctx))),
        restore: method((input, ctx) => operations.restore(input, withoutAbortSignal(ctx))),
        delete: method((input, ctx) => operations.delete(input, withoutAbortSignal(ctx))),
        readArchive: method((input, ctx) => operations.readArchive(input, ctx)),
        listArchives: method((input) => sessions().listArchives(input)),
        search: method((input) => sessions().search(input)),
        listModels: method((input) => sessions().listModels(input)),
        listComposerSuggestions: method((input) => sessions().listComposerSuggestions(input)),
      };
    },
    // A reloaded page takes its view back within this.
    {linger: 10_000}
  );
}
