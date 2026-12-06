import type {Facet} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {FoldersService} from "@supernova/contracts/services/folders/services";
import {Folders} from "@supernova/agent-runtime/features/folders/natives/folders";
import {method} from "@supernova/agent-runtime/lib/chord/methods";
import {forbidden, isOwner} from "@supernova/agent-runtime/lib/chord/principals";

export const foldersFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  host.serve(FoldersService, (_params, principal) => {
    if (!isOwner(principal)) throw forbidden("Only the owner browses folders.");
    const folders = new Folders();

    return {
      variant: "owner",
      members: {
        create: method((input) => folders.create(input)),
        listSuggestions: method((input) => folders.listSuggestions(input)),
        listFiles: method((input) => folders.listFiles(input)),
      },
    };
  });
});
