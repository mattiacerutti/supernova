import {execFile} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import type {AssistantMessage} from "@earendil-works/pi-ai";
import {afterEach, describe, expect, it, vi} from "vitest";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {gate} from "@tests/support/async";
import {createSessionWithHarness} from "@tests/support/session-harness";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import {
  assistantTexts,
  createPiTestRuntime,
  fauxAssistantMessage,
  selectedModelReference,
  selectedPiModel,
  turnContents,
  turnIds,
  undoneContents,
  waitUntil,
} from "@tests/support/test-runtime";

const execFilePromise = promisify(execFile);

async function git(cwd: string, args: readonly string[]): Promise<void> {
  await execFilePromise("git", [...args], {cwd, encoding: "utf8"});
}

async function gitOutput(cwd: string, args: readonly string[]): Promise<string> {
  const result = await execFilePromise("git", [...args], {cwd, encoding: "utf8"});
  return result.stdout.trim();
}

async function initializeGitRepository(repositoryPath: string, fileName: string, contents = "initial\n"): Promise<void> {
  await git(repositoryPath, ["init"]);
  await git(repositoryPath, ["config", "user.email", "test@example.com"]);
  await git(repositoryPath, ["config", "user.name", "Test User"]);
  await writeFile(join(repositoryPath, fileName), contents);
  await git(repositoryPath, ["add", "."]);
  await git(repositoryPath, ["commit", "-m", "initial"]);
}

async function createGitProject(): Promise<string> {
  const projectPath = mkdtempSync(join(tmpdir(), "supernova-checkpoint-navigation-"));
  await initializeGitRepository(projectPath, "file.txt");
  return projectPath;
}

async function createGitProjectWithChild(): Promise<{readonly childPath: string; readonly projectPath: string}> {
  const projectPath = await createGitProject();
  const childPath = join(projectPath, "child");
  await writeFile(join(projectPath, ".gitignore"), "child/\n");
  await git(projectPath, ["add", ".gitignore"]);
  await git(projectPath, ["commit", "-m", "ignore child repository"]);
  await mkdir(childPath);
  await initializeGitRepository(childPath, "child.txt");
  return {childPath, projectPath};
}

async function createProject(): Promise<string> {
  const projectPath = mkdtempSync(join(tmpdir(), "supernova-checkpoint-navigation-"));
  await writeFile(join(projectPath, "file.txt"), "initial\n");
  return projectPath;
}

const unavailableChildRepositoryCases = [
  {
    expectedContents: undefined,
    name: "removed",
    mutate: (childPath: string) => rm(childPath, {force: true, recursive: true}),
  },
  {
    expectedContents: "child two\n",
    name: "replaced",
    mutate: async (childPath: string) => {
      await rm(childPath, {force: true, recursive: true});
      await mkdir(childPath);
      // Matching the current checkpoint tree ensures replacement detection does not rely on a file conflict.
      await initializeGitRepository(childPath, "child.txt", "child two\n");
    },
  },
] as const;

function modelReferenceOf(session: ChatDocument): ModelReference | undefined {
  const {model, thinkingLevel} = session.agent;
  return model ? {id: model.modelId, providerId: model.provider, thinkingLevel: thinkingLevel ?? "off"} : undefined;
}

interface CommandObservation {
  readonly published: readonly ChatDocument[];
  readonly errors: readonly string[];
}

function assistantWithUsage(text: string, totalTokens: number, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    ...fauxAssistantMessage(text, {stopReason}),
    api: selectedPiModel.api,
    model: selectedPiModel.id,
    provider: selectedPiModel.provider,
    usage: {cacheRead: 0, cacheWrite: 0, cost: {cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0}, input: totalTokens, output: 0, totalTokens},
  };
}

type TestRuntime = Awaited<ReturnType<typeof createPiTestRuntime>>;

