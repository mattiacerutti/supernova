import type {AgentState, ConversationView, EntryRecord, InboxState, LiveState, UsageState} from "@earendil-works/pi-durable";
import type {ChatContextUsage, ChatView} from "@supernova/contracts/services/chat/schemas";
import type {SessionState} from "@supernova/engine/features/chat/persistence/state";
import {pendingMessages} from "@supernova/engine/features/chat/lib/turns/pending";
import {historyPage, isTurnStart, withoutSystemEntries} from "@supernova/engine/features/chat/lib/transcript/history-pages";

export function chatDocument(input: {
  readonly view: ConversationView;
  readonly undone: readonly EntryRecord[];
  readonly lastUndoneTurnIndex?: number;
  readonly state: SessionState;
  readonly contextUsage: ChatContextUsage;
}): ChatView {
  const {contextUsage, state, view} = input;
  const active = withoutSystemEntries(view.entries);
  const pending = pendingMessages(view.docs["pi.inbox"] as InboxState | undefined);
  const live = view.docs["pi.live"] as LiveState | undefined;

  const entries = historyPage({side: "entries", entries: active});
  const undone = historyPage({
    side: "undone",
    entries: input.undone,
    ...(input.lastUndoneTurnIndex === undefined ? {} : {lastTurnIndex: input.lastUndoneTurnIndex}),
    ...(active.length > 0 ? {precedingEntryId: active.at(-1)!.id} : {}),
  });
  const copied = state.conversation === view.conversation.id ? state.lastCopiedTurnId : undefined;
  const copiedTurnId = copied !== undefined && (active.at(-1)?.id ?? 0) < copied ? active.findLast(isTurnStart)?.id : copied;

  return {
    ...(copiedTurnId === undefined ? {} : {lastCopiedTurnId: String(copiedTurnId)}),
    entries,
    undone,
    ...(pending.length ? {pending} : {}),

    // A fork takes the agent as it was at its fork point, so after an undo too it is the shown turns'.
    agent: (view.docs["pi.agent"] as AgentState | undefined) ?? {},
    live: live ?? {},
    usage: (view.docs["pi.usage"] as UsageState | undefined) ?? {models: {}, tools: {}},
    context: contextUsage,
  };
}
