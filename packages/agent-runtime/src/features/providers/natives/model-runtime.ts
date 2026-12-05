// Trimmed port of Pi's packages/coding-agent/src/core/model-runtime.ts at v1.5.1 (dd30101cf), MIT; tracked (see
// docs/internal/development.md). Unlike upstream: no virtual models, runtime API keys or OpenRouter per-key catalog.
import type {
  AnyModel,
  Api,
  AssistantImages,
  AssistantMessage,
  AssistantMessageEventStream,
  AuthCheck,
  AuthInteraction,
  AuthOperationOptions,
  AuthResult,
  AuthType,
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierResult,
  Context,
  Credential,
  CredentialInfo,
  CredentialStore,
  DeferredHandle,
  ImageApi,
  ImageModel,
  ImagesContext,
  LoginOptions,
  Model,
  Models,
  ModelsApiStreamOptions,
  ModelsClassifierOptions,
  ModelsDeferredCancelOptions,
  ModelsDeferredFetchOptions,
  ModelsImagesOptions,
  ModelsRefreshOptions,
  ModelsRefreshResult,
  ModelsRequestTransforms,
  ModelsSimpleStreamOptions,
  ModelsStore,
  ModelType,
  ModelTypeMap,
  MutableModels,
  Provider,
  ProviderHeaders,
} from "@earendil-works/pi-ai";
import {createModels} from "@earendil-works/pi-ai";
import {builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider} from "@earendil-works/pi-ai/providers/all";
import {ModelConfig} from "@supernova/agent-runtime/features/providers/lib/models/model-config";
import type {AuthStatus, ProviderConfigInput} from "@supernova/agent-runtime/features/providers/lib/models/provider-composer";
import {
  composeModelProvider,
  configuredRequestAuthStatus,
  resolveConfiguredModelHeaders,
  validateExtensionProvider,
} from "@supernova/agent-runtime/features/providers/lib/models/provider-composer";
import {DEFAULT_CATALOG_BASE_URL, withRemoteCatalog} from "@supernova/agent-runtime/features/providers/lib/models/remote-catalog";

export type {AuthStatus};

export const MODELS_FILE = "models.json";

export type PiModel = ReturnType<ModelRuntime["getModels"]>[number];

export interface ModelRuntimeOptions {
  readonly credentials: CredentialStore;
  readonly modelsStore: ModelsStore;
  readonly modelsPath?: string;
  readonly providers?: readonly Provider[];
  readonly catalogBaseUrl?: string;
  /** Refreshes may reach the network; `PI_OFFLINE` turns them off as in Pi. */
  readonly allowNetwork?: boolean;
}

function mergeHeaders(base: ProviderHeaders | undefined, override: ProviderHeaders | undefined): ProviderHeaders | undefined {
  if (!base && !override) return undefined;
  const merged = {...base};
  for (const [name, value] of Object.entries(override ?? {})) {
    const lowerName = name.toLowerCase();
    for (const existingName of Object.keys(merged)) if (existingName.toLowerCase() === lowerName) delete merged[existingName];
    merged[name] = value;
  }
  return merged;
}

function defaultProviders(catalogBaseUrl: string): Provider[] {
  const generatedAt = getBuiltinModelDataGeneratedAt();
  return builtinProviders().map((provider) => (provider.id === "radius" ? provider : withRemoteCatalog(provider, catalogBaseUrl, generatedAt)));
}

interface Snapshot {
  readonly available: readonly Model<Api>[];
  readonly configured: ReadonlySet<string>;
  readonly stored: ReadonlySet<string>;
  readonly auth: ReadonlyMap<string, AuthCheck | undefined>;
}

export class ModelRuntime implements Models {
  private readonly models: MutableModels;
  private readonly credentials: CredentialStore;
  private readonly modelsPath: string | undefined;
  private readonly allowNetwork: boolean;
  private readonly defaultBuiltins: ReadonlyMap<string, Provider>;
  private readonly builtins = new Map<string, Provider>();
  private readonly compositionErrors = new Map<string, string>();
  private readonly extensionProviders = new Map<string, ProviderConfigInput>();
  private config = ModelConfig.empty();
  private snapshot: Snapshot = {available: [], configured: new Set(), stored: new Set(), auth: new Map()};
  private availabilityError: string | undefined;
  private refreshSeq = 0;

  public constructor(options: ModelRuntimeOptions) {
    this.credentials = options.credentials;
    this.modelsPath = options.modelsPath;
    this.allowNetwork = (options.allowNetwork ?? true) && process.env.PI_OFFLINE === undefined;
    const providers = options.providers ?? defaultProviders(options.catalogBaseUrl ?? DEFAULT_CATALOG_BASE_URL);
    this.defaultBuiltins = new Map(providers.map((provider) => [provider.id, provider]));
    this.models = createModels({credentials: options.credentials, modelsStore: options.modelsStore});
    this.rebuildProviders();
  }

