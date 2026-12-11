import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {createModels} from "@earendil-works/pi-ai/models";
import type {ConversationId, EntryDraft, EntryId, EntryRecord, JsonObject, Storage} from "@earendil-works/pi-durable";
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

/**
 * Durable cannot edit entries, so a version 1 session's branch is copied into `store` as new entries, each turn's user
 * entry a `supernova.user` one. Not copied: finished tasks, submissions, abandoned forks and the agent's history.
 * Resolves with the number of entries copied.
 */
export async function writeTurnEntries(old: OldSession, state: VersionOneState, store: ChordStore, context: Context): Promise<number> {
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
  } finally {
    await harness.close(context);
  }
  return branch.length;
}

/**
 * Reads the rewritten session back through `Storage`: the branch's messages in order, each turn a `supernova.user`
 * entry, and the state pointing at the conversation that ends at the undo point.
 */
export async function verifyTurnEntries(old: OldSession, state: VersionOneState, after: Storage, context: Context): Promise<void> {
  const turns = state.turns ?? {};
  const expected = conversationEntries(old, state.branch ?? (ROOT_CONVERSATION_ID as ConversationId)).map((entry) => [
    entry.kind === "pi.user" && turns[String(entry.id)] !== undefined ? USER_ENTRY_KIND : entry.kind,
    entry.model,
  ]);
  const stored: EntryRecord[] = [];
  let cursor;
  do {
    const page = await after.scanEntries({conversationId: ROOT_CONVERSATION_ID as ConversationId, order: "ascending"}, 512, cursor, context);
    stored.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  if (JSON.stringify(stored.map((entry) => [entry.kind, entry.model])) !== JSON.stringify(expected)) throw new Error("The session's entries differ after the rewrite");
  const document = await after.findDocument({kind: SessionStateDoc.definition.kind, scope: {kind: "session"}}, "current", context);
  const written = document && (await after.document(document.id, "current", context));
  if (written?.version !== SessionStateDoc.definition.version) throw new Error("The session's state was not rewritten");
}
