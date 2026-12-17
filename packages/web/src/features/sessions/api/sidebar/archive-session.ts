import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {ArchiveSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import {useMutation, useQueryClient} from "@tanstack/react-query";
import {useWatched} from "@/runtime/hooks/use-watched";
import {useSessionOptimismStore} from "@/features/sessions/stores/session-optimism-store";
import {useRestoreSession} from "@/features/sessions/api/archives/restore-session";
import {forgetSession} from "@/features/sessions/api/sessions-sync";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {showToast} from "@/lib/toast";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useArchiveSession() {
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const {mutate: restore} = useRestoreSession();
  return useMutation({
    mutationFn: (input: ArchiveSessionPayload) => runtime.sessions.archive(input, context),
    onMutate: ({sessionId}) => useSessionOptimismStore.getState().patchOptimism(sessionId, {archived: true}),
    onError: (error, {sessionId}) => {
      useSessionOptimismStore.getState().patchOptimism(sessionId, {archived: undefined});
      showToast("Couldn't archive chat", error.message);
    },
    onSuccess: ({sessionId}) => {
      forgetSession(runtime, sessionId);
      void queryClient.invalidateQueries({queryKey: sessionKeys.searches()});
      showToast("Chat archived", "", {actionProps: {children: "Undo", onClick: () => restore(sessionId)}});
    },
  });
}

export function useTerminalCount(sessionId: string): number {
  return useWatched(
    useRuntime().workspace.terminals,
    (list) => Object.values(list?.terminals ?? {}).filter((terminal) => terminal.sessionId === sessionId && terminal.exitCode === undefined).length
  );
}
