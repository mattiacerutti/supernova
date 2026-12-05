import type {RowOf, Table, TableOf} from "@earendil-works/chord";
import {bool, defineTable, json, opt, query, str} from "@earendil-works/chord";
import {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";

// `Sessions` is the only writer.
export const SessionRows = defineTable("catalog", {
  version: 1,
  columns: {
    id: str(),
    projectPath: str(),
    // One value, so a field it gains later is a cell version, not a table step.
    worktree: opt(json(SessionWorktree, {version: 1})),
    title: opt(str()),
    forkedFrom: opt(str()),
    pinned: bool(),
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

/** Rows hold resolved paths only: lookups compare them as stored. */
export function toRow(record: SessionRecord): SessionRow {
  return {
    id: record.id,
    projectPath: resolveProjectPath(record.projectPath),
    ...(record.worktree ? {worktree: record.worktree} : {}),
    ...(record.title !== undefined ? {title: record.title} : {}),
    ...(record.forkedFrom !== undefined ? {forkedFrom: record.forkedFrom} : {}),
    pinned: record.pinned,
    ...(record.archivedAt !== undefined ? {archivedAt: record.archivedAt} : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toRecord(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    projectPath: row.projectPath,
    ...(row.worktree ? {worktree: row.worktree} : {}),
    ...(row.title !== undefined ? {title: row.title} : {}),
    ...(row.forkedFrom !== undefined ? {forkedFrom: row.forkedFrom} : {}),
    pinned: row.pinned,
    ...(row.archivedAt !== undefined ? {archivedAt: row.archivedAt} : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
