import type {RowOf, Table, TableOf} from "@earendil-works/chord";
import {bool, defineTable, json, opt, query, str} from "@earendil-works/chord";
import {SessionWorktree} from "@supernova/contracts/services/catalog/schemas";
import type {SessionRecord} from "@supernova/agent-runtime/features/catalog/contract";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";

// `Catalog` is the only writer.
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
  return {...record, projectPath: resolveProjectPath(record.projectPath)};
}
