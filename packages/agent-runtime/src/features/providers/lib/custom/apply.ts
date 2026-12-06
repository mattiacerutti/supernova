import type {AnyModel, Api, Model, Models, Provider, ProviderHeaders, SimpleStreamOptions} from "@earendil-works/pi-ai";
import {isModelType, lazyStream} from "@earendil-works/pi-ai";
import {getApiProvider} from "@earendil-works/pi-ai/compat";
import type {ModelsFile, ModelsJsonProvider} from "@supernova/agent-runtime/features/providers/lib/custom/file";
import {applyModelOverride, applyModelsJson, configuredAuth} from "@supernova/agent-runtime/features/providers/lib/custom/merge";
import {getConfigValueEnvVarNames, isCommandConfigValue, isConfigValueConfigured, resolveHeadersOrThrow} from "@supernova/agent-runtime/features/providers/lib/custom/values";

/** Where a connected provider's credential comes from, as the providers screen names it. */
export type AuthSource = "stored" | "environment" | "config";

/** A provider with models.json applied; throws a message naming the provider when its entry cannot apply. */
export function applyModelsFile(providerId: string, base: Provider | undefined, config: ModelsJsonProvider): Provider {
  const allModels = (): AnyModel[] =>
    applyModelsJson(providerId, base ? (base.getAllModels?.() ?? base.getModels()) : [], config).map((model) => {
      const override = config.modelOverrides?.[model.id];
      return override && isModelType(model, "chat") ? applyModelOverride(model, override) : model;
    });
  // Built once here, so an entry that cannot apply fails now, with its message, and not at the first listing.
  allModels();
  const auth = configuredAuth(providerId, base?.auth, config);

  // A model whose api the base provider streams goes through it; any other api through pi-ai's implementation of it.
  const streamsWith = (model: Model<Api>) => (base?.getModels().some((entry) => entry.api === model.api) ? base : getApiProvider(model.api));
  const stream = (model: Model<Api>, run: (streams: Pick<Provider, "stream" | "streamSimple">) => ReturnType<Provider["stream"]>) =>
    lazyStream(model, async () => {
      const streams = streamsWith(model);
      if (!streams) throw new Error(`No API provider registered for api: ${model.api}`);
      return run(streams);
    });

  return {
    ...base,
    id: providerId,
    name: config.name ?? base?.name ?? providerId,
    baseUrl: config.baseUrl ?? base?.baseUrl,
    auth,
    getModels: () => allModels().filter((model) => isModelType(model, "chat")),
    getAllModels: allModels,
    stream: (model, context, options) => stream(model, (streams) => streams.stream(model, context, options)),
    streamSimple: (model, context, options) => stream(model, (streams) => streams.streamSimple(model, context, options as SimpleStreamOptions)),
  };
}

/** Where a provider's credential comes from when models.json sets its key; undefined when it does not, or it is missing. */
export function configuredAuthSource(config: ModelsJsonProvider | undefined): {readonly source: AuthSource; readonly label?: string} | undefined {
  const value = config?.apiKey;
  if (value === undefined) return undefined;
  const names = getConfigValueEnvVarNames(value);
  if (names.length === 0 || isCommandConfigValue(value)) return {source: "config"};
  return isConfigValueConfigured(value) ? {source: "environment", label: names.join(", ")} : undefined;
}

/**
 * Adds a model's own models.json headers to each request's auth. pi-ai resolves auth for every request through
 * `getAuth`, so this covers streams, completions and deferred fetches.
 */
export function withModelHeaders(models: Models, file: () => ModelsFile): void {
  const getAuth = models.getAuth.bind(models) as (input: string | AnyModel, overrides?: Parameters<Models["getAuth"]>[1]) => ReturnType<Models["getAuth"]>;
  models.getAuth = (async (input: string | AnyModel, overrides?: Parameters<Models["getAuth"]>[1]) => {
    const result = await getAuth(input, overrides);
    if (!result || typeof input === "string" || !isModelType(input, "chat")) return result;
    const config = file().getProvider(input.provider);
    const raw = {...config?.modelOverrides?.[input.id]?.headers, ...config?.models?.find((model) => model.id === input.id)?.headers};
    if (Object.keys(raw).length === 0) return result;
    const headers = resolveHeadersOrThrow(raw, `model "${input.provider}/${input.id}"`, {...result.env, ...overrides?.env});
    return {...result, auth: {...result.auth, headers: mergeHeaders(result.auth.headers, headers)}};
  }) as Models["getAuth"];
}

/** Case-insensitive, the later source winning, as HTTP treats header names. */
function mergeHeaders(base: ProviderHeaders | undefined, override: ProviderHeaders | undefined): ProviderHeaders | undefined {
  if (!base && !override) return undefined;
  const merged: Record<string, string | null> = {...base};
  for (const [name, value] of Object.entries(override ?? {})) {
    for (const existing of Object.keys(merged)) if (existing.toLowerCase() === name.toLowerCase()) delete merged[existing];
    merged[name] = value;
  }
  return merged;
}
