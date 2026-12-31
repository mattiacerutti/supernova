import {local, method, nul} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {ArchiveSessionResult} from "@supernova/contracts/services/catalog/procedures";
import {ArchiveSessionPayload, CreateSessionPayload, ForkSessionPayload, SessionIdPayload} from "@supernova/contracts/services/catalog/procedures";
import type {SessionWorktree, SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {SessionStatuses} from "@supernova/contracts/services/catalog/services";
import type {Catalog} from "@supernova/engine/features/catalog/natives/catalog";
import type {SessionRow} from "@supernova/engine/features/catalog/persistence/sessions";
import type {SessionStatus} from "@supernova/engine/features/catalog/natives/session-status";
import {nativeRegistry} from "@supernova/engine/lib/chord/natives";

export interface SessionRecord {
  readonly id: string;
  readonly conversation: number;
  readonly projectPath: string;
  readonly worktree?: SessionWorktree;
  readonly title?: string;
  readonly forkedFrom?: string;
  readonly pinned: boolean;
  readonly archivedAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// Startup metadata only. The saved session state can be ahead of this record.
export const SessionInfo = local("supernova.session-info", {version: 2, params: {}, members: {record: json<SessionRecord>()}});

export const CatalogData = local("supernova.data.sessions", {version: 3, params: {}, members: {rows: json<readonly SessionRow[]>()}});
export const CatalogNative = nativeRegistry<Catalog>("supernova.native.sessions");

export const SessionStatusState = local("supernova.state.session-status", {version: 1, params: {}, members: {statuses: json<SessionStatuses>()}});
export const SessionStatusNative = nativeRegistry<SessionStatus>("supernova.native.session-status");

// These operations open session services as the server, not the initiating browser.
export const CatalogOperations = local("supernova.session-operations", {
  version: 2,
  params: {},
  members: {
    create: method(CreateSessionPayload, nul()),
    abort: method(SessionIdPayload, nul()),
    fork: method(ForkSessionPayload, json<SessionSummary>()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
  },
});
