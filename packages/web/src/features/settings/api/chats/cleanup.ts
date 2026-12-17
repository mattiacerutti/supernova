import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {useHold, useWatch} from "@earendil-works/chord/react";
import {useMutation} from "@tanstack/react-query";
import type {CleanupChange, CleanupPreview} from "@supernova/contracts/services/sessions/procedures";
import {CleanupService} from "@supernova/contracts/services/sessions/services";
import {showToast} from "@/lib/toast";

export function useCleanup() {
  const service = useHold(CleanupService, {});
  const settings = useWatch(service?.settings);
  const preview = useMutation({
    mutationFn: async (input: CleanupChange) => {
      if (!service) throw new Error("Cleanup settings are unavailable.");
      return service.preview(input, context);
    },
    onError: (error) => showToast("Couldn't preview cleanup", error.message),
  });
  const confirm = useMutation({
    mutationFn: async ({token}: CleanupPreview) => {
      if (!service) throw new Error("Cleanup settings are unavailable.");
      return service.confirm({token}, context);
    },
    onError: (error) => showToast("Couldn't update cleanup settings", error.message),
  });
  return {settings, preview, confirm};
}
