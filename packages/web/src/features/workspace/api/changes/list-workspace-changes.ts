import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {queryOptions, useQuery} from "@tanstack/react-query";
import {WorkspaceGitService} from "@supernova/contracts/services/workspace/services";
import {workspaceKeys} from "@/features/workspace/api/query-keys";
import {withReference} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useWorkspaceChanges(projectPath: string, repositoryRoot: string) {
  const runtime = useRuntime();
  return useQuery(
    queryOptions({
      queryFn: () => withReference(runtime.host.get(WorkspaceGitService, {path: projectPath}, context), (git) => git.changes({repositoryRoot}, context)),
      queryKey: workspaceKeys.changes(projectPath, repositoryRoot),
      // Git and filesystem failures are deterministic.
      retry: false,
    })
  );
}
