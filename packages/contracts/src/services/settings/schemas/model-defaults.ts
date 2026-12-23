import {map, obj, oneOf, opt, type Static, str} from "@earendil-works/chord";

const thinkingLevel = oneOf("off", "minimal", "low", "medium", "high", "xhigh", "max");

export const ModelDefaults = obj({
  providerId: opt(str()),
  modelId: opt(str()),
  thinkingLevel: opt(thinkingLevel),
  modelThinkingLevels: opt(map(thinkingLevel)),
});

export type ModelDefaults = Static<typeof ModelDefaults>;
