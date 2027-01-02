import {awaitWithContext, type Context} from "@earendil-works/chord/context";
import type {Api, Model, Models, ModelThinkingLevel} from "@earendil-works/pi-ai";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";

const PI_THINKING_LEVELS = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"] satisfies ModelThinkingLevel[]);

/** The full catalog, not the availability snapshot, which lags provider registration. */
export function selectedModel(models: Models, reference: ModelReference): Model<Api> {
  const model = models.getModel(reference.providerId, reference.id);
  if (!model) throw new Error("Selected model is not available.");
  return model;
}

export async function authorizedModel(models: Models, reference: ModelReference, context: Context) {
  const model = selectedModel(models, reference);
  if (!(await awaitWithContext(models.checkAuth(model.provider), context))) throw new Error(`No API key for ${model.provider}/${model.id}`);
  return model;
}

export function agentFor(model: Model<Api>, thinkingLevel: string | undefined) {
  return {
    model: {provider: model.provider, modelId: model.id},
    thinkingLevel: thinkingLevel && PI_THINKING_LEVELS.has(thinkingLevel) ? (thinkingLevel as ModelThinkingLevel) : ("off" as const),
  };
}
