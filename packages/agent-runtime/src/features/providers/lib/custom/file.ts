// models.json's schema, borrowed from Pi's (packages/coding-agent/src/core/model-config.ts at v1.9.1)

import {readFile} from "node:fs/promises";
import type {Static} from "@earendil-works/pi-schema";
import {arr, bool, compile, lit, map, num, obj, opt, str, unknown} from "@earendil-works/pi-schema";
import {ProviderCompatSchema} from "@earendil-works/pi-ai/providers/compat-schema";
import {ModelCostSchema, ModelInputLimitsSchema, ModelInputModalitySchema, ModelPromptCacheSchema, ThinkingLevelMapSchema} from "@earendil-works/pi-ai/providers/model-schema";
import {stripBom, stripJsonComments} from "@supernova/agent-runtime/lib/json-text";

export const MODELS_FILE = "models.json";

const SamplingParamsSchema = map(unknown());
const SamplingParamsByThinkingLevelSchema = obj(
  {
    off: opt(SamplingParamsSchema),
    minimal: opt(SamplingParamsSchema),
    low: opt(SamplingParamsSchema),
    medium: opt(SamplingParamsSchema),
    high: opt(SamplingParamsSchema),
    xhigh: opt(SamplingParamsSchema),
    max: opt(SamplingParamsSchema),
  },
  {open: true}
);
const HeadersSchema = map(str());
// An override's cost: every rate optional.
const PartialModelCostSchema = obj(
  {input: opt(num()), output: opt(num()), cacheRead: opt(num()), cacheWrite: opt(num()), imageOutput: opt(num()), tiers: opt(arr(unknown()))},
  {open: true}
);
const positive = () => num({exclusiveMinimum: 0});

const ModelDefinitionSchema = obj(
  {
    id: str({minLength: 1}),
    name: opt(str({minLength: 1})),
    api: opt(str({minLength: 1})),
    baseUrl: opt(str({minLength: 1})),
    reasoning: opt(bool()),
    thinkingLevelMap: opt(ThinkingLevelMapSchema),
    input: opt(arr(ModelInputModalitySchema)),
    inputLimits: opt(ModelInputLimitsSchema),
    cost: opt(ModelCostSchema),
    promptCache: opt(ModelPromptCacheSchema),
    contextWindow: opt(positive()),
    maxTokens: opt(positive()),
    samplingParams: opt(SamplingParamsSchema),
    samplingParamsByThinkingLevel: opt(SamplingParamsByThinkingLevelSchema),
    headers: opt(HeadersSchema),
    compat: opt(ProviderCompatSchema),
  },
  {open: true}
);

const ModelOverrideSchema = obj(
  {
    name: opt(str({minLength: 1})),
    reasoning: opt(bool()),
    thinkingLevelMap: opt(ThinkingLevelMapSchema),
    input: opt(arr(ModelInputModalitySchema)),
    inputLimits: opt(ModelInputLimitsSchema),
    cost: opt(PartialModelCostSchema),
    promptCache: opt(ModelPromptCacheSchema),
    contextWindow: opt(positive()),
    maxTokens: opt(positive()),
    samplingParams: opt(SamplingParamsSchema),
    samplingParamsByThinkingLevel: opt(SamplingParamsByThinkingLevelSchema),
    headers: opt(HeadersSchema),
    compat: opt(ProviderCompatSchema),
  },
  {open: true}
);

const ProviderConfigSchema = obj(
  {
    name: opt(str({minLength: 1})),
    baseUrl: opt(str({minLength: 1})),
    apiKey: opt(str({minLength: 1})),
    api: opt(str({minLength: 1})),
    oauth: opt(lit("radius")),
    headers: opt(HeadersSchema),
    compat: opt(ProviderCompatSchema),
    authHeader: opt(bool()),
    models: opt(arr(ModelDefinitionSchema)),
    modelOverrides: opt(map(ModelOverrideSchema)),
  },
  {open: true}
);

const ModelsConfigSchema = obj({$schema: opt(str()), providers: map(ProviderConfigSchema)}, {open: true});

const validateModelsConfig = compile(ModelsConfigSchema);

export type ModelsJsonModel = Static<typeof ModelDefinitionSchema>;
export type ModelsJsonModelOverride = Static<typeof ModelOverrideSchema>;
export type ModelsJsonProvider = Static<typeof ProviderConfigSchema>;

function formatValidationPath(path: string, keyword: string): string {
  const dotted = path.replace(/^\//, "").replace(/\//g, ".");
  return dotted || (keyword === "required" ? "providers" : "root");
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/** One read of models.json; an invalid file holds no providers and its error. */
export class ModelsFile {
  private readonly providers: ReadonlyMap<string, ModelsJsonProvider>;
  private readonly error: string | undefined;

  private constructor(providers: ReadonlyMap<string, ModelsJsonProvider>, error?: string) {
    this.providers = providers;
    this.error = error;
  }

  public static empty(): ModelsFile {
    return new ModelsFile(new Map());
  }

  public static async load(path: string): Promise<ModelsFile> {
    let content: string;
    try {
      content = await readFile(path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return ModelsFile.empty();
      return new ModelsFile(new Map(), `Failed to load models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${path}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonComments(stripBom(content)));
    } catch (error) {
      return new ModelsFile(new Map(), `Failed to parse models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${path}`);
    }

    if (!validateModelsConfig.check(parsed)) {
      const errors =
        validateModelsConfig
          .errors(parsed)
          .map((error) => `  - ${formatValidationPath(error.path, error.keyword)}: ${error.message}`)
          .join("\n") || "Unknown schema error";
      return new ModelsFile(new Map(), `Invalid models.json schema:\n${errors}\n\nFile: ${path}`);
    }

    const providers = new Map<string, ModelsJsonProvider>();
    for (const [providerId, provider] of Object.entries(parsed.providers)) providers.set(providerId, deepFreeze(structuredClone(provider)));
    return new ModelsFile(providers);
  }

  public getProvider(providerId: string): ModelsJsonProvider | undefined {
    return this.providers.get(providerId);
  }

  public getProviderIds(): readonly string[] {
    return [...this.providers.keys()];
  }

  public getError(): string | undefined {
    return this.error;
  }
}
