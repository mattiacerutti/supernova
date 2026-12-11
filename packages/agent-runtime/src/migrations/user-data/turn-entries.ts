import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {createModels} from "@earendil-works/pi-ai/models";
import type {ConversationId, Cursor, EntryDraft, EntryId, EntryRecord, JsonObject, Page, Storage} from "@earendil-works/pi-durable";
import {AgentDoc, createRegistry, Harness, ROOT_CONVERSATION_ID, UsageDoc} from "@earendil-works/pi-durable";
import type {UserEntryData, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {USER_ENTRY_KIND} from "@supernova/contracts/services/chat/schemas";
import type {CheckpointRef, SessionState, TurnCheckpoints} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {SessionStateDoc} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {durableStorage} from "@supernova/agent-runtime/lib/chord/store";
import type {OldSession} from "@supernova/agent-runtime/migrations/user-data/old-session";
import {conversationEntries, documentValueAt, findOldDocument} from "@supernova/agent-runtime/migrations/user-data/old-session";

interface OldTurnRecord extends TurnCheckpoints {
  readonly contentParts: UserMessageContentPart[];
}

/** Version 1: each turn a `pi.user` entry with a record here holding what the user wrote; undo moved `leaf`. */
export interface VersionOneState {
  readonly branch?: ConversationId;
  /** The last shown entry of `branch`: absent at its end, `null` when nothing is shown. */
  readonly leaf?: number | null;
  readonly current?: CheckpointRef;
  readonly turns?: Readonly<Record<string, OldTurnRecord>>;
}

const BATCH = 500;
const PAGE = 500;

/** The session's state when it is version 1, which needs its entries rewritten; `undefined` for a later one. */
export function versionOneState(old: OldSession): VersionOneState | undefined {
  const document = findOldDocument(old, SessionStateDoc.definition.kind, {kind: "session"});
  const stored = document && documentValueAt(document);
  return stored && stored.version < SessionStateDoc.definition.version ? (stored.value as VersionOneState) : undefined;
}

function conversationDoc(old: OldSession, kind: string, conversationId: ConversationId): JsonObject | undefined {
  const document = findOldDocument(old, kind, {kind: "conversation", conversationId});
  return document && documentValueAt(document)?.value;
}

function draftOf(entry: EntryRecord, ids: ReadonlyMap<number, number>, turn: UserEntryData | undefined): EntryDraft {
  const mapped = (id: number): EntryId => {
    const next = ids.get(id);
    if (next === undefined) throw new Error(`Entry ${entry.id} refers to entry ${id}, which is not in its history.`);
    return next as EntryId;
  };
  return {
    kind: turn ? USER_ENTRY_KIND : entry.kind,
    ...(entry.model ? {model: entry.model} : {}),
    ...(turn ? {data: JSON.parse(JSON.stringify(turn)) as never} : entry.data === undefined ? {} : {data: entry.data}),
    ...(entry.head === undefined ? {} : {head: entry.head === entry.id ? "self" : mapped(entry.head)}),
    ...(entry.edits === undefined ? {} : {edits: entry.edits.map((edit) => ({...edit, target: mapped(edit.target)}))}),
  } as EntryDraft;
}

/** What `writeTurnEntries` wrote, for `verifyTurnEntries` to read back. */
export interface Rewritten {
  /** Each copied entry's new id, by its old one. */
  readonly ids: ReadonlyMap<number, number>;
  readonly state: Pick<SessionState, "conversation" | "redoConversation" | "forks" | "workspaceCheckpoint" | "checkpoints">;
}

/**
 * Durable cannot edit entries, so a version 1 session's branch is copied into `store` as new entries, each turn's user
 * entry a `supernova.user` one. Not copied: finished tasks, submissions, abandoned forks and the agent's history.
 */
export async function writeTurnEntries(old: OldSession, state: VersionOneState, store: ChordStore, context: Context): Promise<Rewritten> {
  const branchId = state.branch ?? (ROOT_CONVERSATION_ID as ConversationId);
  const branch = conversationEntries(old, branchId);
  const agent = conversationDoc(old, AgentDoc.definition.kind, branchId);
  const usage = conversationDoc(old, UsageDoc.definition.kind, branchId);
  const turns = state.turns ?? {};
  const harness = await Harness.open(await durableStorage(store, context), {models: createModels(), registry: createRegistry()}, context);
  try {
    const root = await harness.root(context);
    // Before the entries: a fork takes the agent as of its fork point.
    if (agent) await root.commit(async (tx) => void Object.assign(await tx.doc(AgentDoc, root.id), agent), context);
    const ids = new Map<number, number>();
    const checkpoints: Record<string, TurnCheckpoints> = {};
    let turnIndex = 0;
    for (let start = 0; start < branch.length; start += BATCH) {
      await root.commit(async (tx) => {
        for (const entry of branch.slice(start, start + BATCH)) {
          const record = entry.kind === "pi.user" ? turns[String(entry.id)] : undefined;
          const turn = record && {contentParts: record.contentParts, turnIndex: turnIndex++};
          const copied = await tx.appendEntry(root.id, draftOf(entry, ids, turn));
          ids.set(entry.id, copied.id);
          if (record) checkpoints[String(copied.id)] = {capture: record.capture, before: record.before, ...(record.after ? {after: record.after} : {})};
        }
      }, context);
    }

    const point = state.leaf === undefined || state.leaf === null ? state.leaf : ids.get(state.leaf);
    if (point === undefined && state.leaf !== undefined) throw new Error(`The undo point ${state.leaf} is not on the session's branch.`);
    const fork =
      point === undefined
        ? undefined
        : point === null
          ? await harness.createConversation({ownership: {kind: "ownerless"}}, context)
          : await root.fork(point as EntryId, {ownership: {kind: "ownerless"}}, context);

    await harness.commit(async (tx) => {
      if (usage) Object.assign(await tx.doc(UsageDoc, root.id), usage);
      // An empty conversation has no fork point to take the agent from.
      if (fork && point === null && agent) Object.assign(await tx.doc(AgentDoc, fork.id), agent);

      const next = (await tx.doc(SessionStateDoc)) as unknown as SessionState;
      next.checkpoints = checkpoints;
      if (state.current) next.workspaceCheckpoint = state.current;
      if (fork) {
        next.conversation = fork.id;
        next.redoConversation = root.id;
        next.forks = {[String(point)]: fork.id};
      }
    }, context);
    const written = {
      conversation: fork?.id ?? root.id,
      ...(fork ? {redoConversation: root.id} : {}),
      forks: fork ? {[String(point)]: fork.id} : {},
      ...(state.current ? {workspaceCheckpoint: state.current} : {}),
      checkpoints,
    };
    return {ids, state: written};
  } finally {
    await harness.close(context);
  }
}

/**
 * Reads the rewritten session back through `Storage` and compares it with the old one: the branch's entries in order
 * with what each holds (a turn's `supernova.user` data, references to earlier entries mapped to their new ids), and the
 * state's conversations, undo fork, workspace checkpoint and each turn's checkpoints.
 */
export async function verifyTurnEntries(old: OldSession, state: VersionOneState, rewritten: Rewritten, after: Storage, context: Context): Promise<void> {
  const same = (what: string, a: unknown, b: unknown): void => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} changed in the rewrite`);
  };
  const turns = state.turns ?? {};
  let turnIndex = 0;
  const expected = conversationEntries(old, state.branch ?? (ROOT_CONVERSATION_ID as ConversationId)).map((entry) => {
    const record = entry.kind === "pi.user" ? turns[String(entry.id)] : undefined;
    const draft = draftOf(entry, rewritten.ids, record && {contentParts: record.contentParts, turnIndex: turnIndex++});
    return {id: rewritten.ids.get(entry.id), ...draft};
  });
  const stored = await all((cursor) => after.scanEntries({conversationId: ROOT_CONVERSATION_ID as ConversationId, order: "ascending"}, PAGE, cursor, context));
  // A draft names its own head "self"; the record names it by id.
  const shape = (entry: EntryRecord) => ({
    id: entry.id,
    kind: entry.kind,
    ...(entry.model ? {model: entry.model} : {}),
    ...(entry.data === undefined ? {} : {data: entry.data}),
    ...(entry.head === undefined ? {} : {head: entry.head === entry.id ? "self" : entry.head}),
    ...(entry.edits === undefined ? {} : {edits: entry.edits}),
  });
  same("The session's entries", expected, stored.map(shape));

  const document = await after.findDocument({kind: SessionStateDoc.definition.kind, scope: {kind: "session"}}, "current", context);
  const written = document && (await after.document(document.id, "current", context));
  if (written?.version !== SessionStateDoc.definition.version) throw new Error("The session's state was not rewritten");
  const value = written.value as unknown as SessionState;
  same("The session's state", rewritten.state, {
    conversation: value.conversation,
    ...(value.redoConversation === undefined ? {} : {redoConversation: value.redoConversation}),
    forks: value.forks,
    ...(value.workspaceCheckpoint === undefined ? {} : {workspaceCheckpoint: value.workspaceCheckpoint}),
    checkpoints: value.checkpoints,
  });
  // The state's turns point at entries that hold them.
  for (const id of Object.keys(rewritten.state.checkpoints)) {
    if (!stored.some((entry) => String(entry.id) === id && entry.kind === USER_ENTRY_KIND)) throw new Error(`Turn ${id}'s checkpoints name no turn after the rewrite`);
  }
}

/** What a rewritten session holds, as Durable reads it: for the migration's summary. */
export async function rewrittenCounts(after: Storage, context: Context): Promise<{readonly conversations: number; readonly documents: number}> {
  const conversations = await all((cursor) => after.scanConversations({}, PAGE, cursor, context));
  let documents = (await all((cursor) => after.scanDocuments({scope: {kind: "session"}, at: "current"}, PAGE, cursor, context))).length;
  for (const {id} of conversations) {
    documents += (await all((cursor) => after.scanDocuments({scope: {kind: "conversation", conversationId: id}, at: "current"}, PAGE, cursor, context))).length;
  }
  return {conversations: conversations.length, documents};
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
