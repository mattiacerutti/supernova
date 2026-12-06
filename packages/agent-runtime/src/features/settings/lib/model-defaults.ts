import {compile} from "@earendil-works/pi-schema";
import type {GetConfigurationResult} from "@supernova/contracts/services/configuration/procedures";
import {GetConfigurationResult as GetConfigurationResultSchema} from "@supernova/contracts/services/configuration/procedures";
import type {Settings} from "@supernova/agent-runtime/features/settings/lib/schema";

const validResult = compile(GetConfigurationResultSchema);

/** Throws when the settings hold a value the client cannot take. */
export function modelDefaults(settings: Settings): GetConfigurationResult {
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
