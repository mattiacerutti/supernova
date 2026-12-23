import type {PiExtensions} from "@supernova/engine/features/extensions/contract";
import type {Providers} from "@supernova/engine/features/providers/contract";

export async function workspaceModels(path: string, extensions: Pick<PiExtensions, "load">, providers: Pick<Providers, "listModels">) {
  // Project extensions can register providers before discovery.
  await extensions.load(path);
  return providers.listModels();
}
