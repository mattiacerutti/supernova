import {compile} from "@earendil-works/pi-schema";
import type {GetSettingsResult} from "@supernova/contracts/services/settings/procedures";
import {GetSettingsResult as GetSettingsResultSchema} from "@supernova/contracts/services/settings/procedures";
import type {Settings} from "@supernova/agent-runtime/features/settings/lib/values";

const validResult = compile(GetSettingsResultSchema);

/** Throws when the settings hold a value the client cannot take. */
export function clientSettings(settings: Settings): GetSettingsResult {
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
}
