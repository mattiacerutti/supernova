import {useMutation} from "@tanstack/react-query";
import type {HistorySide} from "@supernova/contracts/services/chat/procedures";
import type {ChatHistory} from "@/features/sessions/api/chat-history";
import type {ChatOwner} from "@/runtime/client";

export function useLoadHistory(
  sessionId: string,
  {conversationId, chat, history}: {conversationId?: number; chat: ChatOwner | undefined; history: ChatHistory},
  side: HistorySide
) {
  // `useMutation` returns a new object every render; its members are stable.
  const {isError, isPending, mutate} = useMutation({
    mutationKey: ["history", sessionId, conversationId, side],
    mutationFn: async () => (chat ? history.loadPage(chat, side) : undefined),
  });
  return {
    failed: isError,
    load: (): void => {
      if (!isPending && !isError) mutate();
    },
    retry: (): void => mutate(),
  };
}
