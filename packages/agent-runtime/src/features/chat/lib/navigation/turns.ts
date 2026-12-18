import type {Context} from "@earendil-works/chord/context";
import type {ConversationId, EntryId, Harness} from "@earendil-works/pi-durable";
import {AgentDoc, configure} from "@earendil-works/pi-durable";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/active-work";
import {readEntries} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {isTurnStart} from "@supernova/agent-runtime/features/chat/lib/transcript/history-pages";

export type Navigation = {kind: "undo" | "redo"} | {kind: "revert"; turnId: string};

/** Backward hides the selected turn; forward includes it, through any following compaction. */
async function destination(harness: Harness, full: ConversationId, shown: number, input: Navigation, context: Context) {
  const target = input.kind === "revert" ? input.turnId : undefined;
  const backward = target === undefined ? input.kind === "undo" : Number(target) <= shown;
  const range = backward ? {order: "descending" as const, through: shown} : {order: "ascending" as const, after: shown};
  let selected: EntryId | undefined;
  let point: EntryId | undefined;
  for await (const entry of readEntries(harness, full, range, context)) {
    if (selected !== undefined && backward) return {point: entry.id};
    if (isTurnStart(entry)) {
      if (selected !== undefined) break;
      if (target === undefined || String(entry.id) === target) selected = entry.id;
    }
    point = entry.id;
  }
  if (selected === undefined) {
    if (target !== undefined) throw new Error("Turn not found.");
    throw new Error(`No turn is available to ${input.kind}.`);
  }
  return backward ? {point: null, first: selected} : {point: point!};
}

export async function navigate(harness: Harness, cwd: string, input: Navigation, context: Context): Promise<void> {
  const {conversation, full, shown, end} = await harness.commit(async (tx) => {
    const {conversation, redoConversation} = await idleSession(tx);
    const shown = await tx.latestEntryId(conversation);
    const end = redoConversation === undefined ? shown : await tx.latestEntryId(redoConversation);
    return {conversation, full: redoConversation ?? conversation, shown, end};
  }, context);
  const {point, first} = await destination(harness, full, shown ?? 0, input, context);
  // Before the first turn there's no entry to fork at. Keep the agent that turn began with.
  const agent = first === undefined ? undefined : await harness.snapshotAsOf(AgentDoc, full, first, context);
  await harness.commit(async (tx) => {
    const state = await idleSession(tx);
    // History was read outside the commit so a long rewind doesn't hold the writer.
    if (
      state.conversation !== conversation ||
      (state.redoConversation ?? state.conversation) !== full ||
      (full !== conversation && (await tx.latestEntryId(full)) !== end) ||
      (await tx.latestEntryId(conversation)) !== shown
    ) {
      throw new Error("The conversation changed during navigation.");
    }
    if (point === end) {
      state.conversation = full;
      delete state.redoConversation;
      return;
    }
    const ownership = {kind: "ownerless"} as const;
    const known = state.forks[String(point)];
    // A previous fork can have grown past its original end after a send.
    if (known !== undefined && ((await tx.latestEntryId(known)) ?? null) === point) state.conversation = known;
    else if (point === null) {
      state.conversation = (await tx.createConversation({ownership})).id;
      await configure(tx, state.conversation, {cwd, ...(agent?.model ? {model: agent.model, thinkingLevel: agent.thinkingLevel ?? "off"} : {})});
    } else state.conversation = (await tx.forkConversation(full, point, {ownership})).id;
    state.redoConversation = full;
    state.forks[String(point)] = state.conversation;
  }, context);
}
