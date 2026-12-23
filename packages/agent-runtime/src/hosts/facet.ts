import type {Facet, FacetHost, FacetSelf, ChordStore} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {WorkspaceResourcesNative, type Resources} from "@supernova/agent-runtime/features/workspace/contract";
import type {ChatRuntime} from "@supernova/agent-runtime/features/chat/contract";
import {ChatRuntimeNative, SessionStoreNative} from "@supernova/agent-runtime/features/chat/contract";
import {PiExtensionsNative} from "@supernova/agent-runtime/features/extensions/contract";
import type {PiExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";
import type {Providers} from "@supernova/agent-runtime/features/providers/contract";
import {ProvidersNative} from "@supernova/agent-runtime/features/providers/contract";
import type {SessionRecord} from "@supernova/agent-runtime/features/catalog/contract";
import {SessionInfo} from "@supernova/agent-runtime/features/catalog/contract";
import {SettingsNative} from "@supernova/agent-runtime/features/settings/contract";
import type {SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";
import type {RuntimePaths, SessionHostsControl} from "@supernova/agent-runtime/hosts/contract";
import {InstallationData, InstallationDoc, RuntimeConfig, SessionHostsNative} from "@supernova/agent-runtime/hosts/contract";
import {serveNative} from "@supernova/agent-runtime/lib/chord/natives";
import {constantState, derivedState} from "@supernova/agent-runtime/lib/chord/state";

/** Shared across hosts so provider changes reach open sessions. */
export interface ProcessInstances {
  readonly providers: Providers;
  readonly settings: SettingsFiles;
  readonly chat: ChatRuntime;
  readonly resources: Resources;
  readonly piExtensions: PiExtensions;
}

function serveInstances(host: FacetHost<RuntimePrincipal>, self: FacetSelf, paths: RuntimePaths, instances: ProcessInstances): void {
  host.serve(RuntimeConfig, () => ({paths: constantState(paths)}));

  serveNative(host, ProvidersNative);
  self.contribute(ProvidersNative, {value: instances.providers});

  serveNative(host, SettingsNative);
  self.contribute(SettingsNative, {value: instances.settings});

  serveNative(host, WorkspaceResourcesNative);
  self.contribute(WorkspaceResourcesNative, {value: instances.resources});
  serveNative(host, ChatRuntimeNative);
  self.contribute(ChatRuntimeNative, {value: instances.chat});

  serveNative(host, PiExtensionsNative);
  self.contribute(PiExtensionsNative, {value: instances.piExtensions});
}

export function serverHostFacet(paths: RuntimePaths, instances: ProcessInstances, hosts: SessionHostsControl): Facet<RuntimePrincipal> {
  return defineFacet<RuntimePrincipal>((host, self) => {
    serveInstances(host, self, paths, instances);

    serveNative(host, SessionHostsNative);
    self.contribute(SessionHostsNative, {value: hosts});

    host.serve(InstallationData, (_params, data) => {
      const doc = data.document(InstallationDoc);
      // Written at the first start: until then the document reads its `initial()`.
      data.open(
        async (context) => {
          if (!doc.value.id) await data.tx(async (tx) => void ((await tx.draft(doc)).id = crypto.randomUUID()), context);
          return null;
        },
        () => undefined
      );
      return {id: derivedState(data, [doc], ([value]) => value.id)};
    });
  });
}

export function sessionHostFacet(paths: RuntimePaths, instances: ProcessInstances, record: SessionRecord, store: ChordStore): Facet<RuntimePrincipal> {
  return defineFacet<RuntimePrincipal>((host, self) => {
    serveInstances(host, self, paths, instances);
    host.serve(SessionInfo, () => ({record: constantState(record)}));

    serveNative(host, SessionStoreNative);
    self.contribute(SessionStoreNative, {value: store});
  });
}
