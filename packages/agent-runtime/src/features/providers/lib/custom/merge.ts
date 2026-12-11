// How models.json fields merge over a provider's models and auth, borrowed from Pi's provider composer
// (packages/coding-agent/src/core/provider-composer.ts at v1.9.1), chat models only.

import type {AnyModel, Api, ApiKeyAuth, AuthContext, AuthInteraction, AuthResult, Model, ModelAuth, OAuthAuth, ProviderAuth, ProviderHeaders} from "@earendil-works/pi-ai";
import {isModelType} from "@earendil-works/pi-ai";
import type {ModelsJsonModel, ModelsJsonModelOverride, ModelsJsonProvider} from "@supernova/agent-runtime/features/providers/lib/custom/file";
import {getConfigValueEnvVarNames, isCommandConfigValue, resolveConfigValueOrThrow, resolveHeadersOrThrow} from "@supernova/agent-runtime/features/providers/lib/custom/values";

function mergeCompat(base: Model<Api>["compat"], override: Model<Api>["compat"] | ModelsJsonModelOverride["compat"]): Model<Api>["compat"] {
  if (!override) return base;
  const merged = {...base, ...override} as NonNullable<Model<Api>["compat"]>;
  const baseNested = base as Record<string, unknown> | undefined;
  const overrideNested = override as Record<string, unknown>;
  const mergedNested = merged as Record<string, unknown>;
  for (const key of ["openRouterRouting", "vercelGatewayRouting", "chatTemplateKwargs", "chatTemplateArgs"] as const) {
    const baseValue = baseNested?.[key];
    const overrideValue = overrideNested[key];
    if ((typeof baseValue === "object" && baseValue !== null) || (typeof overrideValue === "object" && overrideValue !== null)) {
      mergedNested[key] = {...(baseValue as object | undefined), ...(overrideValue as object | undefined)};
    }
  }
  return merged;
}

function mergeInputLimits(base: Model<Api>["inputLimits"], override: ModelsJsonModelOverride["inputLimits"]): Model<Api>["inputLimits"] {
  if (!override) return base;
  return {
    ...base,
    ...override,
    images: override.images
      ? {
          ...base?.images,
          ...override.images,
          resize: override.images.resize ? {...base?.images?.resize, ...override.images.resize} : base?.images?.resize,
        }
      : base?.images,
  };
}

function mergeSamplingParamsByThinkingLevel(
  base: Model<Api>["samplingParamsByThinkingLevel"],
  override: Model<Api>["samplingParamsByThinkingLevel"]
): Model<Api>["samplingParamsByThinkingLevel"] {
  if (!override) return base;
  const merged = {...base};
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const) {
    const params = override[level];
    if (params) merged[level] = {...base?.[level], ...params};
  }
  return merged;
}

export function applyModelOverride(model: Model<Api>, override: ModelsJsonModelOverride): Model<Api> {
  return {
    ...model,
    name: override.name ?? model.name,
    reasoning: override.reasoning ?? model.reasoning,
    thinkingLevelMap: override.thinkingLevelMap ? {...model.thinkingLevelMap, ...override.thinkingLevelMap} : model.thinkingLevelMap,
    input: (override.input as ("text" | "image")[] | undefined) ?? model.input,
    inputLimits: mergeInputLimits(model.inputLimits, override.inputLimits),
    cost: override.cost
      ? {
          input: override.cost.input ?? model.cost.input,
          output: override.cost.output ?? model.cost.output,
          cacheRead: override.cost.cacheRead ?? model.cost.cacheRead,
          cacheWrite: override.cost.cacheWrite ?? model.cost.cacheWrite,
          imageOutput: override.cost.imageOutput ?? model.cost.imageOutput,
          tiers: (override.cost.tiers as Model<Api>["cost"]["tiers"]) ?? model.cost.tiers,
        }
      : model.cost,
    promptCache: override.promptCache ? {...model.promptCache, ...override.promptCache} : model.promptCache,
    contextWindow: override.contextWindow ?? model.contextWindow,
    maxTokens: override.maxTokens ?? model.maxTokens,
    samplingParams: override.samplingParams ? {...model.samplingParams, ...override.samplingParams} : model.samplingParams,
    samplingParamsByThinkingLevel: mergeSamplingParamsByThinkingLevel(model.samplingParamsByThinkingLevel, override.samplingParamsByThinkingLevel),
    compat: mergeCompat(model.compat, override.compat),
  };
}

