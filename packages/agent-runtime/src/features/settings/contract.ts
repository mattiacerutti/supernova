import type {SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";
export type {Settings} from "@supernova/agent-runtime/features/settings/lib/schema";
export {PROJECT_SETTINGS_DIR, SETTINGS_FILE} from "@supernova/agent-runtime/features/settings/natives/settings-files";

export const SettingsNative = nativeRegistry<SettingsFiles>("supernova.native.settings");
