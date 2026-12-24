import {arr, obj, type Static, str} from "@earendil-works/chord";
import {FolderFile} from "@supernova/contracts/services/workspace/schemas";

export const WorkspaceFilesSearchPayload = obj({
  query: str(),
});

export const WorkspaceFilesSearchResult = obj({
  items: arr(FolderFile),
  query: str(),
});

export type WorkspaceFilesSearchPayload = Static<typeof WorkspaceFilesSearchPayload>;
export type WorkspaceFilesSearchResult = Static<typeof WorkspaceFilesSearchResult>;
