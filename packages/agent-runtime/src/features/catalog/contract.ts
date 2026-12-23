import {local, method, nul} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {ArchiveSessionResult} from "@supernova/contracts/services/catalog/procedures";
import {ArchiveSessionPayload, CreateSessionPayload, ForkSessionPayload, SessionIdPayload} from "@supernova/contracts/services/catalog/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/catalog/schemas";
import type {ListedSession, SessionStatuses} from "@supernova/contracts/services/catalog/services";
import type {Catalog} from "@supernova/agent-runtime/features/catalog/natives/catalog";
import type {SessionRow} from "@supernova/agent-runtime/features/catalog/persistence/sessions";
import type {SessionStatus} from "@supernova/agent-runtime/features/catalog/natives/session-status";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export interface SessionRecord {
  readonly id: string;
  readonly projectPath: string;
  readonly worktree?: SessionWorktree;
  readonly title?: string;
  readonly forkedFrom?: string;
  readonly pinned: boolean;
  readonly archivedAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// As the host started: title and pin change only in the catalog.
export const SessionInfo = local("supernova.session-info", {version: 1, params: {}, members: {record: json<SessionRecord>()}});

export const CatalogData = local("supernova.data.sessions", {version: 2, params: {}, members: {rows: json<readonly SessionRow[]>()}});
export const CatalogNative = nativeRegistry<Catalog>("supernova.native.sessions");

export const SessionStatusState = local("supernova.state.session-status", {version: 1, params: {}, members: {statuses: json<SessionStatuses>()}});
export const SessionStatusNative = nativeRegistry<SessionStatus>("supernova.native.session-status");

// A local object's calls act as the server, which the session's chat serves its server variant to.
export const CatalogOperations = local("supernova.session-operations", {
  version: 1,
  params: {},
  members: {
    create: method(CreateSessionPayload, nul()),
    abort: method(SessionIdPayload, nul()),
    fork: method(ForkSessionPayload, json<ListedSession>()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
  },
});