  private configureRadiusProviders(): void {
    this.builtins.clear();
    for (const [providerId, provider] of this.defaultBuiltins) this.builtins.set(providerId, provider);
    for (const providerId of this.config.getProviderIds()) {
      const config = this.config.getProvider(providerId);
      if (config?.oauth !== "radius" || !config.baseUrl) continue;
      this.builtins.set(providerId, radiusProvider({id: providerId, name: config.name ?? providerId, gateway: config.baseUrl.replace(/\/v1\/?$/u, "")}));
    }
  }

  private composeProvider(providerId: string): Provider | undefined {
    const base = this.builtins.get(providerId);
    const extension = this.extensionProviders.get(providerId);
    // No overlay: the builtin untouched, so its auth, login and stream behavior is exact.
    if (!this.config.getProvider(providerId) && !extension) return base;
    try {
      return composeModelProvider(providerId, base, this.config, extension);
    } catch (error) {
      this.compositionErrors.set(providerId, error instanceof Error ? error.message : String(error));
      return base;
    }
  }

  private rebuildProviders(): void {
    this.models.clearProviders();
    this.compositionErrors.clear();
    for (const providerId of new Set([...this.builtins.keys(), ...this.config.getProviderIds(), ...this.extensionProviders.keys()])) {
      const provider = this.composeProvider(providerId);
      if (provider) this.models.setProvider(provider);
    }
  }

  private async refreshAvailability(signal?: AbortSignal): Promise<void> {
    const seq = ++this.refreshSeq;
    try {
      const providers = this.models.getProviders();
      const [available, checks, stored] = await Promise.all([
        this.models.getAvailable(undefined, {signal}),
        Promise.all(providers.map(async (provider): Promise<[string, AuthCheck | undefined]> => [provider.id, await this.models.checkAuth(provider.id, {signal})])),
        this.credentials.list({signal}),
      ]);
      if (seq !== this.refreshSeq) return;
      this.snapshot = {
        available,
        configured: new Set(checks.filter(([, check]) => check !== undefined).map(([providerId]) => providerId)),
        stored: new Set(stored.map((entry) => entry.providerId)),
        auth: new Map(checks),
      };
      this.availabilityError = undefined;
    } catch (error) {
      if (seq === this.refreshSeq && !signal?.aborted) this.availabilityError = error instanceof Error ? error.message : String(error);
    }
  }

