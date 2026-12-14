import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, mkdtempSync, rmSync} from "node:fs";
import {chmod, mkdir, readdir, readFile, readlink, realpath, rm, stat, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {afterEach, describe, expect, it, vi} from "vitest";
import * as gitProcess from "@supernova/agent-runtime/lib/git-process";
import {FileCheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {checkpointRefName} from "@supernova/agent-runtime/features/chat/lib/checkpoints/ref-names";

const execFilePromise = promisify(execFile);
const sessionId = "test-session";

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function git(cwd: string, args: readonly string[]): Promise<void> {
  await execFilePromise("git", [...args], {cwd, encoding: "utf8"});
}

async function gitOutput(cwd: string, args: readonly string[]): Promise<string> {
  const result = await execFilePromise("git", [...args], {cwd, encoding: "utf8"});
  return result.stdout.trim();
}

async function createRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), "supernova-checkpoint-test-"));
  await git(repo, ["init"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Test User"]);
  await writeFile(join(repo, ".gitignore"), "*.log\n");
  await writeFile(join(repo, "tracked.txt"), "before\n");
  await writeFile(join(repo, "deleted.txt"), "delete me\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "initial"]);
  return repo;
}

async function createChildRepo(parent: string): Promise<string> {
  const child = join(parent, "child");
  await mkdir(child);
  await git(child, ["init"]);
  await git(child, ["config", "user.email", "test@example.com"]);
  await git(child, ["config", "user.name", "Test User"]);
  await writeFile(join(child, "child.txt"), "child\n");
  await git(child, ["add", "."]);
  await git(child, ["commit", "-m", "child"]);
  return child;
}

function runCheckpoint<A>(storageRoot: string, run: (store: FileCheckpointStore) => Promise<A>): Promise<A> {
  return run(new FileCheckpointStore(storageRoot));
}

const CONCURRENCY_FIXTURE_FILES = 40;

async function writeConcurrencyFixture(repo: string, marker: string): Promise<void> {
  await Promise.all(
    Array.from({length: CONCURRENCY_FIXTURE_FILES}, (_unused, index) => writeFile(join(repo, `concurrent-${index}.txt`), `${marker}\n${`${marker} line ${index}\n`.repeat(512)}`))
  );
}

function wholeSecond(milliseconds: number): number {
  return Math.floor(milliseconds / 1000);
}

async function waitForSecondAfter(milliseconds: number): Promise<void> {
  while (wholeSecond(Date.now()) <= wholeSecond(milliseconds)) await new Promise((resolve) => setTimeout(resolve, 10));
}

/**
 * Stages `racy.txt`, then rewrites it at the same size within the same second, so the staged entry
 * matches the new file on size, mtime, and ctime. Retries when the setup straddles a second boundary.
 */
async function stageSameSecondEdit(repo: string): Promise<void> {
  const path = join(repo, "racy.txt");
  for (let attempt = 0; attempt < 5; attempt++) {
    await waitForSecondAfter(Date.now());
    await writeFile(path, "before\n");
    const staged = await stat(path);
    await git(repo, ["add", "racy.txt"]);
    const index = await stat(join(repo, ".git", "index"));
    await writeFile(path, "after!\n");
    const edited = await stat(path);
    const seconds = [staged.mtimeMs, staged.ctimeMs, index.mtimeMs, edited.mtimeMs, edited.ctimeMs].map(wholeSecond);
    if (seconds.every((second) => second === seconds[0])) return;
  }
  throw new Error("Could not stage and edit a file within one second.");
}

async function rootTreeId(storageRoot: string, projectRoot: string, checkpointId: string): Promise<string> {
  const manifestPath = join(storageRoot, "projects", hash(await realpath(projectRoot)), "manifests", hash(sessionId), `${hash(checkpointId)}.json`);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  return manifest.repositories.find((repository: {relativeRoot: string}) => repository.relativeRoot === ".").treeId;
}

function capture(storageRoot: string, projectRoot: string, checkpointId: string): Promise<void> {
  return runCheckpoint(storageRoot, async (store) => {
    await store.capture({checkpointId, projectRoot, sessionId});
  });
}

function restore(storageRoot: string, projectRoot: string, fromCheckpointId: string, checkpointId: string): Promise<void> {
  return runCheckpoint(storageRoot, async (store) => {
    await store.restore({checkpointId, force: false, fromCheckpointId, projectRoot, sessionId});
  });
}

describe("checkpoint store", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    // Windows can briefly hold handles from exited git processes, failing rmdir with EBUSY.
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, {force: true, maxRetries: 5, recursive: true, retryDelay: 100});
  });

  it("publishes manifests and refs only in app-owned shadow repositories", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);

    await capture(storageRoot, repo, "cp-1");

    const canonicalRoot = await realpath(repo);
    const projectStorage = join(storageRoot, "projects", hash(canonicalRoot));
    const manifest = JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash("cp-1")}.json`), "utf8"));
    const shadowGitDir = join(projectStorage, "repositories", manifest.repositories[0].repositoryId, "git");

    expect(manifest).toMatchObject({checkpointId: "cp-1", projectRoot: canonicalRoot, sessionId, version: 1});
    expect(manifest.repositories).toHaveLength(1);
    await expect(gitOutput(shadowGitDir, ["rev-parse", `${manifest.repositories[0].refName}^{tree}`])).resolves.toBe(manifest.repositories[0].treeId);
    expect(existsSync(join(repo, ".git", "supernova"))).toBe(false);
    expect(existsSync(join(repo, ".git", "refs", "supernova"))).toBe(false);
  });

  it("captures an empty manifest for projects without Git repositories", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-nongit-"));
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(projectRoot, storageRoot);
    await mkdir(join(projectRoot, "nested"));

    await capture(storageRoot, projectRoot, "cp-1");

    const manifestPath = join(storageRoot, "projects", hash(await realpath(projectRoot)), "manifests", hash(sessionId), `${hash("cp-1")}.json`);
    await expect(readFile(manifestPath, "utf8").then(JSON.parse)).resolves.toMatchObject({repositories: []});
  });

  it("restores checkpoint deltas without moving HEAD or changing the user index", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeFile(join(repo, "outside.txt"), "preserved\n");
    await capture(storageRoot, repo, "before");

    await writeFile(join(repo, "tracked.txt"), "after\n");
    await writeFile(join(repo, "created.txt"), "created\n");
    await capture(storageRoot, repo, "after");
    await writeFile(join(repo, "staged.txt"), "staged\n");
    await git(repo, ["add", "staged.txt"]);
    const head = await gitOutput(repo, ["rev-parse", "HEAD"]);
    const staged = await gitOutput(repo, ["diff", "--cached", "--name-only"]);

    await restore(storageRoot, repo, "after", "before");

    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("before\n");
    await expect(stat(join(repo, "created.txt"))).rejects.toThrow();
    await expect(readFile(join(repo, "outside.txt"), "utf8")).resolves.toBe("preserved\n");
    await expect(readFile(join(repo, "staged.txt"), "utf8")).resolves.toBe("staged\n");
    await expect(gitOutput(repo, ["rev-parse", "HEAD"])).resolves.toBe(head);
    await expect(gitOutput(repo, ["diff", "--cached", "--name-only"])).resolves.toBe(staged);
  });

  it("fails before mutation when an affected file changed after the current checkpoint", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await capture(storageRoot, repo, "before");
    await writeFile(join(repo, "tracked.txt"), "after\n");
    await capture(storageRoot, repo, "after");
    await writeFile(join(repo, "tracked.txt"), "manual\n");

    await expect(restore(storageRoot, repo, "after", "before")).rejects.toMatchObject({
      code: "CheckpointConflictError",
      message: "Restoring this checkpoint would discard changes made after it.",
    });
    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("manual\n");
  });

  it("restores tracked deletions and file-directory transitions, plus POSIX modes and symlinks", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeFile(join(repo, "script.sh"), "#!/bin/sh\necho before\n");
    await writeFile(join(repo, "shape"), "file before\n");
    await writeFile(join(repo, "target-before.txt"), "before\n");
    await writeFile(join(repo, "target-after.txt"), "after\n");
    // Windows snapshots disable symlinks and do not preserve POSIX executable bits.
    if (process.platform !== "win32") await symlink("target-before.txt", join(repo, "link"));
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-m", "tree fidelity"]);
    await capture(storageRoot, repo, "before");

    await rm(join(repo, "deleted.txt"));
    if (process.platform !== "win32") {
      await chmod(join(repo, "script.sh"), 0o755);
      await rm(join(repo, "link"));
      await symlink("target-after.txt", join(repo, "link"));
    }
    await rm(join(repo, "shape"));
    await mkdir(join(repo, "shape"));
    await writeFile(join(repo, "shape", "nested.txt"), "directory after\n");
    await capture(storageRoot, repo, "after");

    await restore(storageRoot, repo, "after", "before");

    await expect(readFile(join(repo, "deleted.txt"), "utf8")).resolves.toBe("delete me\n");
    if (process.platform !== "win32") {
      expect((await stat(join(repo, "script.sh"))).mode & 0o111).toBe(0);
      await expect(readlink(join(repo, "link"))).resolves.toBe("target-before.txt");
    }
    await expect(readFile(join(repo, "shape"), "utf8")).resolves.toBe("file before\n");

    await restore(storageRoot, repo, "before", "after");

    await expect(stat(join(repo, "deleted.txt"))).rejects.toThrow();
    if (process.platform !== "win32") {
      expect((await stat(join(repo, "script.sh"))).mode & 0o111).not.toBe(0);
      await expect(readlink(join(repo, "link"))).resolves.toBe("target-after.txt");
    }
    await expect(readFile(join(repo, "shape", "nested.txt"), "utf8")).resolves.toBe("directory after\n");
  });

  it("captures eligible untracked and flagged tracked files while preserving ignored and oversized untracked files", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    const boundaryUntracked = "c".repeat(2 * 1024 * 1024);
    const largeBefore = "a".repeat(2 * 1024 * 1024 + 1);
    const largeAfter = "b".repeat(2 * 1024 * 1024 + 1);
    tempDirs.push(repo, storageRoot);
    await writeFile(join(repo, "large-tracked.bin"), largeBefore);
    await writeFile(join(repo, "assumed.txt"), "assumed before\n");
    await writeFile(join(repo, "tracked.log"), "ignored but tracked before\n");
    await git(repo, ["add", "."]);
    await git(repo, ["add", "-f", "tracked.log"]);
    await git(repo, ["commit", "-m", "capture eligibility"]);
    await capture(storageRoot, repo, "before");

    await git(repo, ["update-index", "--skip-worktree", "tracked.txt"]);
    await git(repo, ["update-index", "--assume-unchanged", "assumed.txt"]);
    await writeFile(join(repo, "tracked.txt"), "skip-worktree after\n");
    await writeFile(join(repo, "assumed.txt"), "assume-unchanged after\n");
    await writeFile(join(repo, "large-tracked.bin"), largeAfter);
    await writeFile(join(repo, "tracked.log"), "ignored but tracked after\n");
    await writeFile(join(repo, "small-untracked.txt"), "captured\n");
    await writeFile(join(repo, "boundary-untracked.bin"), boundaryUntracked);
    await writeFile(join(repo, "large-untracked.bin"), largeAfter);
    await writeFile(join(repo, "ignored.log"), "ignored\n");
    await capture(storageRoot, repo, "after");

    await restore(storageRoot, repo, "after", "before");

    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("before\n");
    await expect(readFile(join(repo, "assumed.txt"), "utf8")).resolves.toBe("assumed before\n");
    await expect(readFile(join(repo, "large-tracked.bin"), "utf8")).resolves.toBe(largeBefore);
    await expect(readFile(join(repo, "tracked.log"), "utf8")).resolves.toBe("ignored but tracked before\n");
    await expect(stat(join(repo, "small-untracked.txt"))).rejects.toThrow();
    await expect(stat(join(repo, "boundary-untracked.bin"))).rejects.toThrow();
    await expect(readFile(join(repo, "large-untracked.bin"), "utf8")).resolves.toBe(largeAfter);
    await expect(readFile(join(repo, "ignored.log"), "utf8")).resolves.toBe("ignored\n");
    await expect(gitOutput(repo, ["ls-files", "-v", "tracked.txt"])).resolves.toMatch(/^S /);
    await expect(gitOutput(repo, ["ls-files", "-v", "assumed.txt"])).resolves.toMatch(/^[a-z] /);

    await restore(storageRoot, repo, "before", "after");

    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("skip-worktree after\n");
    await expect(readFile(join(repo, "assumed.txt"), "utf8")).resolves.toBe("assume-unchanged after\n");
    await expect(readFile(join(repo, "large-tracked.bin"), "utf8")).resolves.toBe(largeAfter);
    await expect(readFile(join(repo, "tracked.log"), "utf8")).resolves.toBe("ignored but tracked after\n");
    await expect(readFile(join(repo, "small-untracked.txt"), "utf8")).resolves.toBe("captured\n");
    await expect(readFile(join(repo, "boundary-untracked.bin"), "utf8")).resolves.toBe(boundaryUntracked);
  });

  it("captures a same-size edit made in the same second as the last index write", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await stageSameSecondEdit(repo);
    // A capture in a later second is what a copied index with a fresh mtime gets wrong.
    await waitForSecondAfter((await stat(join(repo, "racy.txt"))).mtimeMs);

    await capture(storageRoot, repo, "edited");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const manifest = JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash("edited")}.json`), "utf8"));
    const shadowGitDir = join(projectStorage, "repositories", manifest.repositories[0].repositoryId, "git");
    await expect(gitOutput(shadowGitDir, ["show", `${manifest.repositories[0].treeId}:racy.txt`])).resolves.toBe("after!");
  });

  it("removes refs from earlier repositories when a later repository capture fails", async () => {
    const repo = await createRepo();
    await createChildRepo(repo);
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await capture(storageRoot, repo, "baseline");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const baselineManifest = JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash("baseline")}.json`), "utf8"));
    const rootState = baselineManifest.repositories.find((repository: {relativeRoot: string}) => repository.relativeRoot === ".");
    const childState = baselineManifest.repositories.find((repository: {relativeRoot: string}) => repository.relativeRoot === "child");
    const rootShadowGitDir = join(projectStorage, "repositories", rootState.repositoryId, "git");
    const childShadowGitDir = join(projectStorage, "repositories", childState.repositoryId, "git");
    await rm(childShadowGitDir, {force: true, recursive: true});
    await writeFile(childShadowGitDir, "not a repository\n");

    await expect(capture(storageRoot, repo, "incomplete")).rejects.toThrow();

    await expect(stat(join(projectStorage, "manifests", hash(sessionId), `${hash("incomplete")}.json`))).rejects.toThrow();
    await expect(gitOutput(rootShadowGitDir, ["rev-parse", "--verify", checkpointRefName(sessionId, "incomplete")])).rejects.toThrow();
  });

  it("rolls back earlier repositories when a later restore refuses to remove nested Git metadata", async () => {
    const repo = await createRepo();
    const child = await createChildRepo(repo);
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeFile(join(child, "shape"), "file before\n");
    await git(child, ["add", "shape"]);
    await git(child, ["commit", "-m", "shape file"]);
    await capture(storageRoot, repo, "before");

    await writeFile(join(repo, "tracked.txt"), "after\n");
    await rm(join(child, "shape"));
    await mkdir(join(child, "shape"));
    await writeFile(join(child, "shape", "nested.txt"), "directory after\n");
    await capture(storageRoot, repo, "after");
    await mkdir(join(child, "shape", ".git"));

    await expect(restore(storageRoot, repo, "after", "before")).rejects.toThrow("Checkpoint restore would remove nested Git metadata.");
    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("after\n");
    await expect(readFile(join(child, "shape", "nested.txt"), "utf8")).resolves.toBe("directory after\n");
    expect((await stat(join(child, "shape", ".git"))).isDirectory()).toBe(true);
  });

  it("rejects corrupted manifests before mutating the worktree", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await capture(storageRoot, repo, "before");
    await writeFile(join(repo, "tracked.txt"), "after\n");
    await capture(storageRoot, repo, "after");

    const manifestPath = join(storageRoot, "projects", hash(await realpath(repo)), "manifests", hash(sessionId), `${hash("before")}.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(manifestPath, `${JSON.stringify({...manifest, sessionId: "another-session"})}\n`);

    await expect(capture(storageRoot, repo, "before")).rejects.toThrow("Checkpoint manifest ownership is invalid.");
    await expect(restore(storageRoot, repo, "after", "before")).rejects.toThrow("Checkpoint manifest ownership is invalid.");
    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("after\n");
  });

  it("rejects missing checkpoint refs before mutating the worktree", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await capture(storageRoot, repo, "before");
    await writeFile(join(repo, "tracked.txt"), "after\n");
    await capture(storageRoot, repo, "after");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const manifest = JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash("before")}.json`), "utf8"));
    const shadowGitDir = join(projectStorage, "repositories", manifest.repositories[0].repositoryId, "git");
    await git(shadowGitDir, ["update-ref", "-d", manifest.repositories[0].refName]);

    await expect(capture(storageRoot, repo, "before")).rejects.toThrow();
    await expect(restore(storageRoot, repo, "after", "before")).rejects.toThrow();
    await expect(readFile(join(repo, "tracked.txt"), "utf8")).resolves.toBe("after\n");
  });

  it("batches archived session ref deletion per repository while preserving other sessions", async () => {
    const repo = await createRepo();
    await createChildRepo(repo);
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    const otherSessionId = "other-session";

    await runCheckpoint(storageRoot, async (store) => {
      await store.capture({checkpointId: "owned", projectRoot: repo, sessionId});
      await store.capture({checkpointId: "owned-second", projectRoot: repo, sessionId});
      await store.capture({checkpointId: "retained", projectRoot: repo, sessionId: otherSessionId});
    });

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const ownedManifestPath = join(projectStorage, "manifests", hash(sessionId), `${hash("owned")}.json`);
    const retainedManifestPath = join(projectStorage, "manifests", hash(otherSessionId), `${hash("retained")}.json`);
    const ownedManifest = JSON.parse(await readFile(ownedManifestPath, "utf8"));
    const retainedManifest = JSON.parse(await readFile(retainedManifestPath, "utf8"));
    expect(ownedManifest.repositories.map((repository: {relativeRoot: string}) => repository.relativeRoot)).toEqual([".", "child"]);

    const gitCommands = vi.spyOn(gitProcess, "runGitResult");
    await runCheckpoint(storageRoot, async (store) => {
      await store.deleteSession({projectRoot: repo, sessionId});
    });

    // Count Git processes instead of asserting machine-dependent elapsed time.
    expect(gitCommands.mock.calls.filter(([args]) => args.includes("update-ref"))).toHaveLength(2);
    await expect(stat(join(projectStorage, "manifests", hash(sessionId)))).rejects.toThrow();
    expect((await stat(retainedManifestPath)).isFile()).toBe(true);
    for (const [index, ownedRepository] of ownedManifest.repositories.entries()) {
      const shadowGitDir = join(projectStorage, "repositories", ownedRepository.repositoryId, "git");
      await expect(gitOutput(shadowGitDir, ["rev-parse", "--verify", ownedRepository.refName])).rejects.toThrow();
      await expect(gitOutput(shadowGitDir, ["rev-parse", "--verify", checkpointRefName(sessionId, "owned-second")])).rejects.toThrow();
      await expect(gitOutput(shadowGitDir, ["rev-parse", "--verify", retainedManifest.repositories[index].refName])).resolves.toHaveLength(40);
    }

    gitCommands.mockClear();
    await runCheckpoint(storageRoot, async (store) => {
      await store.deleteSession({projectRoot: repo, sessionId});
    });
    expect(gitCommands.mock.calls.filter(([args]) => args.includes("update-ref"))).toHaveLength(0);
  });

  it("keeps one repository identity across ordinary Git activity", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);

    await capture(storageRoot, repo, "first");
    // Branch switches, commits, and ref writes all touch .git metadata.
    await git(repo, ["checkout", "-b", "other"]);
    await writeFile(join(repo, "tracked.txt"), "committed on other\n");
    await git(repo, ["commit", "-am", "other"]);
    await git(repo, ["checkout", "-"]);
    await capture(storageRoot, repo, "second");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const [first, second] = await Promise.all(
      ["first", "second"].map(async (checkpointId) => JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash(checkpointId)}.json`), "utf8")))
    );

    expect(second.repositories[0].repositoryId).toBe(first.repositories[0].repositoryId);
    await expect(readdir(join(projectStorage, "repositories"))).resolves.toHaveLength(1);
  });

  it("pins the prune window in shadow repositories and leaves automatic Git maintenance enabled", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);

    await capture(storageRoot, repo, "cp-1");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const manifest = JSON.parse(await readFile(join(projectStorage, "manifests", hash(sessionId), `${hash("cp-1")}.json`), "utf8"));
    const shadowGitDir = join(projectStorage, "repositories", manifest.repositories[0].repositoryId, "git");

    // The prune window must come from the shadow repository, not the user's global config.
    await expect(gitOutput(shadowGitDir, ["config", "--local", "--get", "gc.pruneExpire"])).resolves.toBe("7.days");
    await expect(gitOutput(shadowGitDir, ["config", "--local", "--get", "gc.auto"])).rejects.toThrow();
    await expect(gitOutput(shadowGitDir, ["config", "--local", "--get", "core.fsmonitor"])).resolves.toBe("false");
  });

  it("captures staged deletions whether or not the file remains in the worktree", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeFile(join(repo, "unstaged-copy.txt"), "kept on disk\n");
    await git(repo, ["add", "unstaged-copy.txt"]);
    await git(repo, ["commit", "-m", "add second file"]);
    await capture(storageRoot, repo, "before");

    // `git rm` drops the file from the index and the worktree.
    await git(repo, ["rm", "-q", "deleted.txt"]);
    // `git rm --cached` drops it from the index only, so it becomes an untracked file on disk.
    await git(repo, ["rm", "-q", "--cached", "unstaged-copy.txt"]);
    await capture(storageRoot, repo, "after");

    await expect(stat(join(repo, "deleted.txt"))).rejects.toThrow();
    await expect(readFile(join(repo, "unstaged-copy.txt"), "utf8")).resolves.toBe("kept on disk\n");

    await restore(storageRoot, repo, "after", "before");

    // The tracked deletion is undone, and the file left on disk is untouched because both trees hold it.
    await expect(readFile(join(repo, "deleted.txt"), "utf8")).resolves.toBe("delete me\n");
    await expect(readFile(join(repo, "unstaged-copy.txt"), "utf8")).resolves.toBe("kept on disk\n");

    await restore(storageRoot, repo, "before", "after");

    await expect(stat(join(repo, "deleted.txt"))).rejects.toThrow();
    await expect(readFile(join(repo, "unstaged-copy.txt"), "utf8")).resolves.toBe("kept on disk\n");
  });

  it("keeps direct child repositories out of their parent snapshot", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await createChildRepo(repo);

    await capture(storageRoot, repo, "cp-1");

    const projectStorage = join(storageRoot, "projects", hash(await realpath(repo)));
    const manifestPath = join(projectStorage, "manifests", hash(sessionId), `${hash("cp-1")}.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.repositories.map((repository: {relativeRoot: string}) => repository.relativeRoot)).toEqual([".", "child"]);
    const parentTree = manifest.repositories.find((repository: {relativeRoot: string}) => repository.relativeRoot === ".");
    const parentGitDir = join(projectStorage, "repositories", parentTree.repositoryId, "git");
    await expect(gitOutput(parentGitDir, ["ls-tree", "-r", "--name-only", parentTree.treeId])).resolves.not.toContain("child/");
  });

  it("captures a consistent workspace when a capture runs during a restore", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeConcurrencyFixture(repo, "before");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-m", "concurrency fixture"]);
    await capture(storageRoot, repo, "before");
    await writeConcurrencyFixture(repo, "after");
    await capture(storageRoot, repo, "after");

    const results = await runCheckpoint(storageRoot, async (store) => {
      return await Promise.allSettled([
        store.restore({checkpointId: "before", force: false, fromCheckpointId: "after", projectRoot: repo, sessionId}),
        store.capture({checkpointId: "concurrent", projectRoot: repo, sessionId}),
      ]);
    });

    expect(results.map(({status}) => status)).toEqual(["fulfilled", "fulfilled"]);
    const [beforeTree, afterTree, concurrentTree] = await Promise.all(["before", "after", "concurrent"].map((checkpointId) => rootTreeId(storageRoot, repo, checkpointId)));
    // The capture either precedes or follows the restore. A torn read would
    // record a tree matching neither checkpoint.
    expect([afterTree, beforeTree]).toContain(concurrentTree);
  });

  it("serializes concurrent restores instead of interleaving worktree mutations", async () => {
    const repo = await createRepo();
    const storageRoot = mkdtempSync(join(tmpdir(), "supernova-checkpoint-storage-"));
    tempDirs.push(repo, storageRoot);
    await writeConcurrencyFixture(repo, "before");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-m", "concurrency fixture"]);
    await capture(storageRoot, repo, "before");
    await writeConcurrencyFixture(repo, "after");
    await capture(storageRoot, repo, "after");

    const results = await runCheckpoint(storageRoot, async (store) => {
      const restoreToBefore = () => store.restore({checkpointId: "before", force: false, fromCheckpointId: "after", projectRoot: repo, sessionId});
      return await Promise.allSettled([restoreToBefore(), restoreToBefore()]);
    });

    // The second restore observes the completed first restore, so its conflict
    // check rejects instead of mutating a partially restored worktree.
    expect(results.filter(({status}) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({status}) => status === "rejected")).toHaveLength(1);

    await capture(storageRoot, repo, "verification");
    await expect(rootTreeId(storageRoot, repo, "verification")).resolves.toBe(await rootTreeId(storageRoot, repo, "before"));
  });
});
