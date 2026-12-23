import type {Facet} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {SettingsService} from "@supernova/contracts/services/settings/services";
import {SettingsNative} from "@supernova/agent-runtime/features/settings/contract";
import {clientSettings} from "@supernova/agent-runtime/features/settings/lib/client-settings";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";

export const settingsFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  host.serve(SettingsService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner reads configuration.");

    const settings = nativeOf(self, SettingsNative);

    return {
      get: method(({projectPath}) => {
        try {
          return clientSettings(projectPath === undefined ? settings().current() : settings().for(projectPath));
        } catch {
          throw new Error("Unable to load configuration. Check the global and project settings.json files and model defaults.");
        }
      }),
    };
  });
});
