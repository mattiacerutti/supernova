import type {RowOf, Table, TableOf} from "@earendil-works/chord";
import {bool, defineTable, evolveTable, int, json, opt, query, str} from "@earendil-works/chord";
import {ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {SessionWorktree} from "@supernova/contracts/services/catalog/schemas";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";
import {resolveProjectPath} from "@supernova/engine/lib/project-path";

// `Catalog` is the only writer.
const SessionRowsV1 = defineTable("catalog", {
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

export const SessionRows = evolveTable(SessionRowsV1, (table) => table.add("conversation", int({default: ROOT_CONVERSATION_ID})));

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
