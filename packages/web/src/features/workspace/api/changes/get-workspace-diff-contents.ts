import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {queryOptions, useQuery} from "@tanstack/react-query";
import {WorkspaceGitService} from "@supernova/contracts/services/workspace/services";
import {workspaceKeys} from "@/features/workspace/api/query-keys";
import {withReference} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useWorkspaceDiffContents(projectPath: string, repositoryRoot: string, path: string) {
  const runtime = useRuntime();
  return useQuery(
    queryOptions({
      queryFn: () => withReference(runtime.host.get(WorkspaceGitService, {path: projectPath}, context), (git) => git.diff({repositoryRoot, path}, context)),
      queryKey: workspaceKeys.diff(projectPath, repositoryRoot, path),
      // Git and filesystem failures are deterministic.
      retry: false,
    })
  );
}
