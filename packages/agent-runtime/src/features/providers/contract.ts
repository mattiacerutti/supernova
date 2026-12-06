import {local} from "@earendil-works/chord";
import type {Providers} from "@supernova/agent-runtime/features/providers/natives/providers";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {AuthStatus, ProviderLayer, Providers} from "@supernova/agent-runtime/features/providers/natives/providers";
export type {ConfiguredAuth} from "@supernova/agent-runtime/features/providers/lib/custom/merge";
export {configuredAuth} from "@supernova/agent-runtime/features/providers/lib/custom/merge";

export const ProvidersData = local("supernova.data.providers", {version: 1, params: {}, members: {}});

export const ProvidersNative = nativeRegistry<Providers>("supernova.native.providers");
