import {readFile as readBytes} from "node:fs/promises";
import type {
  WorkspaceBranch,
  WorkspaceBranchesListPayload,
  WorkspaceBranchesListResult,
  WorkspaceChangesGetPayload,
  WorkspaceChangesGetResult,
  WorkspaceDiffContentsGetPayload,
  WorkspaceDiffContentsGetResult,
  WorkspaceFileReadPayload,
  WorkspaceFileReadResult,
  WorkspaceFilesListPayload,
  WorkspaceFilesListResult,
  WorkspaceRepositoriesListPayload,
  WorkspaceRepositoriesListResult,
} from "@supernova/contracts/services/workspace/procedures";
import {WorkspaceFileNotFoundError, WorkspaceNotARepositoryError} from "@supernova/contracts/services/workspace/schemas";
import {parseNameStatus, parseNumstat} from "@supernova/agent-runtime/features/workspace/lib/diff-output";
import {decodeWorkspaceFile, workspaceGit} from "@supernova/agent-runtime/features/workspace/lib/git";
import {pathInProject} from "@supernova/agent-runtime/features/workspace/lib/paths";
import {discoverWorkspaceRepositories, repositoryPath} from "@supernova/agent-runtime/features/workspace/lib/repositories";
import {blobAt, parseWorktreeBranches, repositoryFiles, untrackedEntry, workingFile} from "@supernova/agent-runtime/features/workspace/lib/repository-reads";

/** The project's Git state and files, read on each call: nothing is kept between them. */
export class Workspace {
  public async listBranches(input: WorkspaceBranchesListPayload): Promise<WorkspaceBranchesListResult> {
    const {projectPath} = input;
    const commands = [
      workspaceGit(projectPath, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"]),
      workspaceGit(projectPath, ["worktree", "list", "--porcelain"]),
      workspaceGit(projectPath, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1]),
    ] as const;
    // Drain every process before reporting a failure; a running Git process locks its cwd on Windows.
    await Promise.allSettled(commands);
    const [refs, worktrees, head] = await Promise.all(commands);
    const worktreeByBranch = parseWorktreeBranches(worktrees);
    const local: WorkspaceBranch[] = [];
    const remote: WorkspaceBranch[] = [];
    for (const ref of refs.split("\n")) {
      if (ref.startsWith("refs/heads/")) {
        const name = ref.slice("refs/heads/".length);
        const worktreePath = worktreeByBranch.get(name);
        local.push({name, remote: false, ...(worktreePath ? {worktreePath} : {})});
      } else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
        remote.push({name: ref.slice("refs/remotes/".length), remote: true});
      }
    }
    const current = head.trim();
    return {branches: [...local, ...remote], ...(current ? {current} : {})};
  }

  public async getChanges(input: WorkspaceChangesGetPayload): Promise<WorkspaceChangesGetResult> {
    const repository = await repositoryPath(input.projectPath, input.repositoryRoot);
    const [nameStatus, numstat, untracked] = await Promise.all([
      workspaceGit(repository, ["diff", "HEAD", "--name-status", "-z", "-M"]),
      workspaceGit(repository, ["diff", "HEAD", "--numstat", "-z", "-M"]),
      workspaceGit(repository, ["ls-files", "-z", "--others", "--exclude-standard"]),
    ]);
    const tracked = parseNameStatus(nameStatus, parseNumstat(numstat));
    // A nested repository is listed as `dir/`; it has its own change list.
    const untrackedPaths = untracked.split("\0").filter((path) => path.length > 0 && !path.endsWith("/"));
    const untrackedEntries = await Promise.all(untrackedPaths.map((path) => untrackedEntry(repository, path)));
    return {uncommitted: [...tracked, ...untrackedEntries]};
  }

  public async getDiffContents(input: WorkspaceDiffContentsGetPayload): Promise<WorkspaceDiffContentsGetResult> {
    const repository = await repositoryPath(input.projectPath, input.repositoryRoot);
    // First, so the not-a-repository error matches the other operations.
    await workspaceGit(repository, ["rev-parse", "--verify", "HEAD"]);
    const [oldContents, newContents] = await Promise.all([blobAt(repository, "HEAD", input.path), workingFile(repository, input.path)]);
    return {newContents, oldContents};
  }

  public async listRepositories(input: WorkspaceRepositoriesListPayload): Promise<WorkspaceRepositoriesListResult> {
    return {repositories: await discoverWorkspaceRepositories(input.projectPath)};
  }

  public async listFiles(input: WorkspaceFilesListPayload): Promise<WorkspaceFilesListResult> {
    const roots = await discoverWorkspaceRepositories(input.projectPath);
    if (roots.length === 0) throw new WorkspaceNotARepositoryError({message: "Not a Git repository."});
    const files = await Promise.all(roots.map((root) => repositoryFiles(input.projectPath, root)));
    return {files: files.flat()};
  }

  public async readFile(input: WorkspaceFileReadPayload): Promise<WorkspaceFileReadResult> {
    const target = await pathInProject(input.projectPath, input.path);
    if (!target) throw new WorkspaceFileNotFoundError({message: "File not found."});
    return {content: decodeWorkspaceFile(await readBytes(target))};
  }
}
