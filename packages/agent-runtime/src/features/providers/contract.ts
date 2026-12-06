import {local} from "@earendil-works/chord";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/natives/model-runtime";
import type {StoredModels} from "@supernova/agent-runtime/features/providers/lib/storage";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {ModelRuntime, PiModel} from "@supernova/agent-runtime/features/providers/natives/model-runtime";
export type {ProviderConfigInput} from "@supernova/agent-runtime/features/providers/lib/custom/apply";

export const ProvidersData = local("supernova.data.providers", {version: 1, params: {}, members: {}});

export interface Models {
  readonly runtime: ModelRuntime;
  readonly stored: StoredModels;
}

export const ModelsNative = nativeRegistry<Models>("supernova.native.models");
