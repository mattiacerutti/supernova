import {bool, int, obj, opt, type Static, str} from "@earendil-works/chord";
import type {ListedSession} from "@supernova/contracts/services/sessions/services";

export const ListArchivesPayload = obj({text: str(), projectPath: opt(str()), cursor: opt(str()), limit: int({min: 1, max: 100})});
export const ReadArchivePayload = obj({sessionId: str(), edge: opt(int({min: 1}))});
export const DeleteSessionPayload = obj({sessionId: str(), archived: bool(), removeWorktree: bool()});

export type ListArchivesPayload = Static<typeof ListArchivesPayload>;
export type ReadArchivePayload = Static<typeof ReadArchivePayload>;
export type DeleteSessionPayload = Static<typeof DeleteSessionPayload>;
export type ArchivedSession = ListedSession & {readonly archivedAt: string};
export interface ListArchivesResult {
  readonly sessions: readonly ArchivedSession[];
  readonly projects: readonly string[];
  readonly nextCursor: string | null;
}
export interface DeleteSessionResult {
  readonly warning?: string;
}
