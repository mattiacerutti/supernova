import type {Facet, FacetHost} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {LoginState, Provider, ProviderAuthSource, ProviderAuthType} from "@supernova/contracts/services/providers/schemas";
import {ProvidersService} from "@supernova/contracts/services/providers/services";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/contract";
import {ModelsNative, ProvidersData} from "@supernova/agent-runtime/features/providers/contract";
import {InstallationData} from "@supernova/agent-runtime/hosts/contract";
import {Logins} from "@supernova/agent-runtime/features/providers/natives/logins";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";
import {derivedState} from "@supernova/agent-runtime/lib/chord/state";
import {CredentialRows, ModelCatalogRows, tableCredentials, tableModelsStore} from "@supernova/agent-runtime/features/providers/lib/storage";

function normalizeAuthSource(source: string | undefined): ProviderAuthSource | undefined {
  switch (source) {
    case "stored":
    case "runtime":
    case "environment":
      return source;
    case "models_json_key":
    case "models_json_command":
      return "config";
    case "fallback":
      return "external";
    default:
      return source ? "unknown" : undefined;
  }
}

async function listProviders(modelRuntime: ModelRuntime): Promise<readonly Provider[]> {
  await modelRuntime.refresh({allowNetwork: false});
  const storedProviderIds = new Set((await modelRuntime.listCredentials()).map((credential) => credential.providerId));

  return modelRuntime
    .getProviders()
    .map<Provider>((provider) => {
      const status = modelRuntime.getProviderAuthStatus(provider.id);
      const authTypes: ProviderAuthType[] = [];
      if (provider.auth.apiKey?.login) authTypes.push("api_key");
      else if (provider.auth.apiKey) authTypes.push("external");
      if (provider.auth.oauth) authTypes.push("oauth");

      const source = normalizeAuthSource(status.source);
      return {
        id: provider.id,
        name: provider.name,
        ...(source === undefined ? {} : {source}),
        ...(status.label === undefined ? {} : {sourceLabel: status.label}),
        authTypes,
        connected: status.configured,
        disconnectable: storedProviderIds.has(provider.id),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export const providersFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveProvidersData(host);
  serveProvidersService(host);
});

function serveProvidersData(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ProvidersData, (_params, self) => {
    const credentials = self.table(CredentialRows);
    const catalogs = self.table(ModelCatalogRows);

    const models = nativeOf(self, ModelsNative);

    // The process's models forward to these tables while this object is live.
    self.open(
      async (context) => models().stored.attach({credentials: tableCredentials(self, credentials, context), modelsStore: tableModelsStore(self, catalogs, context)}),
      (detach) => detach()
    );
    return {};
  });
}

function serveProvidersService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ProvidersService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner manages providers.");

    self.get(ProvidersData, {});
    const models = nativeOf(self, ModelsNative);
    const installation = self.get(InstallationData, {});
    const providers = self.writable<readonly Provider[]>([]);
    const login = self.writable<LoginState | null>(null);
    const refresh = async () => providers.set(await listProviders(models().runtime));

    // No linger: once the providers screen is gone, nothing can answer the login, so its end cancels it.
    const logins = self.open(
      async () => {
        await refresh();
        return new Logins({modelRuntime: models().runtime, deviceId: () => installation.id.value, login, credentialsChanged: refresh});
      },
      (opened) => opened.close()
    );

    return {
      variant: "owner",
      members: {
        providers: derivedState(self, [providers], ([value]) => value),
        login: derivedState(self, [login], ([value]) => value),
        start: method(async ({providerId, authType}) => ({attemptId: logins.value.start(providerId, authType)})),
        answer: method(({attemptId, promptId, value}) => logins.value.answer(attemptId, promptId, value)),
        cancel: method(({attemptId}) => logins.value.cancel(attemptId)),
        dismiss: method(({attemptId}) => logins.value.dismiss(attemptId)),
        logout: method(({providerId}) => logins.value.logout(providerId)),
      },
    };
  });
}
