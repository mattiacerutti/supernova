import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/contract";

export async function refreshAuthAndModels(modelRuntime: ModelRuntime): Promise<void> {
  await modelRuntime.refresh({allowNetwork: true, signal: AbortSignal.timeout(15_000)});
  const error = modelRuntime.getError();
  if (error) throw new Error(error);
}