async function observeCommand(pi: TestRuntime, sessionId: string, run: () => Promise<unknown>): Promise<CommandObservation & {readonly cause: unknown}> {
  const observation = await pi.observe(sessionId);
  let cause: unknown;
  try {
    await run();
  } catch (error) {
    cause = error;
  } finally {
    observation.stop();
  }
  // Notices the command raised: those on the board at the end that were not there when it started.
  const before = new Set((observation.board[0]?.sessions[sessionId]?.notices ?? []).map((notice) => notice.id));
  const errors = (observation.board.at(-1)?.sessions[sessionId]?.notices ?? []).filter((notice) => !before.has(notice.id)).map((notice) => notice.message);
  return {cause, published: observation.versions.slice(1), errors};
}

async function runSessionCommand(input: {
  readonly pi: TestRuntime;
  readonly sessionId: string;
  readonly run: (chat: TestRuntime["chat"]) => Promise<unknown>;
}): Promise<CommandObservation & {readonly session: ChatDocument}> {
  const {cause, ...observation} = await observeCommand(input.pi, input.sessionId, async () => {
    await input.run(input.pi.chat);
    await input.pi.settled(input.sessionId);
  });
  if (cause) throw cause;
  return {...observation, session: await input.pi.chat.current(input.sessionId)};
}

async function runRejectedSessionCommand(input: {
  readonly pi: TestRuntime;
  readonly sessionId: string;
  readonly run: (chat: TestRuntime["chat"]) => Promise<unknown>;
}): Promise<CommandObservation & {readonly cause: unknown}> {
  return observeCommand(input.pi, input.sessionId, () => input.run(input.pi.chat));
}

/** A turn that changed `file`, then an undo held open after Git restored the files and before the session moved. */
async function holdRestore(pi: TestRuntime) {
  const session = await createSessionWithHarness(pi);
  const file = join(pi.defaultProjectRoot, "file");
  await git(pi.defaultProjectRoot, ["init", "-q"]);
  await writeFile(file, "original");
  pi.faux.setResponses([
    async () => {
      await writeFile(file, "changed");
      return fauxAssistantMessage("Done");
    },
  ]);
  await pi.sendMessage({message: "edit", modelReference: selectedModelReference, sessionId: session.sessionId});
  const restored = gate();
  const resume = gate();
  const restore = pi.checkpointStore.restore.bind(pi.checkpointStore);
  const restores = vi.spyOn(pi.checkpointStore, "restore").mockImplementationOnce(async (input) => {
    await restore(input);
    restored.release();
    await resume.wait;
  });
  return {...session, file, restored, resume, restores};
}

