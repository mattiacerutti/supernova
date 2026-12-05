import type {Facet, FacetHost} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {LoginState, Provider} from "@supernova/contracts/services/providers/schemas";
import {ProvidersService} from "@supernova/contracts/services/providers/services";
import {ModelsNative, ModelTablesNative, ModelTablesStore} from "@supernova/agent-runtime/features/providers/contract";
import {listProviders} from "@supernova/agent-runtime/features/providers/lib/list-providers";
import {Logins} from "@supernova/agent-runtime/features/providers/natives/logins";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";
import {derivedState} from "@supernova/agent-runtime/lib/chord/state";
import {CredentialRows, InstallationRows, ModelCatalogRows, tableCredentials, tableModelsStore} from "@supernova/agent-runtime/features/providers/lib/tables";

export const providersFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveModelTablesStore(host);
  serveProvidersService(host);
});

function serveModelTablesStore(host: FacetHost<RuntimePrincipal>): void {
  serveNative(host, ModelTablesNative);

  host.serve(ModelTablesStore, (_params, self) => {
    const credentials = self.table(CredentialRows);
    const catalogs = self.table(ModelCatalogRows);
    const installation = self.table(InstallationRows);

    const models = nativeOf(self, ModelsNative);

    const tables = self.open(
      async (context) => {
        const opened = {
          credentials: tableCredentials(self, credentials, context),
          modelsStore: tableModelsStore(self, catalogs, context),
          deviceId: async () => {
            const stored = await installation.get({key: "device"}, context);
            if (stored) return stored.id;
            const id = crypto.randomUUID();
            await self.tx((tx) => tx.put(installation, {key: "device", id}), context);
            return id;
          },
        };
        return {...opened, detach: models().tables.attach(opened)};
      },
      (opened) => opened.detach()
    );
    self.contribute(ModelTablesNative, tables);

    return {};
  });
}

function serveProvidersService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ProvidersService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner manages providers.");

    self.get(ModelTablesStore, {});
    const models = nativeOf(self, ModelsNative);
    const tables = nativeOf(self, ModelTablesNative);
    const providers = self.writable<readonly Provider[]>([]);
    const login = self.writable<LoginState | null>(null);
    const refresh = async () => providers.set(await listProviders(models().runtime));

    // No linger: once the providers screen is gone, nothing can answer the login, so its end cancels it.
    const logins = self.open(
      async () => {
        await refresh();
        return new Logins({modelRuntime: models().runtime, deviceId: () => tables().deviceId(), login, credentialsChanged: refresh});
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
