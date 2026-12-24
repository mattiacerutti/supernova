import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {queryOptions, useQuery} from "@tanstack/react-query";
import {WorkspaceFilesService} from "@supernova/contracts/services/workspace/services";
import {workspaceKeys} from "@/features/workspace/api/query-keys";
import {withReference} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useWorkspaceFile(projectPath: string, path: string) {
  const runtime = useRuntime();
  return useQuery(
    queryOptions({
      queryFn: () => withReference(runtime.host.get(WorkspaceFilesService, {path: projectPath}, context), (files) => files.read({path}, context)),
      queryKey: workspaceKeys.file(projectPath, path),
      // Git and filesystem failures are deterministic.
      retry: false,
    })
  );
}
