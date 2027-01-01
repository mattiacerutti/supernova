import {execFile} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp, realpath, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {promisify} from "node:util";
import type {CreateSessionPayload} from "@supernova/contracts/services/catalog/procedures";
import {afterEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {CatalogService} from "@supernova/contracts/services/catalog/services";

import {cleanupTempDirs, gate} from "@tests/support/async";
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
    const watch = await pi.server.client.get(CatalogService, {clientId: "watch"}, BACKGROUND_CONTEXT);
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

  it("Stop immediately after create rolls back the worktree without starting the first turn", async () => {
    const {pi} = await setup();
    const projectPath = await createRepo(tempDirs);
    const id = "cancel-worktree";
    const pending = pi.sessions.create({id, message: firstMessage, projectPath, workspace: {mode: "worktree", baseRef: "main"}});
    await Promise.all([expect(pending).rejects.toMatchObject({code: "SendCancelledError"}), pi.sessions.abort({sessionId: id})]);
    expect(await pi.store.find(id)).toBeUndefined();
    expect(pi.faux.state.callCount).toBe(0);
    const {stdout} = await exec("git", ["worktree", "list", "--porcelain"], {cwd: projectPath, env: gitEnv});
    expect(stdout.match(/^worktree /gm)).toHaveLength(1);
    expect((await exec("git", ["branch", "--list", "supernova/*"], {cwd: projectPath, env: gitEnv})).stdout.trim()).toBe("");
  });

  it.each([true, false])("reports a failed chat lookup as cancellation only after Stop (stopped: %s)", async (stopped) => {
    const {pi} = await setup();
    const id = "failed-chat";
    const started = gate();
    const hold = gate();
    const watch = pi.promptFiles.watch.bind(pi.promptFiles);
    const loading = vi.spyOn(pi.promptFiles, "watch").mockImplementationOnce(async (...args) => {
      started.release();
      await hold.wait;
      return watch(...args);
    });
    // Expire the server's Chord lookup without delaying the test or retrying a failed host.
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
    try {
      const result = expect(pi.sessions.create({id, message: firstMessage, projectPath: pi.defaultProjectRoot})).rejects.toMatchObject({
        code: stopped ? "SendCancelledError" : "CreateSessionError",
      });
      await started.wait;
      if (stopped) await pi.sessions.abort({sessionId: id});
      await vi.advanceTimersByTimeAsync(61_000);
      vi.useRealTimers();
      hold.release();
      await result;
      expect(await pi.store.find(id)).toBeUndefined();
      expect(existsSync(join(pi.sessionStorageRoot, id))).toBe(false);
      expect(pi.faux.state.callCount).toBe(0);
    } finally {
      hold.release();
      vi.useRealTimers();
      loading.mockRestore();
    }
  });

  it.each(["setup", "preparation"])("Stop from another tab during first-message %s rolls the empty session back", async (stage) => {
    const {pi} = await setup();
    const id = "cancel-start";
    const sessions = await pi.server.client.get(CatalogService, {clientId: "cancel"}, BACKGROUND_CONTEXT);
    const started = gate();
    const hold = gate();
    const pause = async () => {
      started.release();
      await hold.wait;
    };
    const watch = pi.promptFiles.watch.bind(pi.promptFiles);
    vi.spyOn(pi.promptFiles, "watch").mockImplementationOnce(async (...args) => {
      if (stage === "setup") await pause();
      const prompt = await watch(...args);
      if (stage === "preparation") {
        // Unlike credential checks, skill expansion only runs once the message is being prepared.
        const read = prompt.readSkill.bind(prompt);
        vi.spyOn(prompt, "readSkill").mockImplementationOnce(async (name) => {
          await pause();
          return read(name);
        });
      }
      return prompt;
    });
    const message = {...firstMessage, contentParts: [{type: "reference" as const, kind: "skill" as const, name: "test", value: "test", id: "test"}]};
    const pending = expect(sessions.create({id, message, projectPath: pi.defaultProjectRoot}, BACKGROUND_CONTEXT)).rejects.toMatchObject({code: "SendCancelledError"});
    try {
      await started.wait;
      await pi.sessions.abort({sessionId: id});
      if (stage === "setup") hold.release();
      await pending;
      expect(await pi.store.find(id)).toBeUndefined();
      expect(pi.faux.state.callCount).toBe(0);
    } finally {
      hold.release();
      sessions.release();
      vi.restoreAllMocks();
    }
  });

  it("creates an empty session when no message is given", async () => {
    const {createSession, pi} = await setup();

    await createSession({id: "empty", projectPath: "/workspace"});

    expect(await pi.chat.current("empty")).toMatchObject({entries: {items: []}});
    expect(existsSync(join(pi.sessionStorageRoot, "empty", "store.sqlite"))).toBe(true);
  });
});
