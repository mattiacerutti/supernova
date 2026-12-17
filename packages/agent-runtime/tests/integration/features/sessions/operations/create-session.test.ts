import {execFile} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp, realpath, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {promisify} from "node:util";
import type {CreateSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import {afterEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {CleanupService, SessionStatusService} from "@supernova/contracts/services/sessions/services";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {cleanupTempDirs} from "@tests/support/async";
import {assistantTexts, createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents} from "@tests/support/test-runtime";

const firstMessage = {contentParts: [{text: "Hi", type: "text" as const}], modelReference: selectedModelReference};

const exec = promisify(execFile);
const gitEnv = {...process.env, GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "a@x"};

async function createRepo(tempDirs: string[]): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "supernova-workflow-repo-"));
  tempDirs.push(repo);
  await exec("git", ["init", "-q", "-b", "main"], {cwd: repo, env: gitEnv});
  await writeFile(join(repo, "a.txt"), "a\n");
  await exec("git", ["add", "-A"], {cwd: repo, env: gitEnv});
  await exec("git", ["commit", "-q", "-m", "first"], {cwd: repo, env: gitEnv});
  return realpath(repo);
}

describe("creating a session with its first turn", () => {
  const runtimes: Array<{unregister: () => Promise<void>}> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (runtimes.length > 0) await runtimes.pop()?.unregister();
    cleanupTempDirs(tempDirs);
  });

  /** Exercises the plain operation over real storage, Git and session execution. */
  async function setup() {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const createSession = (payload: CreateSessionPayload) => pi.operations.create(payload);
    return {createSession, pi};
  }

  it("creates the session and starts its first turn in one call", async () => {
    const {createSession, pi} = await setup();
    pi.faux.setResponses([fauxAssistantMessage("Hello!")]);

    await createSession({id: "first-send", message: firstMessage, projectPath: "/workspace"});

    // The first turn is placed before creation returns.
    expect(turnContents(await pi.chat.current("first-send"))).toEqual([firstMessage.contentParts]);
    await pi.settled("first-send");
    expect(assistantTexts(await pi.sessions.get({sessionId: "first-send"}))).toEqual(["Hello!"]);
  });

  it("removes the session again when its first turn cannot start", async () => {
    const {createSession, pi} = await setup();
    const unknownModel = {...selectedModelReference, id: "missing-model"};

    await expect(createSession({id: "doomed", message: {...firstMessage, modelReference: unknownModel}, projectPath: "/workspace"})).rejects.toMatchObject({
      code: "CreateSessionError",
    });

    expect(await pi.store.find("doomed")).toBeUndefined();
    expect(existsSync(join(pi.sessionStorageRoot, "doomed"))).toBe(false);
  });

  it("creates the session in a new worktree, reporting the setup step before the first turn", async () => {
    const {createSession, pi} = await setup();
    const repo = await createRepo(tempDirs);
    pi.faux.setResponses([fauxAssistantMessage("Hello!")]);

    const setupSteps: Array<string | null> = [];
    const watch = expectGranted(await pi.server.client.get(SessionStatusService, {}, BACKGROUND_CONTEXT), "owner");
    const watching = await watch.statuses.watch(BACKGROUND_CONTEXT);
    watching.start(async (call) => {
      if (call.kind !== "value") return;
      // An idle session without a step leaves status: no entry is no step.
      const step = call.value.sessions["in-worktree"]?.setupStep ?? null;
      if (step !== (setupSteps.at(-1) ?? null)) setupSteps.push(step);
    });
    try {
      await createSession({id: "in-worktree", message: firstMessage, projectPath: repo, workspace: {baseRef: "main", mode: "worktree"}});
      await pi.settled("in-worktree");
    } finally {
      await watching.stop();
      watch.release();
    }

    const record = await pi.sessions.record({sessionId: "in-worktree"});
    expect(record).toMatchObject({projectPath: repo.split(sep).join("/"), title: "Generated title", worktree: {branch: expect.stringMatching(/^supernova\/[a-z]+-[a-z]+$/)}});
    const worktreePath = record?.worktree?.path;
    expect(worktreePath && existsSync(join(worktreePath, "a.txt"))).toBe(true);
    expect((await pi.store.find("in-worktree"))?.worktree?.path).toBe(worktreePath);
    // Shown while the worktree is set up, cleared before the first turn.
    expect(setupSteps).toEqual(["worktree", null]);
  });

  it("preserves an archived fork's checkout, then removes the dirty worktree and local branch with the last chat", async () => {
    const {createSession, pi} = await setup();
    const projectPath = await createRepo(tempDirs);
    const id = "shared-checkout";
    await createSession({id, projectPath, workspace: {baseRef: "main", mode: "worktree"}});
    await pi.appendConversation(id);
    const turnId = String((await pi.chat.current(id)).entries.items[0]!.id);
    const fork = await pi.sessions.fork({sessionId: id, turnId});
    const worktree = fork.worktree!;
    await pi.operations.archive({sessionId: fork.id, projectPath});
    expect((await pi.operations.delete(id, false, true)).warning).toContain("another chat");
    expect(existsSync(worktree.path)).toBe(true);
    await writeFile(join(worktree.path, "dirty.txt"), "uncommitted");
    expect(await pi.operations.delete(fork.id, true, true)).toEqual({});
    expect(existsSync(worktree.path)).toBe(false);
    expect((await exec("git", ["branch", "--list", worktree.branch], {cwd: projectPath})).stdout).toBe("");
    expect(existsSync(join(projectPath, "a.txt"))).toBe(true);
  });

  it("automatic deletion removes an opted-in worktree with ignored files and an unpushed commit", async () => {
    const {createSession, pi} = await setup();
    const projectPath = await createRepo(tempDirs);
    const id = "automatic";
    await createSession({id, projectPath, workspace: {baseRef: "main", mode: "worktree"}});
    const worktree = (await pi.store.find(id))!.worktree!;
    const cwd = worktree.path;
    await writeFile(join(cwd, ".gitignore"), "ignored.txt\n");
    await writeFile(join(cwd, "ignored.txt"), "local");
    await exec("git", ["add", ".gitignore"], {cwd, env: gitEnv});
    await exec("git", ["commit", "-m", "unpublished"], {cwd, env: gitEnv});
    await pi.operations.archive({sessionId: id, projectPath});
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    const cleanup = await pi.server.client.get(CleanupService, {}, BACKGROUND_CONTEXT);
    try {
      const impact = await cleanup.preview(
        {revision: 0, policy: {autoArchiveAfterDays: null, autoDeleteAfterDays: 7, autoDeleteFrom: "archived", autoDeleteWorktrees: true}},
        BACKGROUND_CONTEXT
      );
      expect(impact).toMatchObject({worktrees: 1, deletions: 1, destructive: true});
      expect(existsSync(cwd)).toBe(true);
      await cleanup.confirm({token: impact.token}, BACKGROUND_CONTEXT);
    } finally {
      cleanup.release();
    }
    expect(await pi.store.find(id)).toBeUndefined();
    expect(existsSync(cwd)).toBe(false);
    expect((await exec("git", ["branch", "--list", worktree.branch], {cwd: projectPath})).stdout).toBe("");
  });

  it("deletes the chat but not a checkout that switched branches", async () => {
    const {createSession, pi} = await setup();
    const projectPath = await createRepo(tempDirs);
    const id = "switched";
    await createSession({id, projectPath, workspace: {baseRef: "main", mode: "worktree"}});
    const worktree = (await pi.store.find(id))!.worktree!;
    await exec("git", ["switch", "-c", "personal"], {cwd: worktree.path});
    expect((await pi.operations.delete(id, false, true)).warning).toBeDefined();
    expect(await pi.store.find(id)).toBeUndefined();
    expect(existsSync(worktree.path)).toBe(true);
    expect((await exec("git", ["branch", "--list", worktree.branch], {cwd: projectPath})).stdout).toContain(worktree.branch);
  });

  it("removes the worktree and its branch again when the first turn cannot start", async () => {
    const {createSession, pi} = await setup();
    const repo = await createRepo(tempDirs);
    const unknownModel = {...selectedModelReference, id: "missing-model"};

    await expect(
      createSession({id: "doomed-worktree", message: {...firstMessage, modelReference: unknownModel}, projectPath: repo, workspace: {baseRef: "main", mode: "worktree"}})
    ).rejects.toMatchObject({code: "CreateSessionError"});

    expect(await pi.store.find("doomed-worktree")).toBeUndefined();
    const {stdout} = await exec("git", ["worktree", "list", "--porcelain"], {cwd: repo, env: gitEnv});
    expect(stdout.split("\n").filter((line) => line.startsWith("worktree "))).toHaveLength(1);
    expect((await exec("git", ["branch", "--list", "supernova/*"], {cwd: repo, env: gitEnv})).stdout.trim()).toBe("");
  });

  it("creates an empty session when no message is given", async () => {
    const {createSession, pi} = await setup();

    await createSession({id: "empty", projectPath: "/workspace"});

    expect(await pi.chat.current("empty")).toMatchObject({id: "empty", entries: {items: []}});
    expect(existsSync(join(pi.sessionStorageRoot, "empty", "store.sqlite"))).toBe(true);
  });
});