describe("checkpoint navigation", () => {
  const runtimes: Array<{unregister: () => Promise<void>}> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()?.unregister();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, {force: true, recursive: true});
  });

  it("reverts directly before a selected turn and restores selected and later file changes", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "three\n");
        return fauxAssistantMessage("three");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    const secondEvents = await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "three", modelReference: selectedModelReference, sessionId: info.id});
    const secondTurnId = turnIds(secondEvents.session).at(-1)!;

    const revertEvents = await runSessionCommand({
      pi,
      sessionId: info.id,
      run: (chat) => chat.revertToMessage({sessionId: info.id, turnId: secondTurnId}),
    });

    expect(turnContents(revertEvents.session).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
  });

  it("preserves manual file changes made between turns when undoing the later turn", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        await writeFile(join(projectPath, "agent-two.txt"), "agent two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await writeFile(join(projectPath, "manual.txt"), "manual between turns\n");
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    expect(undoEvents.errors).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
    await expect(readFile(join(projectPath, "manual.txt"), "utf8")).resolves.toBe("manual between turns\n");
    await expect(readFile(join(projectPath, "agent-two.txt"), "utf8")).rejects.toThrow();
  });

  it("keeps checkpoint navigation revisions monotonic after a manual abort", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    const secondEvents = await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    const secondTurnId = turnIds(secondEvents.session).at(-1)!;

    let providerSignal: AbortSignal | undefined;
    let releaseProvider: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      pi.faux.setResponses([
        async (_context, options) => {
          providerSignal = options?.signal;
          resolve();
          await new Promise<void>((release) => {
            releaseProvider = release;
          });
          return fauxAssistantMessage("three");
        },
      ]);
    });
    const observation = await pi.observe(info.id);

    try {
      await pi.chat.sendMessage({contentParts: [{text: "three", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
      await providerStarted;
      await waitUntil(() => {
        if (!observation.versions.some((version) => version.live.run !== undefined)) throw new Error("Session agent did not start.");
      });

      const abortRun = pi.sessions.abort({sessionId: info.id});
      await waitUntil(() => {
        if (!providerSignal?.aborted) throw new Error("Provider request was not aborted.");
      });
      releaseProvider?.();
      await abortRun;
      await pi.settled(info.id);

      const deliveredBeforeRevert = observation.versions.length;

      await pi.chat.revertToMessage({sessionId: info.id, turnId: secondTurnId});
      // The revert moves to another conversation, whose view attaches after the reply; it reaches observers as a new value.
      await waitUntil(() => expect(observation.versions.length).toBeGreaterThan(deliveredBeforeRevert));
      await waitUntil(async () => expect(observation.versions.at(-1)).toEqual(await pi.sessions.get({sessionId: info.id})));
      const session = await pi.sessions.get({sessionId: info.id});
      expect(observation.versions.at(-1)).toEqual(session);
      expect(turnContents(session).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
      expect(undoneContents(session).map((parts) => parts[0])).toEqual([
        {text: "two", type: "text"},
        {text: "three", type: "text"},
      ]);
    } finally {
      releaseProvider?.();
      observation.stop();
    }
  });

  it("undoes and redoes one checkpoint while restoring files in both directions", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    expect(turnContents(undoEvents.session).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
    expect(undoneContents(undoEvents.session).map((parts) => parts[0])).toEqual([{text: "two", type: "text"}]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");

    const redoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});
    expect(redoEvents.errors).toEqual([]);
    expect(turnContents(redoEvents.session).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "two", type: "text"},
    ]);
    expect(redoEvents.session.undone.items).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");
  });

  it("undoes and redoes sibling repositories in a non-Git workspace without touching loose root files", async () => {
    const projectPath = mkdtempSync(join(tmpdir(), "supernova-checkpoint-workspace-"));
    const firstRepository = join(projectPath, "first");
    const secondRepository = join(projectPath, "second");
    tempDirs.push(projectPath);
    await mkdir(firstRepository);
    await mkdir(secondRepository);
    await initializeGitRepository(firstRepository, "first.txt");
    await initializeGitRepository(secondRepository, "second.txt");
    await writeFile(join(projectPath, "loose.txt"), "initial loose\n");

    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(firstRepository, "first.txt"), "first one\n");
        await writeFile(join(secondRepository, "second.txt"), "second one\n");
        await writeFile(join(projectPath, "loose.txt"), "loose one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(firstRepository, "first.txt"), "first two\n");
        await writeFile(join(secondRepository, "second.txt"), "second two\n");
        await writeFile(join(projectPath, "loose.txt"), "loose two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    expect(undoEvents.errors).toEqual([]);
    await expect(readFile(join(firstRepository, "first.txt"), "utf8")).resolves.toBe("first one\n");
    await expect(readFile(join(secondRepository, "second.txt"), "utf8")).resolves.toBe("second one\n");
    await expect(readFile(join(projectPath, "loose.txt"), "utf8")).resolves.toBe("loose two\n");

    const redoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});

    expect(redoEvents.errors).toEqual([]);
    await expect(readFile(join(firstRepository, "first.txt"), "utf8")).resolves.toBe("first two\n");
    await expect(readFile(join(secondRepository, "second.txt"), "utf8")).resolves.toBe("second two\n");
    await expect(readFile(join(projectPath, "loose.txt"), "utf8")).resolves.toBe("loose two\n");
  });

  it("rejects multi-repository undo before mutating any repository or session state when a child has conflicting changes", async () => {
    const {childPath, projectPath} = await createGitProjectWithChild();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "root one\n");
        await writeFile(join(childPath, "child.txt"), "child one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "root two\n");
        await writeFile(join(childPath, "child.txt"), "child two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await writeFile(join(childPath, "child.txt"), "manual conflict\n");

    const {cause, errors, published} = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    const loaded = await pi.sessions.get({sessionId: info.id});

    expect(cause).toMatchObject({code: "CheckpointConflictError", message: "Restoring this checkpoint would discard changes made after it."});
    expect(errors).toEqual([]);
    expect(published).toEqual([]);
    expect(turnContents(loaded).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "two", type: "text"},
    ]);
    expect(loaded.undone.items).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("root two\n");
    await expect(readFile(join(childPath, "child.txt"), "utf8")).resolves.toBe("manual conflict\n");
  });

  it("discards conflicting manual changes when undo is forced", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await writeFile(join(projectPath, "file.txt"), "manual conflict\n");

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({force: true, sessionId: info.id})});

    expect(undoEvents.errors).toEqual([]);
    expect(turnContents(undoEvents.session).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
  });

  it("preserves a direct child repository created during a turn when undoing and redoing its parent changes", async () => {
    const projectPath = await createGitProject();
    const childPath = join(projectPath, "child");
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        await mkdir(childPath);
        await git(childPath, ["init"]);
        await git(childPath, ["config", "user.email", "test@example.com"]);
        await git(childPath, ["config", "user.name", "Test User"]);
        await writeFile(join(childPath, "child.txt"), "created by turn\n");
        await git(childPath, ["add", "."]);
        await git(childPath, ["commit", "-m", "created by turn"]);
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    const childHead = await gitOutput(childPath, ["rev-parse", "HEAD"]);

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    expect(undoEvents.errors).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
    await expect(readFile(join(childPath, "child.txt"), "utf8")).resolves.toBe("created by turn\n");
    await expect(gitOutput(childPath, ["rev-parse", "HEAD"])).resolves.toBe(childHead);

    await writeFile(join(childPath, "child.txt"), "manual after undo\n");
    const rejectedRedo = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});
    expect(rejectedRedo.cause).toMatchObject({message: "Failed to restore workspace checkpoint."});
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
    await expect(readFile(join(childPath, "child.txt"), "utf8")).resolves.toBe("manual after undo\n");

    await writeFile(join(childPath, "child.txt"), "created by turn\n");
    const redoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});

    expect(redoEvents.errors).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");
    await expect(readFile(join(childPath, "child.txt"), "utf8")).resolves.toBe("created by turn\n");
    await expect(gitOutput(childPath, ["rev-parse", "HEAD"])).resolves.toBe(childHead);
  });

  it.each(unavailableChildRepositoryCases)(
    "rejects undo without partially restoring the parent when a checkpoint child repository is $name",
    async ({expectedContents, mutate}) => {
      const {childPath, projectPath} = await createGitProjectWithChild();
      tempDirs.push(projectPath);
      const pi = await createPiTestRuntime();
      runtimes.push(pi);
      const {info} = await pi.createSession(projectPath);
      pi.faux.setResponses([
        async () => {
          await writeFile(join(projectPath, "file.txt"), "root one\n");
          await writeFile(join(childPath, "child.txt"), "child one\n");
          return fauxAssistantMessage("one");
        },
        async () => {
          await writeFile(join(projectPath, "file.txt"), "root two\n");
          await writeFile(join(childPath, "child.txt"), "child two\n");
          return fauxAssistantMessage("two");
        },
      ]);

      await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
      await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
      await mutate(childPath);

      const {cause, errors, published} = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
      const loaded = await pi.sessions.get({sessionId: info.id});

      expect(cause).toMatchObject({message: "Failed to restore workspace checkpoint."});
      expect(errors).toEqual([]);
      expect(published).toEqual([]);
      expect(turnContents(loaded)).toHaveLength(2);
      expect(loaded.undone.items).toEqual([]);
      await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("root two\n");
      if (expectedContents === undefined) await expect(readFile(join(childPath, "child.txt"), "utf8")).rejects.toThrow();
      else await expect(readFile(join(childPath, "child.txt"), "utf8")).resolves.toBe(expectedContents);
    }
  );

  it("refuses commands until after-capture finishes, then restores the changed files on undo", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    let releaseCapture!: () => void;
    const captureReleased = new Promise<void>((resolve) => (releaseCapture = resolve));
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture")
      .mockImplementationOnce(capture)
      .mockImplementationOnce(async (input) => {
        await captureReleased;
        await capture(input);
      });
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "changed\n");
        return fauxAssistantMessage("changed");
      },
    ]);
    const observation = await pi.observe(info.id);

    await pi.chat.sendMessage({contentParts: [{text: "change", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    try {
      await waitUntil(() => expect(observation.versions.at(-1)?.capturing).toBe("after"));
      expect(assistantTexts(observation.versions.at(-1)!)).toContain("changed");
      await expect(pi.chat.undoCheckpoint({sessionId: info.id})).rejects.toThrow("Session already has active work.");
      await expect(pi.chat.compact({sessionId: info.id, modelReference: selectedModelReference})).rejects.toThrow("Session already has active work.");
      await expect(pi.chat.sendMessage({sessionId: info.id, contentParts: [], modelReference: selectedModelReference})).rejects.toThrow("Session already has active work.");
      const start = observation.board.findIndex((value) => value.sessions[info.id]?.activity === "running");
      expect(start).toBeGreaterThanOrEqual(0);
      expect(observation.board.slice(start).every((value) => value.sessions[info.id]?.activity === "running")).toBe(true);
    } finally {
      releaseCapture();
      observation.stop();
    }
    await pi.settled(info.id);
    await pi.chat.undoCheckpoint({sessionId: info.id});

    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("initial\n");
    expect(turnContents(await pi.chat.current(info.id))).toEqual([]);
  });

  it("reverts forward to selected undone turns", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "three\n");
        return fauxAssistantMessage("three");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    const secondEvents = await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    const thirdEvents = await pi.sendMessage({message: "three", modelReference: selectedModelReference, sessionId: info.id});
    const secondTurnId = turnIds(secondEvents.session).at(-1)!;
    const thirdTurnId = turnIds(thirdEvents.session).at(-1)!;

    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    const restoreSecondEvents = await runSessionCommand({
      pi,
      sessionId: info.id,
      run: (chat) => chat.revertToMessage({sessionId: info.id, turnId: secondTurnId}),
    });

    expect(turnContents(restoreSecondEvents.session).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "two", type: "text"},
    ]);
    expect(undoneContents(restoreSecondEvents.session).map((parts) => parts[0])).toEqual([{text: "three", type: "text"}]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");

    const restoreThirdEvents = await runSessionCommand({
      pi,
      sessionId: info.id,
      run: (chat) => chat.revertToMessage({sessionId: info.id, turnId: thirdTurnId}),
    });

    expect(turnContents(restoreThirdEvents.session).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "two", type: "text"},
      {text: "three", type: "text"},
    ]);
    expect(restoreThirdEvents.session.undone.items).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("three\n");
  });

  it("publishes the restored checkpoint model when reverting backward and forward", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    const highModel = selectedModelReference;
    const offModel = {...selectedModelReference, thinkingLevel: "off"};
    pi.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    const firstEvents = await pi.sendMessage({message: "one", modelReference: highModel, sessionId: info.id});
    const secondEvents = await pi.sendMessage({message: "two", modelReference: offModel, sessionId: info.id});
    const firstTurnId = turnIds(firstEvents.session).at(-1)!;
    const secondTurnId = turnIds(secondEvents.session).at(-1)!;

    const revertFirstEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.revertToMessage({sessionId: info.id, turnId: firstTurnId})});
    expect(modelReferenceOf(revertFirstEvents.session)).toEqual(highModel);

    const restoreSecondEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.revertToMessage({sessionId: info.id, turnId: secondTurnId})});
    expect(modelReferenceOf(restoreSecondEvents.session)).toEqual(offModel);
  });

  it("keeps valid post-compaction usage when navigating to an aborted turn", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    await pi.appendConversation(info.id, {requestText: "Older request", assistantText: "Older response."});
    await pi.appendConversation(info.id, {requestText: "x".repeat(selectedPiModel.contextWindow * 4), assistantText: "Large response."});
    pi.faux.setResponses([fauxAssistantMessage("Compacted summary.")]);

    await runSessionCommand({
      pi,
      sessionId: info.id,
      run: (chat) => chat.compact({modelReference: selectedModelReference, sessionId: info.id}),
    });

    pi.faux.setResponses([assistantWithUsage("Valid response.", 25_000), assistantWithUsage("Aborted response.", 0, "aborted")]);
    const validEvents = await pi.sendMessage({message: "valid", modelReference: selectedModelReference, sessionId: info.id});
    const abortedEvents = await pi.sendMessage({message: "abort", modelReference: selectedModelReference, sessionId: info.id});
    const validContext = validEvents.session.context.usedTokens;
    const abortedContext = abortedEvents.session.context.usedTokens;

    if (validContext === null || validContext === undefined || abortedContext === null || abortedContext === undefined) {
      throw new Error("Expected checkpoint snapshots to retain measurable context usage.");
    }
    expect(validContext).toBeGreaterThan(0);
    expect(abortedContext).toBeGreaterThan(validContext);

    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    const redoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});

    expect(redoEvents.session.context.usedTokens).toBe(abortedContext);
  });

  it("rebuilds provider context from the visible branch after undo", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    let providerUserTexts: string[] | undefined;
    pi.faux.setResponses([
      fauxAssistantMessage("one"),
      fauxAssistantMessage("two"),
      (context) => {
        providerUserTexts = context.messages
          .filter((message) => message.role === "user")
          .flatMap((message) => {
            if (typeof message.content === "string") return [message.content];
            return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
          });
        return fauxAssistantMessage("branch");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    const branchEvents = await pi.sendMessage({message: "branch", modelReference: selectedModelReference, sessionId: info.id});

    expect(providerUserTexts).toEqual(["one", "branch"]);
    expect(turnContents(branchEvents.session).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "branch", type: "text"},
    ]);
  });

  it("clears redo turns as soon as a replacement message is accepted", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    let releaseProvider: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      pi.faux.setResponses([
        async () => {
          resolve();
          await new Promise<void>((release) => {
            releaseProvider = release;
          });
          return fauxAssistantMessage("branch");
        },
      ]);
    });

    await pi.chat.sendMessage({contentParts: [{text: "branch", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    await providerStarted;

    try {
      const loadedWhileStreaming = await pi.sessions.get({sessionId: info.id});

      expect(loadedWhileStreaming.undone.items).toEqual([]);
    } finally {
      releaseProvider?.();
    }

    await waitUntil(async () => {
      const loaded = await pi.sessions.get({sessionId: info.id});
      expect(turnContents(loaded).map((parts) => parts[0])).toEqual([
        {text: "one", type: "text"},
        {text: "branch", type: "text"},
      ]);
      expect(loaded.undone.items).toEqual([]);
    });
  });

  it("does not redo after a new branch diverges from an undone checkpoint", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "branch\n");
        return fauxAssistantMessage("branch");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
    await pi.sendMessage({message: "branch", modelReference: selectedModelReference, sessionId: info.id});

    const {cause, errors: redoErrors} = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});

    expect(cause).toMatchObject({message: "No checkpoint is available to redo."});
    expect(redoErrors).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("branch\n");
  });

  it("loads the persisted checkpoint cursor after refresh", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});
    await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    const loaded = await pi.sessions.get({sessionId: info.id});

    expect(turnContents(loaded).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
    expect(undoneContents(loaded).map((parts) => parts[0])).toEqual([{text: "two", type: "text"}]);
  });

  it("undoes and redoes chat turns without restoring files outside a git repository", async () => {
    const projectPath = await createProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
    ]);

    await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: info.id});

    const undoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});

    expect(undoEvents.errors).toEqual([]);
    expect(turnContents(undoEvents.session).map((parts) => parts[0])).toEqual([{text: "one", type: "text"}]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");

    const redoEvents = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.redoCheckpoint({sessionId: info.id})});

    expect(redoEvents.errors).toEqual([]);
    expect(turnContents(redoEvents.session).map((parts) => parts[0])).toEqual([
      {text: "one", type: "text"},
      {text: "two", type: "text"},
    ]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");
  });

  it.each([
    {name: "direct revert", rewindFirst: false, removeRepository: false},
    {name: "conversation-only undo followed by revert", rewindFirst: true, removeRepository: false},
    {name: "missing repository on forced retry", rewindFirst: false, removeRepository: true},
  ])("handles an older captured turn after disabled capture: $name", async ({rewindFirst, removeRepository}) => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        await writeFile(join(projectPath, "later.txt"), "uncaptured\n");
        return fauxAssistantMessage("two");
      },
    ]);
    const firstEvents = await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: info.id});
    await runSessionCommand({
      pi,
      sessionId: info.id,
      run: (deps) => deps.sendMessage({captureCheckpoints: false, contentParts: [{type: "text", text: "two"}], modelReference: selectedModelReference, sessionId: info.id}),
    });
    if (rewindFirst) {
      await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.undoCheckpoint({sessionId: info.id})});
      await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");
    }
    const turnId = turnIds(firstEvents.session)[0]!;
    const turnsBefore = turnContents(await pi.sessions.get({sessionId: info.id}));
    const rejected = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.revertToMessage({sessionId: info.id, turnId})});
    expect(rejected.cause).toMatchObject({code: "CheckpointUncapturedError"});
    expect(rejected.published).toEqual([]);
    expect(turnContents(await pi.sessions.get({sessionId: info.id}))).toEqual(turnsBefore);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");

    if (removeRepository) {
      await rm(join(projectPath, ".git"), {recursive: true, force: true});
      const failed = await runRejectedSessionCommand({pi, sessionId: info.id, run: (chat) => chat.revertToMessage({force: true, sessionId: info.id, turnId})});
      expect(failed.cause).toMatchObject({message: "Failed to restore workspace checkpoint."});
      expect(failed.published).toEqual([]);
      expect(turnContents(await pi.sessions.get({sessionId: info.id}))).toEqual(turnsBefore);
      await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("two\n");
      await expect(readFile(join(projectPath, "later.txt"), "utf8")).resolves.toBe("uncaptured\n");
      return;
    }

    const restored = await runSessionCommand({pi, sessionId: info.id, run: (chat) => chat.revertToMessage({force: true, sessionId: info.id, turnId})});
    expect(turnContents(restored.session)).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("initial\n");
    await expect(readFile(join(projectPath, "later.txt"), "utf8")).rejects.toThrow();
  });

  it("rejects undoing a turn a fork carried over from its source session", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const source = await pi.sessions.create({id: crypto.randomUUID(), projectPath});
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "one\n");
        return fauxAssistantMessage("one");
      },
      async () => {
        await writeFile(join(projectPath, "file.txt"), "two\n");
        return fauxAssistantMessage("two");
      },
    ]);
    const firstEvents = await pi.sendMessage({message: "one", modelReference: selectedModelReference, sessionId: source.id});
    const firstTurnId = turnIds(firstEvents.session).at(-1)!;

    const fork = await pi.sessions.fork({sessionId: source.id, turnId: firstTurnId});
    const forked = await pi.sessions.get({sessionId: fork.id});
    const copiedTurnId = turnIds(forked).at(-1);
    expect(forked.lastCopiedTurnId).toBe(copiedTurnId);
    const undo = await runRejectedSessionCommand({pi, sessionId: fork.id, run: (chat) => chat.undoCheckpoint({sessionId: fork.id})});

    expect(undo.cause).toMatchObject({code: "CheckpointInheritedError"});
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");

    // The fork's own turn keeps its snapshot, so undoing it still restores files.
    const ownTurn = await pi.sendMessage({message: "two", modelReference: selectedModelReference, sessionId: fork.id});
    expect(ownTurn.session.lastCopiedTurnId).toBe(copiedTurnId);
    const undoOwnTurn = await runSessionCommand({pi, sessionId: fork.id, run: (chat) => chat.undoCheckpoint({sessionId: fork.id})});

    expect(undoOwnTurn.errors).toEqual([]);
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("one\n");
    // Undone, the fork's own turn leaves the copied history ending where it did.
    expect(turnIds(undoOwnTurn.session)).toEqual([copiedTurnId]);
    expect(undoOwnTurn.session.lastCopiedTurnId).toBe(copiedTurnId);
  });

  it("rejects other commands through the conversation switch, even if Stop arrives after Git", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {sessionId, file, restored, resume} = await holdRestore(pi);
    const undo = pi.chat.undoCheckpoint({sessionId});
    await restored.wait;
    try {
      expect(await readFile(file, "utf8")).toBe("original");
      await pi.sessions.abort({sessionId});
      const commands = [
        pi.chat.sendMessage({sessionId, contentParts: [{type: "text", text: "racing"}], modelReference: selectedModelReference}),
        pi.chat.compact({sessionId, modelReference: selectedModelReference}),
        pi.chat.undoCheckpoint({sessionId}),
      ];
      await Promise.all(commands.map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
      const previous = await pi.chat.current(sessionId);
      expect(previous.agent.thinkingLevel).toBe(selectedModelReference.thinkingLevel);
      expect(turnContents(previous)).toHaveLength(1);
    } finally {
      resume.release();
      await undo;
    }
    expect(undoneContents(await pi.chat.current(sessionId))).toHaveLength(1);
    await pi.chat.redoCheckpoint({sessionId});
    expect(await readFile(file, "utf8")).toBe("changed");
  });

  it("never repeats a forced restore after a restart between Git and the conversation switch", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {sessionId, harness, file, restored, resume, restores} = await holdRestore(pi);
    await writeFile(file, "manual before force");
    const pending = expect(pi.chat.undoCheckpoint({sessionId, force: true})).rejects.toThrow();
    await restored.wait;
    const closing = harness.close(ctx);
    resume.release();
    await Promise.all([pending, closing]);
    await pi.chat.stop(sessionId);
    await writeFile(file, "manual after interruption");
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(1);
    await waitUntil(() => expect(pi.lastError(sessionId)).toContain("Workspace restoration was interrupted"));
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    // Counted, not inferred from files: a repeated restore would rewrite the same contents.
    expect(restores).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe("manual after interruption");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    expect(await readFile(file, "utf8")).toBe("original");
  });

  it("archive lets a running undo finish before it deletes the session's checkpoints", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {sessionId, harness, file, restored, resume} = await holdRestore(pi);
    // Archive's wait for the restore is the second wait on its task, whichever of the two starts first.
    const waiting = gate();
    const waitForTask = harness.waitForTask.bind(harness);
    vi.spyOn(harness, "waitForTask").mockImplementation((...args) => {
      if (vi.mocked(harness.waitForTask).mock.calls.length === 2) waiting.release();
      return waitForTask(...args);
    });
    // The usual test command reads the conversation again after the reply, but archive prevents reopening it.
    const chat = expectGranted(await pi.server.client.get(ChatService, {sessionId}, ctx), "owner");
    const undo = chat.undoCheckpoint({}, ctx);
    await restored.wait;
    const events: string[] = [];
    const deleteSession = pi.checkpointStore.deleteSession.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "deleteSession").mockImplementation(async (input) => {
      events.push("checkpoints deleted");
      await deleteSession(input);
    });
    const archive = pi.operations.archive({sessionId, projectPath: pi.defaultProjectRoot});
    try {
      await waiting.wait;
      events.push("restore resumed");
      resume.release();
      await Promise.all([undo, archive]);
    } finally {
      resume.release();
      chat.release();
    }
    expect(events).toEqual(["restore resumed", "checkpoints deleted"]);
    expect(await readFile(file, "utf8")).toBe("original");
  });
});
