import {useMutation} from "@tanstack/react-query";
import type {HistorySide} from "@supernova/contracts/services/chat/procedures";
import {historyOf} from "@/features/sessions/api/chat-history";
import type {ChatOwner} from "@/runtime/client";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useLoadHistory(sessionId: string, conversationId: number | undefined, chat: ChatOwner | undefined, side: HistorySide) {
  const history = historyOf(useRuntime(), sessionId);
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