function modelFromJson(providerId: string, definition: ModelsJsonModel, providerConfig: ModelsJsonProvider, defaults: Model<Api> | undefined): Model<Api> {
  const api = definition.api ?? providerConfig.api ?? defaults?.api;
  if (!api) {
    throw new Error(`Provider ${providerId}, model ${definition.id}: no "api" specified. Set at provider or model level.`);
  }
  const baseUrl = definition.baseUrl ?? providerConfig.baseUrl ?? defaults?.baseUrl;
  if (!baseUrl) throw new Error(`Provider ${providerId}: "baseUrl" is required when defining custom models.`);
  if (definition.contextWindow !== undefined && definition.contextWindow <= 0) {
    throw new Error(`Provider ${providerId}, model ${definition.id}: invalid contextWindow`);
  }
  if (definition.maxTokens !== undefined && definition.maxTokens <= 0) {
    throw new Error(`Provider ${providerId}, model ${definition.id}: invalid maxTokens`);
  }
  return {
    id: definition.id,
    name: definition.name ?? definition.id,
    api: api as Api,
    provider: providerId,
    baseUrl,
    reasoning: definition.reasoning ?? false,
    thinkingLevelMap: definition.thinkingLevelMap,
    input: (definition.input ?? ["text"]) as ("text" | "image")[],
    inputLimits: definition.inputLimits,
    cost: definition.cost ?? {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    promptCache: definition.promptCache,
    contextWindow: definition.contextWindow ?? 128000,
    maxTokens: definition.maxTokens ?? 16384,
    samplingParams: definition.samplingParams,
    samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel,
    headers: undefined,
    compat: mergeCompat(providerConfig.compat, definition.compat),
  };
}

function findModelDefaults(models: readonly AnyModel[], modelId: string, api?: Api): Model<Api> | undefined {
  const chatModels = models.filter((model) => isModelType(model, "chat"));
  return (
    chatModels.find((model) => model.id === modelId) ??
    (api ? chatModels.find((model) => model.api === api) : undefined) ??
    chatModels.find((model) => model.api === "openai-completions") ??
    chatModels[0]
  );
}

export function applyModelsJson(providerId: string, baseModels: readonly AnyModel[], config: ModelsJsonProvider | undefined): AnyModel[] {
  if (!config) return [...baseModels];
  if (config.oauth && !config.baseUrl) {
    throw new Error(`Provider ${providerId}: "baseUrl" is required when "oauth" is set.`);
  }
  const hasOverrides = config.modelOverrides && Object.keys(config.modelOverrides).length > 0;
  if (!config.models?.length && !config.baseUrl && !config.headers && !config.compat && !hasOverrides && !config.apiKey && !config.oauth && config.authHeader === undefined) {
    throw new Error(`Provider ${providerId}: must specify "baseUrl", "headers", "compat", "modelOverrides", or "models".`);
  }

  const models: AnyModel[] = baseModels.map((model) => {
    const baseUrl = config.oauth === "radius" ? model.baseUrl : (config.baseUrl ?? model.baseUrl);
    return isModelType(model, "chat") ? {...model, baseUrl, compat: mergeCompat(model.compat, config.compat)} : {...model, baseUrl};
  });
  for (const definition of config.models ?? []) {
    const existingIndex = models.findIndex((model) => isModelType(model, "chat") && model.id === definition.id);
    const defaults = findModelDefaults(models, definition.id, definition.api ?? config.api);
    const model = modelFromJson(providerId, definition, config, defaults);
    if (existingIndex >= 0) models[existingIndex] = model;
    else models.push(model);
  }
  return models;
}

function withConfiguredAuth(auth: ModelAuth, headers: Readonly<Record<string, string>> | undefined, authHeader: boolean): ModelAuth {
  let mergedHeaders: ProviderHeaders | undefined = auth.headers || headers ? {...auth.headers, ...headers} : undefined;
  if (authHeader) {
    if (!auth.apiKey) throw new Error("authHeader requires a resolved API key");
    mergedHeaders = {...mergedHeaders, Authorization: `Bearer ${auth.apiKey}`};
  }
  return {...auth, headers: mergedHeaders};
}

async function configEnv(values: readonly string[], ctx: AuthContext, explicit?: Record<string, string>): Promise<Record<string, string> | undefined> {
  const env = {...explicit};
  for (const name of new Set(values.flatMap(getConfigValueEnvVarNames))) {
    if (env[name] !== undefined) continue;
    const value = await ctx.env(name);
    if (value !== undefined) env[name] = value;
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

/** The credential fields models.json and a Pi extension's provider both set. */
export interface ConfiguredAuth {
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly authHeader?: boolean;
}

function apiKeyAuth(providerId: string, base: ProviderAuth | undefined, config: ConfiguredAuth): ApiKeyAuth | undefined {
  const inherited = base?.apiKey;
  const rawKey = config.apiKey;
  // An OAuth-only provider gets no API-key login it never had.
  if (!inherited && rawKey === undefined && base?.oauth) return undefined;
  const authHeader = config.authHeader ?? false;
  return {
    name: inherited?.name ?? "API key",
    login:
      inherited?.login ??
      (async (interaction: AuthInteraction) => ({
        type: "api_key",
        key: await interaction.prompt({type: "secret", message: "Enter API key"}),
      })),
    check: async (input) => {
      if (input.credential) {
        if (inherited?.check) return inherited.check(input);
        if (input.credential.key) return {type: "api_key", source: "stored credential"};
        const resolved = await inherited?.resolve(input);
        return resolved ? {type: "api_key", source: resolved.source} : undefined;
      }
      if (rawKey !== undefined) {
        // A command runs only when a request needs the key.
        if (isCommandConfigValue(rawKey)) return {type: "api_key", source: "configured API key"};
        const names = getConfigValueEnvVarNames(rawKey);
        for (const name of names) if ((await input.ctx.env(name)) === undefined) return undefined;
        return {type: "api_key", source: names.length > 0 ? names.join(", ") : "configured API key"};
      }
      if (inherited?.check) return inherited.check(input);
      const resolved = await inherited?.resolve(input);
      return resolved ? {type: "api_key", source: resolved.source} : undefined;
    },
    resolve: async (input) => {
      let result: AuthResult | undefined;
      if (input.credential) {
        result = inherited
          ? await inherited.resolve(input)
          : input.credential.key
            ? {auth: {apiKey: input.credential.key}, env: input.credential.env, source: "stored credential"}
            : undefined;
      } else if (rawKey !== undefined) {
        const key = resolveConfigValueOrThrow(rawKey, `API key for provider "${providerId}"`, await configEnv([rawKey], input.ctx));
        result = inherited ? await inherited.resolve({...input, credential: {type: "api_key", key}}) : {auth: {apiKey: key}, source: "configured API key"};
      } else {
        result = await inherited?.resolve(input);
      }
      if (!result) return undefined;
      const env = await configEnv(Object.values(config.headers ?? {}), input.ctx, {...input.credential?.env, ...result.env});
      return {...result, auth: withConfiguredAuth(result.auth, resolveHeadersOrThrow(config.headers, `provider "${providerId}"`, env), authHeader)};
    },
  };
}

function oauthAuth(providerId: string, base: ProviderAuth | undefined, config: ConfiguredAuth): OAuthAuth | undefined {
  const oauth = base?.oauth;
  if (!oauth) return undefined;
  return {
    ...oauth,
    toAuth: async (credential) => {
      const env = typeof credential.env === "object" && credential.env !== null ? (credential.env as Record<string, string>) : undefined;
      return withConfiguredAuth(await oauth.toAuth(credential), resolveHeadersOrThrow(config.headers, `provider "${providerId}"`, env), config.authHeader ?? false);
    },
  };
}

/** `base`'s auth with a configured key, headers and bearer header over it; throws when it has no method left. */
export function configuredAuth(providerId: string, base: ProviderAuth | undefined, config: ConfiguredAuth): ProviderAuth {
  const apiKey = apiKeyAuth(providerId, base, config);
  const oauth = oauthAuth(providerId, base, config);
  if (!apiKey && !oauth) throw new Error(`Provider ${providerId}: no authentication method configured.`);
  return {...(apiKey ? {apiKey} : {}), ...(oauth ? {oauth} : {})};
}
