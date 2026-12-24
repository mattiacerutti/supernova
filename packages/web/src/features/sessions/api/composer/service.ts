import {ComposerService} from "@supernova/contracts/services/workspace/services";
import {useObject} from "@/runtime/hooks/use-object";

export function useComposerService(projectPath: string, worktreePath?: string) {
  const cwd = worktreePath ?? projectPath;
  const service = useObject(ComposerService, projectPath ? {projectPath, cwd} : undefined);
  return {projectPath, cwd, service};
}

export type ComposerSource = ReturnType<typeof useComposerService>;
