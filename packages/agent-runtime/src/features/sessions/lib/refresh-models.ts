import type {Providers} from "@supernova/agent-runtime/features/providers/contract";

export async function refreshAuthAndModels(providers: Providers): Promise<void> {
  await providers.refresh({allowNetwork: true, signal: AbortSignal.timeout(15_000)});
  const error = providers.error();
  if (error) throw new Error(error);
}
