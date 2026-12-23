import {arr, obj, type Static, str} from "@earendil-works/chord";

/** `"."` is the project. */
export const WorkspaceRepositoriesListResult = obj({
  repositories: arr(str()),
});

export type WorkspaceRepositoriesListResult = Static<typeof WorkspaceRepositoriesListResult>;
