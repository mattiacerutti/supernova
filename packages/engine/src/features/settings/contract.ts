import type {SettingsFiles} from "@supernova/engine/features/settings/natives/settings-files";
import {nativeRegistry} from "@supernova/engine/lib/chord/natives";

export type {SettingsFiles} from "@supernova/engine/features/settings/natives/settings-files";
export type {Settings} from "@supernova/engine/features/settings/lib/values";
export {PROJECT_SETTINGS_DIR, SETTINGS_FILE} from "@supernova/engine/features/settings/natives/settings-files";

export const SettingsNative = nativeRegistry<SettingsFiles>("supernova.native.settings");
