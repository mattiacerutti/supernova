import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import type {ModelRuntime, PiModel} from "@supernova/agent-runtime/features/providers/contract";

/**
 * The full catalog, not the availability snapshot, which lags provider registration and would reject just-installed
 * models. Credentials are checked at send.
 */
export function findSelectedModel(modelRuntime: ModelRuntime, modelReference: ModelReference): PiModel {
  const model = modelRuntime.getModel(modelReference.providerId, modelReference.id);
  if (!model) throw new Error("Selected model is not available.");
  return model;
}
