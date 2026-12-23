import {arr, obj, type Static, str} from "@earendil-works/chord";

export const WorkspaceFilesListResult = obj({
  files: arr(str()),
});

export type WorkspaceFilesListResult = Static<typeof WorkspaceFilesListResult>;
