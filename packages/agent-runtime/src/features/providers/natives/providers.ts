import type {Api, AuthOperationOptions, CredentialStore, Model, ModelsRefreshOptions, ModelsRefreshResult, ModelsStore, MutableModels, Provider} from "@earendil-works/pi-ai";
import {createModels} from "@earendil-works/pi-ai";
import {builtinProviders, getBuiltinModelDataGeneratedAt, radiusProvider} from "@earendil-works/pi-ai/providers/all";
import type {Provider as ProviderDetails, ProviderAuthType} from "@supernova/contracts/services/providers/schemas";
import {toAgentModelDetails} from "@supernova/agent-runtime/features/providers/lib/catalog/details";
import {DEFAULT_CATALOG_BASE_URL, withRemoteCatalog} from "@supernova/agent-runtime/features/providers/lib/catalog/discovery";
import {ModelsFile} from "@supernova/agent-runtime/features/providers/lib/custom/file";
import type {AuthSource} from "@supernova/agent-runtime/features/providers/lib/custom/apply";
import {applyModelsFile, configuredAuthSource, withModelHeaders} from "@supernova/agent-runtime/features/providers/lib/custom/apply";
import {StoredModels} from "@supernova/agent-runtime/features/providers/natives/stored-models";

export interface AuthStatus {
  readonly configured: boolean;
  readonly source?: AuthSource;
  /** The environment variables the credential comes from. */
  readonly label?: string;
}

/** Builds a provider over the one it replaces, if any; throws when it cannot. */
export type ProviderLayer = (base: Provider | undefined) => Provider;

export interface ProvidersOptions {
  /** Instead of the server store's tables, which `ProvidersData` attaches to `stored`. */
  readonly credentials?: CredentialStore;
  readonly modelsStore?: ModelsStore;
  readonly modelsPath?: string;
  /** Instead of pi-ai's built-in providers and their pi.dev catalogs. */
  readonly providers?: readonly Provider[];
  readonly catalogBaseUrl?: string;
}

function defaultProviders(catalogBaseUrl: string): Provider[] {
  const generatedAt = getBuiltinModelDataGeneratedAt();
  // Radius serves its own catalog.
  return builtinProviders().map((provider) => (provider.id === "radius" ? provider : withRemoteCatalog(provider, catalogBaseUrl, generatedAt)));
}

/**
 * pi-ai's models (`models`, used as they are) with their providers built in layers: pi-ai's built-ins, then those Pi
 * extensions register, then models.json, so the user's file always has the last word.
 */
export class Providers {
  public readonly models: MutableModels;
  /** The server store's credentials and catalogs, once `ProvidersData` attaches them. */
  public readonly stored = new StoredModels();
  private readonly modelsPath: string | undefined;
  private readonly credentials: CredentialStore;
  private readonly builtins: ReadonlyMap<string, Provider>;
  private readonly extensions = new Map<string, ProviderLayer>();
  private readonly layerErrors = new Map<string, string>();
  private file = ModelsFile.empty();
  private fileError: string | undefined;
  private availabilityError: string | undefined;
  private snapshot: {readonly available: readonly Model<Api>[]; readonly auth: ReadonlyMap<string, AuthStatus>} = {available: [], auth: new Map()};
  private refreshSeq = 0;

  public constructor(options: ProvidersOptions = {}) {
    this.modelsPath = options.modelsPath;
    this.credentials = options.credentials ?? this.stored.credentials;
    const providers = options.providers ?? defaultProviders(options.catalogBaseUrl ?? DEFAULT_CATALOG_BASE_URL);
    this.builtins = new Map(providers.map((provider) => [provider.id, provider]));
    this.models = createModels({credentials: this.credentials, modelsStore: options.modelsStore ?? this.stored.modelsStore});
    withModelHeaders(this.models, () => this.file);
    this.rebuild();
  }

