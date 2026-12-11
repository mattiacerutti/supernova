// p2's procedure (apps/p2/scripts/migrate-durable.ts). SQLite storage keeps no commit log, so the records are replayed
// as commits in seq order: seqs are renumbered but keep their order, and ids stay. Unlike p2, the old file is never
// opened through pi-durable (`old-session.ts`): what the conversion reads cannot change with a library upgrade.
import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import type {
  Cursor,
  DocumentContent,
  DocumentCreate,
  DocumentId,
  DocumentRecord,
  EntryId,
  JsonObject,
  Page,
  Seq,
  Storage,
  StorageWrite,
  TaskRecord,
} from "@earendil-works/pi-durable";
import type {OldDocument, OldSession} from "@supernova/agent-runtime/migrations/user-data/old-session";
import {conversationEntries, documentValueAt} from "@supernova/agent-runtime/migrations/user-data/old-session";

export type SeqMap = ReadonlyMap<number, number>;

export interface DurableCounts {
  readonly conversations: number;
  readonly entries: number;
  readonly tasks: number;
  readonly submissions: number;
  readonly documents: number;
  readonly revisions: number;
}

/** Each batch is one backend transaction. */
const COMMITS_PER_CALL = 200;
const PAGE = 500;

export async function convertDurable(old: OldSession, storage: Storage, store: ChordStore, context: Context): Promise<{readonly seqs: SeqMap; readonly counts: DurableCounts}> {
  const first: StorageWrite[] = [
    ...old.conversations.map((value) => ({type: "conversation" as const, value})),
    ...old.tasks.map((value) => ({type: "task" as const, value: value as TaskRecord<never, never, never>})),
    ...old.submissions.map((value) => ({type: "submission" as const, value})),
  ];
  const bySeq = new Map<number, StorageWrite[]>();
  const at = (seq: number): StorageWrite[] => {
    const writes = bySeq.get(seq) ?? [];
    bySeq.set(seq, writes);
    return writes;
  };
  for (const {record, seq} of old.entries) at(seq).push({type: "entry", value: record});
  for (const document of old.documents) replayDocument(document, at);
  // Ids Durable minted ahead stay taken: the allocator continues past the old next id.
  store.ids.raise(old.nextId - 1);
  const seqs = new Map<number, number>();
  const order = [...bySeq.keys()].sort((a, b) => a - b);
  const batches: {old: number | undefined; writes: StorageWrite[]}[] = [{old: undefined, writes: first}, ...order.map((seq) => ({old: seq, writes: bySeq.get(seq)!}))];
  for (let start = 0; start < batches.length; start += COMMITS_PER_CALL) {
    const chunk = batches.slice(start, start + COMMITS_PER_CALL);
    const result = await storage.commit(
      chunk.map((batch) => batch.writes),
      (index, seq) => {
        const seqBefore = chunk[index]!.old;
        if (seqBefore !== undefined) seqs.set(seqBefore, seq);
      },
      context
    );
    if (result.kind === "refused" || result.stored !== chunk.length)
      throw new Error("The store refused a replayed commit", {cause: result.kind === "refused" ? result.refused : undefined});
  }
  return {
    seqs,
    counts: {
      conversations: old.conversations.length,
      entries: old.entries.length,
      tasks: old.tasks.length,
      submissions: old.submissions.length,
      documents: old.documents.length,
      revisions: old.documents.reduce((sum, document) => sum + document.revisions.length, 0),
    },
  };
}

/**
 * A checkpointed document starts from its earliest kept revision, whose earlier states were never readable. A retired
 * latest-only document starts empty: it is never read again.
 */
