import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {DeleteSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import {useMutation, useQueryClient} from "@tanstack/react-query";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {forgetSession} from "@/features/sessions/api/sessions-sync";
import {showToast} from "@/lib/toast";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useDeleteSession(projectPath: string) {
  const runtime = useRuntime();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: DeleteSessionPayload) => runtime.sessions.delete(input, context),
    onError: (error) => showToast("Couldn't finish deleting chat", error.message),
    onSuccess: (result, {sessionId}) => {
      forgetSession(runtime, sessionId, true);
      client.removeQueries({queryKey: sessionKeys.archiveHistory(sessionId)});
      void client.invalidateQueries({queryKey: sessionKeys.searches()});
      void client.invalidateQueries({queryKey: sessionKeys.branches(projectPath)});
      if (result.warning) showToast("Chat deleted", result.warning);
    },
  });
}
