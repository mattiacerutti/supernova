import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {useMutation, useQueryClient} from "@tanstack/react-query";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {showToast} from "@/lib/toast";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useRestoreSession() {
  const runtime = useRuntime();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => runtime.sessions.restore({sessionId}, context),
    onError: (error) => showToast("Couldn't restore chat", error.message),
    onSuccess: () => {
      void client.invalidateQueries({queryKey: sessionKeys.searches()});
    },
  });
}