function replayDocument({record, revisions}: OldDocument, at: (seq: number) => StorageWrite[]): void {
  const {id} = record;
  // A creation names neither seq: the store stamps them.
  const {createdAt, retiredAt, ...create} = record;
  const [base, ...later] = revisions;
  if (base !== undefined && base.kind !== "base") throw new Error(`Document ${id}'s earliest revision is no base`);
  if (base === undefined && retiredAt === undefined) throw new Error(`Live document ${id} has no content`);
  const content: Extract<DocumentContent, {kind: "base"}> =
    base === undefined ? {kind: "base", version: 1, value: {}} : {kind: "base", version: base.version, value: base.content as JsonObject};
  at(createdAt).push({type: "document.create", record: create as DocumentCreate, content});
  for (const revision of later) {
    const change: DocumentContent =
      revision.kind === "base"
        ? {kind: "base", version: revision.version, value: revision.content as JsonObject}
        : {kind: "delta", version: revision.version, ops: revision.content as Extract<DocumentContent, {kind: "delta"}>["ops"]};
    at(revision.seq).push({type: "document.change", id, content: change});
  }
  if (retiredAt !== undefined) at(retiredAt).push({type: "document.retire", id});
}

/**
 * Reads the new store through `Storage`, as Durable reads, and compares it with what the old file holds: what Durable
 * will see is what must match.
 */
export async function verifyDurable(old: OldSession, after: Storage, seqs: SeqMap, context: Context): Promise<void> {
  const mapSeq = (seq: number): number => {
    const mapped = seqs.get(seq);
    if (mapped === undefined) throw new Error(`No new seq for old seq ${seq}`);
    return mapped;
  };
  const same = (what: string, a: unknown, b: unknown): void => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} differs after the conversion`);
  };
  same("conversations", old.conversations, await all((cursor) => after.scanConversations({}, PAGE, cursor, context)));
  same("tasks", old.tasks, await all((cursor) => after.scanTasks({}, PAGE, cursor, context)));
  same("submissions", old.submissions, await all((cursor) => after.scanSubmissions({}, PAGE, cursor, context)));
  for (const {record, seq} of old.entries) {
    const stored = await after.entry(record.id as EntryId, context);
    if (stored === undefined) throw new Error(`Entry ${record.id} is missing after the conversion`);
    same(`entry ${record.id}`, record, stored.entry);
    if (stored.commitSeq !== mapSeq(seq)) throw new Error(`Entry ${record.id}'s commit seq differs after the conversion`);
  }
  // Fork-aware: a conversation's entries include its parent's up to its fork point, as Durable reads them.
  for (const conversation of old.conversations) {
    const expected = conversationEntries(old, conversation.id);
    const stored = await all((cursor) => after.scanEntries({conversationId: conversation.id, order: "ascending"}, PAGE, cursor, context));
    same(`entries of ${conversation.id}`, expected, stored);
  }
  const mapped = (record: DocumentRecord): DocumentRecord => ({
    ...record,
    createdAt: mapSeq(record.createdAt) as Seq,
    ...(record.retiredAt === undefined ? {} : {retiredAt: mapSeq(record.retiredAt) as Seq}),
  });
  for (const document of old.documents) {
    const {record} = document;
    const stored = await after.document(record.id as DocumentId, "current", context);
    if (record.retiredAt !== undefined) {
      if (stored !== undefined) throw new Error(`Retired document ${record.id} is current after the conversion`);
      continue;
    }
    const expected = documentValueAt(document);
    same(`document ${record.id}`, [mapped(record), expected?.version, expected?.value], [stored?.record, stored?.version, stored?.value]);
    if (record.scope.kind !== "conversation" || record.history !== "rewindable") continue;
    for (const revision of document.revisions) {
      const at = documentValueAt(document, revision.seq);
      const then = await after.document(record.id as DocumentId, mapSeq(revision.seq) as Seq, context);
      same(`document ${record.id} at seq ${revision.seq}`, [at?.version, at?.value], [then?.version, then?.value]);
    }
  }
}

async function all<T>(page: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: Cursor | undefined;
  do {
    const result = await page(cursor);
    items.push(...result.items);
    cursor = result.next;
  } while (cursor !== undefined);
  return items;
}
