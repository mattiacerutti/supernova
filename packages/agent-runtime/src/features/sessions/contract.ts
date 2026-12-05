import {local, method, nul} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {ArchiveSessionResult} from "@supernova/contracts/services/sessions/procedures";
import {ArchiveSessionPayload, CreateSessionPayload, ForkSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {ListedSession, SessionStatuses} from "@supernova/contracts/services/sessions/services";
import type {Sessions} from "@supernova/agent-runtime/features/sessions/natives/sessions";
import type {SessionRow} from "@supernova/agent-runtime/features/sessions/natives/session-catalog";
import type {SessionStatus} from "@supernova/agent-runtime/features/sessions/natives/session-status";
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

export const SessionCatalogStore = local("supernova.store.session-catalog", {version: 2, params: {}, members: {rows: json<readonly SessionRow[]>()}});
export const SessionsNative = nativeRegistry<Sessions>("supernova.native.sessions");

export const SessionStatusStore = local("supernova.store.session-status", {version: 1, params: {}, members: {statuses: json<SessionStatuses>()}});
export const SessionStatusNative = nativeRegistry<SessionStatus>("supernova.native.session-status");

// A local object's calls act as the server, which the session's chat serves its server variant to.
export const SessionOperations = local("supernova.session-operations", {
  version: 1,
  params: {},
  members: {
    create: method(CreateSessionPayload, nul()),
    fork: method(ForkSessionPayload, json<ListedSession>()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
  },
});
