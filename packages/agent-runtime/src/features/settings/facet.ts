import type {Facet} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {ConfigurationService} from "@supernova/contracts/services/configuration/services";
import {SettingsNative} from "@supernova/agent-runtime/features/settings/contract";
import {getConfiguration} from "@supernova/agent-runtime/features/settings/settings";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {nativeOf} from "@supernova/agent-runtime/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";

export const settingsFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  host.serve(ConfigurationService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner reads configuration.");

    const settings = nativeOf(self, SettingsNative);

    return {variant: "owner", members: {get: method((input) => getConfiguration(settings(), input))}};
  });
});
