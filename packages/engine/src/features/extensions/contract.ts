import {local, method, nul} from "@earendil-works/chord";
import type {PiExtensions} from "@supernova/engine/features/extensions/natives/pi-extensions";
import {nativeRegistry} from "@supernova/engine/lib/chord/natives";

export type {PiExtensions, SessionExtensions} from "@supernova/engine/features/extensions/natives/pi-extensions";

export const PiExtensionsNative = nativeRegistry<PiExtensions>("supernova.native.pi-extensions");

export const ExtensionsState = local("supernova.state.extensions", {version: 1, params: {}, members: {update: method(undefined, nul())}});
