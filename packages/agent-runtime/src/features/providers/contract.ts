import {local} from "@earendil-works/chord";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/natives/model-runtime";
import type {ModelTables} from "@supernova/agent-runtime/features/providers/natives/model-tables";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {ModelRuntime, PiModel} from "@supernova/agent-runtime/features/providers/natives/model-runtime";
export type {ProviderConfigInput} from "@supernova/agent-runtime/features/providers/lib/models/provider-composer";

export interface ModelTablesValue {
  readonly deviceId: () => Promise<string>;
}

export const ModelTablesStore = local("supernova.store.model-tables", {version: 1, params: {}, members: {}});
export const ModelTablesNative = nativeRegistry<ModelTablesValue>("supernova.native.model-tables");

export interface Models {
  readonly runtime: ModelRuntime;
  readonly tables: ModelTables;
}

export const ModelsNative = nativeRegistry<Models>("supernova.native.models");
