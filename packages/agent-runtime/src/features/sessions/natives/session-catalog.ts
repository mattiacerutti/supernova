import type {RowOf, Table, TableOf} from "@earendil-works/chord";
import {bool, defineTable, int, opt, query, str} from "@earendil-works/chord";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";

// `Sessions` is the only writer.
export const SessionRows = defineTable("sessions", {
  version: 1,
  columns: {
    id: str(),
    projectPath: str(),
    worktreeBranch: opt(str()),
    worktreePath: opt(str()),
    title: opt(str()),
    forkedFrom: opt(str()),
    pinned: bool(),
    // An index column cannot be `opt`: `archived` says whether `archivedAt` is set.
    archived: int(),
    archivedAt: opt(str()),
    createdAt: str(),
    updatedAt: str(),
  },
  key: ["id"],
  indexes: {recent: ["updatedAt"]},
});

export type SessionTable = TableOf<typeof SessionRows>;
export type SessionRow = SessionTable extends Table<infer C, readonly string[]> ? RowOf<C> : never;

/** Ties break by id descending, as the old catalog did. */
export const BY_RECENT = query(SessionRows).orderBy((row) => row.updatedAt, "desc");

/** Every row stays live, archived ones too, and each write re-reads them: revisit with per-project windows past ~10k. */
export const CATALOG_WINDOW = 100_000;

export function toRow(record: SessionRecord): SessionRow {
  return {
    id: record.id,
    projectPath: record.projectPath,
    ...(record.worktree ? {worktreeBranch: record.worktree.branch, worktreePath: record.worktree.path} : {}),
    ...(record.title !== undefined ? {title: record.title} : {}),
    ...(record.forkedFrom !== undefined ? {forkedFrom: record.forkedFrom} : {}),
    pinned: record.pinned,
    archived: record.archivedAt === undefined ? 0 : 1,
    ...(record.archivedAt !== undefined ? {archivedAt: record.archivedAt} : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toRecord(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    projectPath: row.projectPath,
    ...(row.worktreeBranch !== undefined && row.worktreePath !== undefined ? {worktree: {branch: row.worktreeBranch, path: row.worktreePath}} : {}),
    ...(row.title !== undefined ? {title: row.title} : {}),
    ...(row.forkedFrom !== undefined ? {forkedFrom: row.forkedFrom} : {}),
    pinned: row.pinned,
    ...(row.archivedAt !== undefined ? {archivedAt: row.archivedAt} : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
