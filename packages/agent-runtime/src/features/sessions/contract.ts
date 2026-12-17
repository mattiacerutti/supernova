import {local, method, nul} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {ChatEntries} from "@supernova/contracts/services/chat/schemas";
import type {ArchiveSessionResult, CleanupPreview, CleanupState, DeleteSessionResult} from "@supernova/contracts/services/sessions/procedures";
import {
  ArchiveSessionPayload,
  CleanupChange,
  ConfirmCleanup,
  CreateSessionPayload,
  DeleteSessionPayload,
  ForkSessionPayload,
  ReadArchivePayload,
  SessionIdPayload,
} from "@supernova/contracts/services/sessions/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {ListedSession, SessionStatuses} from "@supernova/contracts/services/sessions/services";
import type {Sessions} from "@supernova/agent-runtime/features/sessions/natives/sessions";
import type {SessionRow} from "@supernova/agent-runtime/features/sessions/lib/catalog";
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
  readonly disposition?: "archive" | "deleting";
  readonly worktreeIdentity?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// As the host started: title and pin change only in the catalog.
export const SessionInfo = local("supernova.session-info", {version: 1, params: {}, members: {record: json<SessionRecord>()}});

export const SessionsData = local("supernova.data.sessions", {version: 2, params: {}, members: {rows: json<readonly SessionRow[]>()}});
export const CleanupData = local("supernova.data.chat-cleanup", {
  version: 1,
  params: {},
  members: {settings: json<CleanupState>(), saveCleanup: method(json<CleanupState>(), nul())},
});
export const SessionsNative = nativeRegistry<Sessions>("supernova.native.sessions");

export const SessionStatusState = local("supernova.state.session-status", {version: 1, params: {}, members: {statuses: json<SessionStatuses>()}});
export const SessionStatusNative = nativeRegistry<SessionStatus>("supernova.native.session-status");

// A local object's calls act as the server, which the session's chat serves its server variant to.
export const SessionOperations = local("supernova.session-operations", {
  version: 1,
  params: {},
  members: {
    create: method(CreateSessionPayload, nul()),
    fork: method(ForkSessionPayload, json<ListedSession>()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
    restore: method(SessionIdPayload, nul()),
    delete: method(DeleteSessionPayload, json<DeleteSessionResult>()),
    readArchive: method(ReadArchivePayload, json<ChatEntries>()),
    preview: method(CleanupChange, json<CleanupPreview>()),
    confirm: method(ConfirmCleanup, nul()),
    maintain: method(undefined, nul()),
  },
});
