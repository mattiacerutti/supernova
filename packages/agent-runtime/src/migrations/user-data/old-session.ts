// A session file of the layout before stores (pi-durable's SQLite storage, schema 1 or 2), read with SQL alone: no
// version of pi-durable opens it, so a library upgrade changes nothing these reads see. Schemas 1 and 2 differ only in
// the `tasks` status check, which no read depends on. Their `kind` and `key_value` columns hold JSON string literals, so
// every read takes the record's own fields instead.
import {DatabaseSync} from "node:sqlite";
import {apply} from "@earendil-works/chord/delta";
import type {Op} from "@earendil-works/chord/delta";
import type {ConversationId, ConversationRecord, DocumentRecord, EntryRecord, JsonObject, SubmissionRecord, TaskId, TaskRecord} from "@earendil-works/pi-durable";

type Row = Record<string, string | number | null>;

export type OldTask = TaskRecord<unknown, unknown, unknown> & {readonly id: TaskId};

export interface OldEntry {
  readonly record: EntryRecord;
  readonly seq: number;
}

export interface OldRevision {
  readonly seq: number;
  readonly kind: "base" | "delta";
  readonly version: number;
  readonly content: unknown;
}

export interface OldDocument {
  readonly record: DocumentRecord;
  readonly revisions: readonly OldRevision[];
}

/** Everything a version 1 or 2 file holds that Durable reads back. */
export interface OldSession {
  /** The next id the old storage would have allocated. */
  readonly nextId: number;
  readonly conversations: readonly ConversationRecord[];
  readonly tasks: readonly OldTask[];
  readonly submissions: readonly SubmissionRecord[];
  readonly entries: readonly OldEntry[];
  readonly documents: readonly OldDocument[];
}

const SUPPORTED_SCHEMAS = new Set([1, 2]);

export function readOldSession(path: string): OldSession {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const {version} = db.prepare("SELECT version FROM durable_schema WHERE singleton = 1").get() as {version: number};
    if (!SUPPORTED_SCHEMAS.has(version)) throw new Error(`Session file schema ${version} is not one this migration reads (1 or 2).`);
    const rows = (sql: string) => db.prepare(sql).all() as Row[];
    const records = <T>(sql: string): T[] => rows(sql).map((row) => JSON.parse(String(row.record)) as T);
    const revisions = new Map<number, OldRevision[]>();
    for (const row of rows("SELECT document_id, seq, kind, version, content FROM document_revisions ORDER BY document_id, seq")) {
      const id = Number(row.document_id);
      const kind = String(row.kind);
      if (kind !== "base" && kind !== "delta") throw new Error(`Document ${id} has a revision of kind ${kind}.`);
      revisions.set(id, [...(revisions.get(id) ?? []), {seq: Number(row.seq), kind, version: Number(row.version), content: JSON.parse(String(row.content))}]);
    }
    const meta = db.prepare("SELECT next_id FROM durable_metadata WHERE singleton = 1").get() as Row | undefined;
    return {
      nextId: Number(meta?.next_id ?? 2),
      conversations: records<ConversationRecord>("SELECT record FROM conversations ORDER BY id"),
      tasks: records<OldTask>("SELECT record FROM tasks ORDER BY id"),
      submissions: records<SubmissionRecord>("SELECT record FROM submissions ORDER BY id"),
      entries: rows("SELECT commit_seq, record FROM entries ORDER BY id").map((row) => ({record: JSON.parse(String(row.record)) as EntryRecord, seq: Number(row.commit_seq)})),
      documents: rows("SELECT id, record FROM documents ORDER BY id").map((row) => ({
        record: JSON.parse(String(row.record)) as DocumentRecord,
        revisions: revisions.get(Number(row.id)) ?? [],
      })),
    };
  } finally {
    db.close();
  }
}

/**
 * A document's value and version at `seq` (`undefined`: its latest), as the old storage materialized it: its newest base
 * at or before `seq`, then the deltas after it. `undefined` when nothing was kept by then.
 */
export function documentValueAt(document: OldDocument, seq?: number): {readonly version: number; readonly value: JsonObject} | undefined {
  const kept = document.revisions.filter((revision) => seq === undefined || revision.seq <= seq);
  const baseIndex = kept.findLastIndex((revision) => revision.kind === "base");
  if (baseIndex === -1) return undefined;
  const base = kept[baseIndex]!;
  let value = structuredClone(base.content) as JsonObject;
  for (const revision of kept.slice(baseIndex + 1)) {
    if (revision.version !== base.version) throw new Error(`Document ${document.record.id} changes version without a base.`);
    value = apply(value, revision.content as readonly Op[]) as JsonObject;
  }
  return {version: base.version, value};
}

/** The current, unretired singleton document of `kind` in `scope`. */
export function findOldDocument(session: OldSession, kind: string, scope: DocumentRecord["scope"]): OldDocument | undefined {
  const inScope = (other: DocumentRecord["scope"]) =>
    other.kind === scope.kind &&
    (other.kind !== "conversation" || (scope.kind === "conversation" && other.conversationId === scope.conversationId)) &&
    (other.kind !== "task" || (scope.kind === "task" && other.taskId === scope.taskId));
  return session.documents.find(({record}) => record.kind === kind && record.retiredAt === undefined && record.key === undefined && inScope(record.scope));
}

/** A conversation's entries in id order: each ancestor's up to the lowest fork point below it first, as Durable scans them. */
export function conversationEntries(session: OldSession, conversationId: ConversationId, upper = Number.POSITIVE_INFINITY): EntryRecord[] {
  const conversation = session.conversations.find((candidate) => candidate.id === conversationId);
  const own = session.entries.filter(({record}) => record.conversationId === conversationId && record.id <= upper).map(({record}) => record);
  if (!conversation?.parent) return own;
  const {conversationId: parent, at} = conversation.parent;
  return [...conversationEntries(session, parent, Math.min(upper, at)), ...own];
}
