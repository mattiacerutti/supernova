import {local, method, nul} from "@earendil-works/chord";
import type {PiExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {PiExtensions, SessionExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";

export const PiExtensionsNative = nativeRegistry<PiExtensions>("supernova.native.pi-extensions");

export const ExtensionsState = local("supernova.state.extensions", {version: 1, params: {}, members: {update: method(undefined, nul())}});
