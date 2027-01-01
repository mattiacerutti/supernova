import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {useMutation} from "@tanstack/react-query";
import {useState} from "react";
import {ChatHistory, useChat} from "@/features/sessions/api/chat-history";
import {useLoadHistory} from "@/features/sessions/api/conversation/load-history";
import {sessionView} from "@/features/sessions/lib/session-view";
import {showToast} from "@/lib/toast";

export function useSubagent(sessionId: string, conversationId: number) {
  const [history] = useState(() => new ChatHistory(() => undefined));
  const {chat, document, loadError} = useChat(sessionId, conversationId, history);
  const earlier = useLoadHistory(sessionId, {conversationId, chat, history}, "entries");
  const stop = useMutation({
    mutationFn: async () => {
      if (!chat) throw new Error("Subagent is not connected.");
      await chat.abort(BACKGROUND_CONTEXT);
    },
    onError: (error) => showToast("Unable to stop subagent", error.message, {type: "error"}),
  });
  const view = sessionView({session: document, record: undefined, entry: undefined});
  return {...view, loadError, earlier, stop};
}
