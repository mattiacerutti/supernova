import {readFile as readBytes} from "node:fs/promises";
import {join} from "node:path";
import type {WorkspaceChangeEntry} from "@supernova/contracts/services/workspace/schemas";
import {parseNumstat} from "@supernova/agent-runtime/features/workspace/lib/git/diff-output";
import {decodeWorkspaceFile, workspaceGit} from "@supernova/agent-runtime/features/workspace/lib/git/command";
import {pathInProject} from "@supernova/agent-runtime/features/workspace/lib/files/paths";
import {runGitResult} from "@supernova/agent-runtime/lib/git-process";

export async function untrackedEntry(repository: string, path: string): Promise<WorkspaceChangeEntry> {
  const output = await workspaceGit(repository, ["diff", "--no-index", "--numstat", "-z", "--", "/dev/null", path], [0, 1]);
  return {...(parseNumstat(output).get(path) ?? {additions: 0, deletions: 0}), path, status: "untracked"};
}

export async function blobAt(repository: string, revision: string, path: string): Promise<string> {
  const output = await runGitResult(["cat-file", "-p", `${revision}:${path}`], {cwd: repository});
  return output.code === 0 ? decodeWorkspaceFile(Buffer.from(output.stdout, "utf8")) : "";
}

export async function workingFile(repository: string, path: string): Promise<string> {
  const target = await pathInProject(repository, path);
  return target ? decodeWorkspaceFile(await readBytes(target)) : "";
}

export async function repositoryFiles(projectPath: string, root: string): Promise<string[]> {
  const repository = join(projectPath, root);
  const [listed, deleted] = await Promise.all([
    workspaceGit(repository, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
    workspaceGit(repository, ["ls-files", "-z", "--deleted"]),
  ]);
  const missing = new Set(deleted.split("\0"));
  return (
    listed
      .split("\0")
      // A nested repository is listed as `dir/`; its own listing supplies the files below it.
      .filter((path) => path.length > 0 && !path.endsWith("/") && !missing.has(path))
      .map((path) => (root === "." ? path : `${root}/${path}`))
  );
}

export function parseWorktreeBranches(output: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const block of output.split("\n\n")) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    if (path && branch) result.set(branch, path);
  }
  return result;
}
