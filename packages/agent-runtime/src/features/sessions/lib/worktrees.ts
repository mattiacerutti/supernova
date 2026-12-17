import {realpath, stat} from "node:fs/promises";
import {basename, join} from "node:path";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import {WORKTREE_BRANCH_PREFIX, randomBranchName, uniqueBranchName} from "@supernova/agent-runtime/features/sessions/lib/branch-name";
import {optionalGit, runGit, runGitResult} from "@supernova/agent-runtime/lib/git-process";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";

export async function createWorktree(input: {readonly baseRef: string; readonly projectPath: string; readonly storageRoot: string}): Promise<SessionWorktree> {
  const {baseRef, projectPath, storageRoot} = input;
  const taken = new Set((await optionalGit(["for-each-ref", "--format=%(refname:short)", "refs/heads"], {cwd: projectPath}))?.split("\n") ?? []);
  const branch = uniqueBranchName(randomBranchName(), taken);
  const path = join(storageRoot, basename(projectPath), branch.replaceAll("/", "-"));
  await runGit(["worktree", "add", "-b", branch, path, baseRef], {cwd: projectPath});
  // Git reports worktrees by their real path; store the same so branch listings match the session.
  return {branch, path: resolveProjectPath(await realpath(path))};
}

export async function removeWorktree(input: {readonly projectPath: string; readonly worktree: SessionWorktree}): Promise<void> {
  const {projectPath, worktree} = input;
  const removed = await runGitResult(["worktree", "remove", "--force", worktree.path], {cwd: projectPath});
  if (removed.code !== 0 && !/is not a working tree|does not exist|No such file/i.test(removed.stderr)) {
    throw new Error(`Git command failed: ${removed.stderr.trim()}`);
  }
  if (removed.code !== 0) return;
  if ((await runGitResult(["branch", "-D", "--", worktree.branch], {cwd: projectPath})).code !== 0) throw new Error("The worktree was removed but the branch was kept.");
}

/** A path and a branch name can both be reused after a worktree is removed. */
export async function worktreeIdentity(projectPath: string, worktree: SessionWorktree, storageRoot: string): Promise<string> {
  const {path, branch} = worktree;
  const expected = resolveProjectPath(join(await realpath(storageRoot), basename(projectPath), branch.replaceAll("/", "-")));
  if (!branch.startsWith(`${WORKTREE_BRANCH_PREFIX}/`) || path !== expected || resolveProjectPath(await realpath(path)) !== path) throw new Error("Unmanaged worktree.");
  const gitDir = async (cwd: string, flag: string) => realpath((await runGit(["rev-parse", "--path-format=absolute", flag], {cwd})).stdout.trim());
  const common = await gitDir(projectPath, "--git-common-dir");
  const admin = await gitDir(path, "--git-dir");
  if (admin !== join(common, "worktrees", basename(admin)) || common !== (await gitDir(path, "--git-common-dir"))) throw new Error("Worktree repository changed.");
  const list = (await runGit(["worktree", "list", "--porcelain", "-z"], {cwd: projectPath})).stdout.split("\0\0");
  if (!list.slice(1).some((entry) => entry.startsWith(`worktree ${path}\0`) && entry.split("\0").includes(`branch refs/heads/${branch}`)))
    throw new Error("Worktree branch changed.");
  const directoryId = async (directory: string) => {
    const {dev, ino, birthtimeNs} = await stat(directory, {bigint: true});
    return `${dev}:${ino}:${birthtimeNs}`;
  };
  return `${admin}:${await directoryId(admin)}:${await directoryId(path)}`;
}

export async function discardWorktree(projectPath: string, worktree: SessionWorktree, identity: string | undefined, root: string): Promise<string | undefined> {
  try {
    if (!identity || identity !== (await worktreeIdentity(projectPath, worktree, root))) return "Worktree and branch kept: ownership could not be verified.";
    await runGit(["worktree", "remove", "--force", worktree.path], {cwd: projectPath});
  } catch {
    return "The worktree and branch could not be removed.";
  }
  const result = await runGitResult(["branch", "-D", "--", worktree.branch], {cwd: projectPath});
  return result.code === 0 ? undefined : "The worktree was removed but the branch was kept.";
}