  /** Reads models.json again: an edit applies at the next refresh. */
  public async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
    this.config = this.modelsPath ? await ModelConfig.load(this.modelsPath) : ModelConfig.empty();
    this.configureRadiusProviders();
    this.rebuildProviders();
    const result = await this.models.refresh({...options, allowNetwork: (options.allowNetwork ?? true) && this.allowNetwork});
    await this.refreshAvailability(options.signal);
    return result;
  }

  /** Pi extensions: as upstream, a re-registration merges over the previous one; an invalid one keeps it. */
  public registerExtensionProvider(providerId: string, config: ProviderConfigInput): void {
    validateExtensionProvider(providerId, this.builtins.get(providerId), this.config.getProvider(providerId), config);
    const effective: ProviderConfigInput = {...this.extensionProviders.get(providerId)};
    for (const [key, value] of Object.entries(config)) if (value !== undefined) (effective as Record<string, unknown>)[key] = value;
    this.extensionProviders.set(providerId, effective);
    this.rebuildProviders();
  }

  public getError(): string | undefined {
    const errors: string[] = [];
    const configError = this.config.getError();
    if (configError) errors.push(configError);
    for (const [providerId, error] of this.compositionErrors) errors.push(`Provider "${providerId}": ${error}`);
    if (this.availabilityError) errors.push(`Availability refresh: ${this.availabilityError}`);
    return errors.length > 0 ? errors.join("\n\n") : undefined;
  }

  public getAvailableSnapshot(): readonly Model<Api>[] {
    return this.snapshot.available;
  }

  public listCredentials(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    return this.credentials.list(options);
  }

  public getProviderAuthStatus(providerId: string): AuthStatus {
    if (this.snapshot.stored.has(providerId)) return {configured: true, source: "stored"};
    const configured = configuredRequestAuthStatus(this.config.getProvider(providerId), this.extensionProviders.get(providerId));
    if (configured) return configured;
    const check = this.snapshot.auth.get(providerId);
    return check ? {configured: true, source: "environment", label: check.source} : {configured: false};
  }

  public async login(providerId: string, type: AuthType, interaction: AuthInteraction, options?: LoginOptions): Promise<Credential> {
    const credential = await this.models.login(providerId, type, interaction, options);
    await this.refreshAvailability(interaction.signal);
    return credential;
  }

  public async logout(providerId: string, options?: AuthOperationOptions): Promise<void> {
    await this.models.logout(providerId, options);
    await this.refreshAvailability(options?.signal);
  }

  public getProviders(): readonly Provider[] {
    return this.models.getProviders();
  }

  public getProvider(providerId: string): Provider | undefined {
    return this.models.getProvider(providerId);
  }

  public getModels(providerId?: string): readonly Model<Api>[] {
    return this.models.getModels(providerId);
  }

  public getModel(providerId: string, modelId: string): Model<Api> | undefined {
    return this.models.getModel(providerId, modelId);
  }

  public getModelsOfType<TType extends ModelType>(type: TType, providerId?: string): readonly ModelTypeMap[TType][] {
    return this.models.getModelsOfType(type, providerId);
  }

  public getModelOfType<TType extends ModelType>(type: TType, providerId: string, modelId: string): ModelTypeMap[TType] | undefined {
    return this.models.getModelOfType(type, providerId, modelId);
  }

  public getAllModels(providerId?: string): readonly AnyModel[] {
    return this.models.getAllModels(providerId);
  }

  public getAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly Model<Api>[]> {
    return this.models.getAvailable(providerId, options);
  }

  public getAvailableOfType<TType extends ModelType>(type: TType, providerId?: string, options?: AuthOperationOptions): Promise<readonly ModelTypeMap[TType][]> {
    return this.models.getAvailableOfType(type, providerId, options);
  }

  public getAllAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly AnyModel[]> {
    return this.models.getAllAvailable(providerId, options);
  }

  public checkAuth(providerId: string, options?: AuthOperationOptions): Promise<AuthCheck | undefined> {
    return this.models.checkAuth(providerId, options);
  }

  public getAuth(providerId: string, overrides?: Parameters<Models["getAuth"]>[1]): Promise<AuthResult | undefined>;
  public getAuth(model: AnyModel, overrides?: Parameters<Models["getAuth"]>[1]): Promise<AuthResult | undefined>;
  public async getAuth(providerOrModel: string | AnyModel, overrides: Parameters<Models["getAuth"]>[1] = {}): Promise<AuthResult | undefined> {
    if (typeof providerOrModel === "string") return this.models.getAuth(providerOrModel, overrides);
    const resolution = await this.models.getAuth(providerOrModel, overrides);
    if (!resolution) return undefined;
    const configured = resolveConfiguredModelHeaders(providerOrModel, this.config.getProvider(providerOrModel.provider), this.extensionProviders.get(providerOrModel.provider), {
      ...(resolution.env ?? {}),
      ...(overrides?.env ?? {}),
    });
    return {...resolution, auth: {...resolution.auth, headers: mergeHeaders(resolution.auth.headers, configured)}};
  }

  // Resolved inside the request, as upstream: a header that cannot resolve fails it as an error event.
  private withModelHeaders<T extends ModelsRequestTransforms & {headers?: ProviderHeaders}>(model: AnyModel, options: T | undefined): T | undefined {
    const config = this.config.getProvider(model.provider);
    if (!config?.models?.some((entry) => entry.headers) && !config?.modelOverrides?.[model.id]?.headers) return options;
    const transform = options?.transformHeaders;
    return {
      ...options,
      transformHeaders: async (headers: ProviderHeaders) => {
        // As upstream: configured headers over the provider's, under the request's own.
        const merged = mergeHeaders(mergeHeaders(headers, resolveConfiguredModelHeaders(model, config, this.extensionProviders.get(model.provider))), options?.headers) ?? {};
        return transform ? transform(merged) : merged;
      },
    } as T;
  }

  public stream<TApi extends Api>(model: Model<TApi>, context: Context, options?: ModelsApiStreamOptions<TApi>): AssistantMessageEventStream {
    return this.models.stream(model, context, this.withModelHeaders(model, options));
  }

  public complete<TApi extends Api>(model: Model<TApi>, context: Context, options?: ModelsApiStreamOptions<TApi>): Promise<AssistantMessage> {
    return this.models.complete(model, context, this.withModelHeaders(model, options));
  }

  public streamSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): AssistantMessageEventStream {
    return this.models.streamSimple(model, context, this.withModelHeaders(model, options));
  }

  public completeSimple(model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): Promise<AssistantMessage> {
    return this.models.completeSimple(model, context, this.withModelHeaders(model, options));
  }

  public streamDeferred(model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredFetchOptions): AssistantMessageEventStream {
    return this.models.streamDeferred(model, handle, this.withModelHeaders(model, options));
  }

  public fetchDeferred(model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredFetchOptions): Promise<AssistantMessage> {
    return this.models.fetchDeferred(model, handle, this.withModelHeaders(model, options));
  }

  public cancelDeferred(model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredCancelOptions): Promise<void> {
    return this.models.cancelDeferred(model, handle, this.withModelHeaders(model, options));
  }

  public generateImages(model: ImageModel<ImageApi>, context: ImagesContext, options?: ModelsImagesOptions): Promise<AssistantImages> {
    return this.models.generateImages(model, context, options);
  }

  public classify(model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options?: ModelsClassifierOptions): Promise<ClassifierResult> {
    return this.models.classify(model, context, options);
  }
}
