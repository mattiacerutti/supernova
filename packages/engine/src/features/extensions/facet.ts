import type {Facet} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {ExtensionsService} from "@supernova/contracts/services/extensions/services";
import {SessionHostsNative} from "@supernova/engine/hosts/contract";
import {ExtensionsState, PiExtensionsNative} from "@supernova/engine/features/extensions/contract";
import {Extensions} from "@supernova/engine/features/extensions/natives/extensions";
import {action} from "@supernova/engine/lib/chord/methods";
import {nativeOf} from "@supernova/engine/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/engine/lib/chord/principals";

export const extensionsFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  host.serve(ExtensionsState, (_params, self) => {
    const piExtensions = nativeOf(self, PiExtensionsNative);
    const hosts = nativeOf(self, SessionHostsNative);

    const extensions = self.open(
      async () => new Extensions({piExtensions: piExtensions(), hosts: hosts()}),
      () => undefined
    );

    return {
      update: async () => {
        await extensions.value.update();
        return null;
      },
    };
  });

  host.serve(ExtensionsService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner manages extensions.");

    const extensions = self.get(ExtensionsState, {});

    return {update: action((ctx) => extensions.update(ctx))};
  });
});
