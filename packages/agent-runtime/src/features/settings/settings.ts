import type {GetConfigurationPayload} from "@supernova/contracts/services/configuration/procedures";
import {compile} from "@earendil-works/pi-schema";
import type {GetConfigurationResult} from "@supernova/contracts/services/configuration/procedures";
import {GetConfigurationResult as GetConfigurationResultSchema} from "@supernova/contracts/services/configuration/procedures";
import type {SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";

const validResult = compile(GetConfigurationResultSchema);

export function getConfiguration(settingsFiles: SettingsFiles, input: GetConfigurationPayload): GetConfigurationResult {
  try {
    const settings = input.projectPath === undefined ? settingsFiles.current() : settingsFiles.for(input.projectPath);
    const modelThinkingLevels = settings.modelThinkingLevels;
    const result = JSON.parse(
      JSON.stringify({
        modelDefaults: {
          providerId: settings.defaultProvider,
          modelId: settings.defaultModel,
          thinkingLevel: settings.defaultThinkingLevel,
          ...(Object.keys(modelThinkingLevels).length > 0 ? {modelThinkingLevels} : {}),
        },
      })
    ) as unknown;
    // Settings files are read as they are, malformed or not.
    if (!validResult.check(result)) throw new Error("The configuration is invalid.");
    return result;
  } catch {
    throw new Error("Unable to load configuration. Check the global and project settings.json files and model defaults.");
  }
}