  /**
   * Reads models.json again, so an edit applies at the next refresh. A file that breaks keeps the last valid one in
   * use; one invalid from the start applies nothing. Either way its error shows.
   */
  public async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
    if (this.modelsPath) {
      const next = await ModelsFile.load(this.modelsPath);
      this.fileError = next.getError();
      if (this.fileError === undefined) this.file = next;
    }
    this.rebuild();
    const result = await this.models.refresh(options);
    await this.refreshSnapshot(options.signal);
    return result;
  }

  /** A Pi extension's provider: a second registration replaces the first. Throws when it cannot be built. */
  public registerProvider(providerId: string, layer: ProviderLayer): void {
    layer(this.builtins.get(providerId));
    this.extensions.set(providerId, layer);
    this.rebuild();
  }

  public error(): string | undefined {
    const errors = [this.fileError, ...[...this.layerErrors].map(([providerId, error]) => `Provider "${providerId}": ${error}`), this.availabilityError];
    const shown = errors.filter((error) => error !== undefined);
    return shown.length > 0 ? shown.join("\n\n") : undefined;
  }

  public async list(): Promise<readonly ProviderDetails[]> {
    await this.refresh({allowNetwork: false});

    return this.models
      .getProviders()
      .map<ProviderDetails>((provider) => {
        const status = this.authStatus(provider.id);
        const authTypes: ProviderAuthType[] = [];
        if (provider.auth.apiKey?.login) authTypes.push("api_key");
        else if (provider.auth.apiKey) authTypes.push("external");
        if (provider.auth.oauth) authTypes.push("oauth");

        return {
          id: provider.id,
          name: provider.name,
          ...(status.source === undefined ? {} : {source: status.source}),
          ...(status.label === undefined ? {} : {sourceLabel: status.label}),
          authTypes,
          connected: status.configured,
          disconnectable: status.source === "stored",
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  public async listModels() {
    await this.refresh({allowNetwork: true, signal: AbortSignal.timeout(15_000)});
    const error = this.error();
    if (error) throw new Error(error);
    return this.available().map((model) => toAgentModelDetails(model, this.models.getProvider(model.provider)?.name ?? model.provider));
  }

  /** The models with a configured credential, as of the last refresh. */
  public available(): readonly Model<Api>[] {
    return this.snapshot.available;
  }

  /** As of the last refresh. */
  public authStatus(providerId: string): AuthStatus {
    return this.snapshot.auth.get(providerId) ?? {configured: false};
  }

  private rebuild(): void {
    this.models.clearProviders();
    this.layerErrors.clear();
    const ids = new Set([...this.builtins.keys(), ...this.extensions.keys(), ...this.file.getProviderIds()]);
    for (const providerId of ids) {
      let provider = this.builtin(providerId);
      const extension = this.extensions.get(providerId);
      if (extension) provider = this.layer(providerId, provider, extension);
      const config = this.file.getProvider(providerId);
      if (config) provider = this.layer(providerId, provider, (base) => applyModelsFile(providerId, base, config));
      if (provider) this.models.setProvider(provider);
    }
  }

  /** A self-hosted Radius gateway is a Radius provider at the file's address. */
  private builtin(providerId: string): Provider | undefined {
    const config = this.file.getProvider(providerId);
    if (config?.oauth === "radius" && config.baseUrl) {
      return radiusProvider({id: providerId, name: config.name ?? providerId, gateway: config.baseUrl.replace(/\/v1\/?$/u, "")});
    }
    return this.builtins.get(providerId);
  }

  /** A layer that fails leaves the provider as it was below it, and its error shows. */
  private layer(providerId: string, base: Provider | undefined, layer: ProviderLayer): Provider | undefined {
    try {
      return layer(base);
    } catch (error) {
      this.layerErrors.set(providerId, error instanceof Error ? error.message : String(error));
      return base;
    }
  }

  private async refreshSnapshot(signal?: AbortSignal): Promise<void> {
    const seq = ++this.refreshSeq;
    const options: AuthOperationOptions = {signal};
    try {
      const providers = this.models.getProviders();
      const [available, stored, checks] = await Promise.all([
        this.models.getAvailable(undefined, options),
        this.credentials.list(options),
        Promise.all(providers.map(async (provider) => [provider.id, await this.models.checkAuth(provider.id, options)] as const)),
      ]);
      if (seq !== this.refreshSeq) return;
      const storedIds = new Set(stored.map((entry) => entry.providerId));
      const auth = new Map<string, AuthStatus>();
      for (const [providerId, check] of checks) {
        const configured = configuredAuthSource(this.file.getProvider(providerId));
        if (storedIds.has(providerId)) auth.set(providerId, {configured: true, source: "stored"});
        else if (configured) auth.set(providerId, {configured: true, ...configured});
        else if (check) auth.set(providerId, {configured: true, source: "environment", ...(check.source ? {label: check.source} : {})});
      }
      this.snapshot = {available, auth};
      this.availabilityError = undefined;
    } catch (error) {
      if (seq === this.refreshSeq && !signal?.aborted) this.availabilityError = `Availability refresh: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
