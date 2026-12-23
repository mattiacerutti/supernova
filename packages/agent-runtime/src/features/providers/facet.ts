import type {Facet, FacetHost} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {LoginState, Provider} from "@supernova/contracts/services/providers/schemas";
import {ProvidersService} from "@supernova/contracts/services/providers/services";

import {ProvidersData, ProvidersNative} from "@supernova/agent-runtime/features/providers/contract";
import {InstallationData} from "@supernova/agent-runtime/hosts/contract";
import {Logins} from "@supernova/agent-runtime/features/providers/natives/logins";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";
import {derivedState} from "@supernova/agent-runtime/lib/chord/state";
import {ModelCatalogRows, tableModelsStore} from "@supernova/agent-runtime/features/providers/persistence/models";
import {CredentialRows, tableCredentials} from "@supernova/agent-runtime/features/providers/persistence/credentials";

export const providersFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveProvidersData(host);
  serveProvidersService(host);
});

function serveProvidersData(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ProvidersData, (_params, self) => {
    const credentials = self.table(CredentialRows);
    const catalogs = self.table(ModelCatalogRows);

    const native = nativeOf(self, ProvidersNative);

    // The process's models forward to these tables while this object is live.
    self.open(
      async (context) => native().stored.attach({credentials: tableCredentials(self, credentials, context), modelsStore: tableModelsStore(self, catalogs, context)}),
      (detach) => detach()
    );
    return {};
  });
}

function serveProvidersService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ProvidersService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner manages providers.");

    self.get(ProvidersData, {});
    const native = nativeOf(self, ProvidersNative);
    const installation = self.get(InstallationData, {});
    const providers = self.writable<readonly Provider[]>([]);
    const login = self.writable<LoginState | null>(null);
    const refresh = async () => providers.set(await native().list());

    // No linger: once the providers screen is gone, nothing can answer the login, so its end cancels it.
    const logins = self.open(
      async () => {
        await refresh();
        return new Logins({models: native().models, deviceId: () => installation.id.value, login, credentialsChanged: refresh});
      },
      (opened) => opened.close()
    );

    return {
      available: derivedState(self, [providers], ([value]) => value),
      login: derivedState(self, [login], ([value]) => value),
      start: method(async ({providerId, authType}) => ({attemptId: logins.value.start(providerId, authType)})),
      answer: method(({attemptId, promptId, value}) => logins.value.answer(attemptId, promptId, value)),
      cancel: method(({attemptId}) => logins.value.cancel(attemptId)),
      dismiss: method(({attemptId}) => logins.value.dismiss(attemptId)),
      logout: method(({providerId}) => logins.value.logout(providerId)),
    };
  });
}
