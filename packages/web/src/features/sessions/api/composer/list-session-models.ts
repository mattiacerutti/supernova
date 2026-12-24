import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {skipToken, useQuery, useQueryClient} from "@tanstack/react-query";
import type {ComposerSource} from "@/features/sessions/api/composer/service";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {showToast} from "@/lib/toast";

export function useSessionModels({projectPath, service}: ComposerSource) {
  const queryClient = useQueryClient();
  const queryKey = sessionKeys.models(projectPath);

  return useQuery({
    queryKey,
    queryFn: service
      ? async ({signal}) => {
          try {
            return await service.models(context);
          } catch (error) {
            // Leaving the composer releases its reference, rejecting outstanding calls.
            const state = service.state.value;
            if (!signal.aborted && !(state.kind === "ended" && state.error.code === "released")) {
              showToast("Unable to load models", "Check your settings and extensions, then retry.", {
                id: `models-load-error:${projectPath}`,
                actionProps: {children: "Retry", onClick: () => void queryClient.invalidateQueries({queryKey})},
              });
            }
            throw error;
          }
        }
      : skipToken,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
