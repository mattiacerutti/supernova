import type {AnyModel, Api, Model, OAuthAuth, OAuthCredentials, Provider, SimpleStreamOptions} from "@earendil-works/pi-ai";
import {isModelType, lazyStream} from "@earendil-works/pi-ai";
import {getApiProvider} from "@earendil-works/pi-ai/compat";
import type {ProviderConfig, ProviderModelConfig} from "@earendil-works/pi-coding-agent";
import type {ProviderLayer} from "@supernova/agent-runtime/features/providers/contract";
import {configuredAuth} from "@supernova/agent-runtime/features/providers/contract";

/** Chat models only: Supernova runs no image or classifier model. */
function chatModel(providerId: string, config: ProviderConfig, base: Provider | undefined, definition: ProviderModelConfig): Model<Api> {
  if (definition.type !== undefined && definition.type !== "chat") throw new Error(`Provider ${providerId}, model ${definition.id}: only chat models are supported.`);
  const api = definition.api ?? config.api ?? base?.getModels()[0]?.api;
  if (!api) throw new Error(`Provider ${providerId}, model ${definition.id}: no "api" specified. Set it at model or provider level.`);
  const baseUrl = definition.baseUrl ?? config.baseUrl ?? base?.baseUrl;
  if (!baseUrl) throw new Error(`Provider ${providerId}: "baseUrl" is required when defining models.`);
  return {...definition, type: undefined, api, provider: providerId, baseUrl, headers: undefined} as Model<Api>;
}

/** Pi's extension login callbacks over pi-ai's login interaction. */
function oauth(config: NonNullable<ProviderConfig["oauth"]>): OAuthAuth {
  return {
    name: config.name,
    isSubscription: config.isSubscription,
    login: async (interaction) => {
      const credential = await config.login({
        onAuth: (info) => interaction.notify({type: "auth_url", ...info}),
        onDeviceCode: (info) => interaction.notify({type: "device_code", ...info}),
        onPrompt: (prompt) => interaction.prompt({type: "text", ...prompt}),
        onProgress: (message) => interaction.notify({type: "progress", message}),
        onManualCodeInput: () => interaction.prompt({type: "manual_code", message: "Paste the authorization code"}),
        onSelect: (prompt) => interaction.prompt({type: "select", ...prompt}),
        signal: interaction.signal,
      });
      return {...credential, type: "oauth"};
    },
    refresh: async (credential, signal) => ({...(await config.refreshToken(credential, signal)), type: "oauth"}),
    toAuth: async (credential) => ({apiKey: config.getApiKey(credential)}),
  };
}

/**
 * A provider as a Pi extension registers it with `pi.registerProvider`, over pi-ai's provider of the same id if any:
 * its models replace that provider's, its OAuth replaces that login, and its `streamSimple` streams its own api.
 */
export function extensionProvider(providerId: string, config: ProviderConfig): ProviderLayer {
  if (config.streamSimple && !config.api) throw new Error(`Provider ${providerId}: "api" is required when registering streamSimple.`);
  return (base) => {
    const toModels = (definitions: readonly ProviderModelConfig[]) => definitions.map((definition) => chatModel(providerId, config, base, definition));
    let models: AnyModel[] = config.models
      ? toModels(config.models)
      : (base?.getAllModels?.() ?? base?.getModels() ?? []).map((model) => (config.baseUrl ? {...model, baseUrl: config.baseUrl} : model));
    let credential: OAuthCredentials | undefined;
    const modify = config.oauth?.modifyModels;
    const allModels = (): AnyModel[] => {
      if (!credential || !modify) return models;
      return [
        ...modify(
          models.filter((model) => isModelType(model, "chat")),
          credential
        ),
        ...models.filter((model) => !isModelType(model, "chat")),
      ];
    };

    const auth = configuredAuth(providerId, config.oauth ? {...base?.auth, oauth: oauth(config.oauth)} : base?.auth, config);
    const streamsWith = (model: Model<Api>) => (base?.getModels().some((entry) => entry.api === model.api) ? base : getApiProvider(model.api));
    const stream = (model: Model<Api>, run: (streams: Pick<Provider, "stream" | "streamSimple">) => ReturnType<Provider["stream"]>) =>
      lazyStream(model, async () => {
        const streams = streamsWith(model);
        if (!streams) throw new Error(`No API provider registered for api: ${model.api}`);
        return run(streams);
      });
    const refreshes = config.refreshModels !== undefined || modify !== undefined;

    return {
      ...base,
      id: providerId,
      name: config.name ?? base?.name ?? config.oauth?.name ?? providerId,
      baseUrl: config.baseUrl ?? base?.baseUrl,
      auth,
      getModels: () => allModels().filter((model) => isModelType(model, "chat")),
      getAllModels: allModels,
      // The extension's own refresh reads the login's credential.
      refreshModelsAuth: refreshes ? undefined : base?.refreshModelsAuth,
      refreshModels:
        base?.refreshModels || refreshes
          ? async (context) => {
              await base?.refreshModels?.(context);
              const refreshed = config.refreshModels ? toModels(await config.refreshModels(context)) : undefined;
              if (context.signal.aborted) return;
              const oauthCredential = context.credential?.type === "oauth" ? context.credential : undefined;
              await context.publish({
                update: () => {
                  if (refreshed) models = refreshed;
                  credential = oauthCredential;
                },
              });
            }
          : undefined,
      stream: (model, context, options) =>
        config.streamSimple && model.api === config.api
          ? config.streamSimple(model, context, options as SimpleStreamOptions)
          : stream(model, (streams) => streams.stream(model, context, options)),
      streamSimple: (model, context, options) =>
        config.streamSimple && model.api === config.api ? config.streamSimple(model, context, options) : stream(model, (streams) => streams.streamSimple(model, context, options)),
    };
  };
}
