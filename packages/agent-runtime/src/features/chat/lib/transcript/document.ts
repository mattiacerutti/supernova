import type {AgentState, ConversationView, EntryRecord, LiveState, UsageState} from "@earendil-works/pi-durable";
import type {ChatContextUsage, ChatDocument} from "@supernova/contracts/services/chat/schemas";
import type {SessionState} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {historyPage, isTurnStart, withoutSystemEntries} from "@supernova/agent-runtime/features/chat/lib/transcript/history-pages";

// Changes when the conversation moves or grows: then its context usage is stale.
export function contextKey(frame: {readonly state: SessionState; readonly view: ConversationView}): string {
  const {state, view} = frame;
  return `${state.conversation}:${view.entries.at(-1)?.id ?? view.before}`;
}

export function chatDocument(input: {
  readonly record: Pick<SessionRecord, "id">;
  readonly view: ConversationView;
  readonly undone: readonly EntryRecord[];
  readonly lastUndoneTurnIndex?: number;
  readonly state: SessionState;
  readonly contextUsage: ChatContextUsage;
}): ChatDocument {
  const {contextUsage, record, state, view} = input;
  const active = withoutSystemEntries(view.entries);
  const live = view.docs["pi.live"] as LiveState | undefined;
  const runStart = live?.run?.first;

  const entries = historyPage({side: "entries", entries: active});
  const undone = historyPage({
    side: "undone",
    entries: input.undone,
    ...(input.lastUndoneTurnIndex === undefined ? {} : {lastTurnIndex: input.lastUndoneTurnIndex}),
    ...(active.length > 0 ? {precedingEntryId: active.at(-1)!.id} : {}),
  });
  const copied = state.lastCopiedTurnId;
  const copiedTurnId = copied !== undefined && (active.at(-1)?.id ?? 0) < copied ? active.findLast(isTurnStart)?.id : copied;

  return {
    id: record.id,
    ...(copiedTurnId === undefined ? {} : {lastCopiedTurnId: String(copiedTurnId)}),
    entries,
    undone,
    // A fork takes the agent as it was at its fork point, so after an undo too it is the shown turns'.
    agent: (view.docs["pi.agent"] as AgentState | undefined) ?? {},
    live: live ?? {},
    usage: (view.docs["pi.usage"] as UsageState | undefined) ?? {models: {}, tools: {}},
    ...(runStart === undefined ? {} : {runStart}),
    context: contextUsage,
  };
}
