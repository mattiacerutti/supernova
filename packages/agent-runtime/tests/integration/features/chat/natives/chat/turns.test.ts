import {execFile} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {readFile, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {promisify} from "node:util";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import type {Harness} from "@earendil-works/pi-durable";
import {defineExtension, defineTask, GenerationTask, hook, hookTask} from "@earendil-works/pi-durable";
import {TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/active-work";
import type {TurnTask} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {afterEach, describe, expect, it, vi} from "vitest";
import {cleanupTempDirs, gate} from "@tests/support/async";
import {oldSessionFile, writeOldCatalog} from "@tests/support/old-layout";
import {OldSessionFile} from "@tests/support/old-session-file";
import {createSessionWithHarness} from "@tests/support/session-harness";
import {
  assistantTexts,
  createPiTestRuntime,
  fauxAssistantMessage,
  selectedModelReference,
  selectedPiModel,
  turnContents,
  undoneContents,
  waitUntil,
} from "@tests/support/test-runtime";

const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];
const dirs: string[] = [];

async function openSession() {
  const pi = await createPiTestRuntime();
  runtimes.push(pi);
  const session = await createSessionWithHarness(pi);
  const send = (text: string) => pi.chat.sendMessage({sessionId: session.sessionId, contentParts: [{type: "text", text}], modelReference: selectedModelReference});
  return {pi, ...session, send};
}

// Stop marks the turn first. Releasing a held capture before then lets the turn place its message.
async function waitForStop(harness: Harness) {
  await waitUntil(async () => expect((await harness.inspect(ctx)).tasks.some(({record}) => record.kind === TURN_TASK && record.abortRequested)).toBe(true));
}

async function gitProject(pi: {readonly defaultProjectRoot: string}) {
  const file = join(pi.defaultProjectRoot, "file");
  await promisify(execFile)("git", ["init", "-q", pi.defaultProjectRoot]);
  await writeFile(file, "original");
  return file;
}

describe("durable turns", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    while (runtimes.length) await runtimes.pop()!.unregister();
    cleanupTempDirs(dirs);
  });

  it("Stop during the before checkpoint keeps redo and rejects other commands until then", async () => {
    const {pi, sessionId, harness, send} = await openSession();
    await pi.appendConversation(sessionId);
    await pi.chat.undoCheckpoint({sessionId});
    const started = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture").mockImplementationOnce(async (input) => {
      started.release();
      await resume.wait;
      await capture(input);
    });
    const cancelled = expect(send("replacement")).rejects.toMatchObject({code: "SendCancelledError"});
    await started.wait;
    try {
      await waitUntil(async () => expect((await pi.chat.current(sessionId)).capturing).toBe("before"));
      await expect(send("racing")).rejects.toThrow("Session already has active work.");
      await expect(pi.chat.redoCheckpoint({sessionId})).rejects.toThrow("Session already has active work.");
      const stopped = pi.sessions.abort({sessionId});
      await waitForStop(harness);
      resume.release();
      await Promise.all([cancelled, stopped]);
    } finally {
      resume.release();
    }
    const document = await pi.chat.current(sessionId);
    expect(turnContents(document)).toEqual([]);
    expect(undoneContents(document)).toHaveLength(1);
    expect(pi.faux.state.callCount).toBe(1);
    await pi.chat.redoCheckpoint({sessionId});
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(1);
  });

  it("after a restart during the before checkpoint, sends the message as prepared, once, and undo restores the files", async () => {
    const skill = {
      baseDir: "/skills/demo",
      description: "demo skill",
      disableModelInvocation: false,
      filePath: "/skills/demo/SKILL.md",
      name: "demo",
      sourceInfo: {origin: "top-level" as const, path: "/skills/demo/SKILL.md", scope: "project" as const, source: "test"},
    };
    const skillContent: Record<string, string> = {[skill.filePath]: "Use cobalt."};
    const pi = await createPiTestRuntime({skills: [skill], skillContentByPath: skillContent});
    runtimes.push(pi);
    const {sessionId, harness} = await createSessionWithHarness(pi);
    const file = await gitProject(pi);
    const published = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture").mockImplementationOnce(async (input) => {
      await capture(input);
      published.release();
      await resume.wait;
    });
    const prompts: string[] = [];
    pi.faux.setResponses([
      async (context) => {
        prompts.push(JSON.stringify(context.messages.find((message) => message.role === "user")?.content));
        await writeFile(file, "agent");
        return fauxAssistantMessage("Done");
      },
    ]);
    const contentParts = [{type: "reference" as const, kind: "skill" as const, id: "demo", value: "demo", name: "Demo"}];
    const pending = expect(pi.chat.sendMessage({sessionId, contentParts, modelReference: selectedModelReference})).rejects.toThrow();
    await published.wait;
    try {
      expect(turnContents(await pi.chat.current(sessionId))).toEqual([]);
      // Graceful host shutdown drains the send RPC first. Close the engine itself to leave the turn unacknowledged.
      const closing = harness.close(ctx);
      resume.release();
      await Promise.all([pending, closing]);
      await pi.chat.stop(sessionId);
    } finally {
      resume.release();
    }
    // A late Stop must not restart the closed host and cancel the reserved turn.
    await pi.sessions.abort({sessionId});
    skillContent[skill.filePath] = "Use magenta.";
    await writeFile(file, "manual");
    await pi.settled(sessionId);
    expect(turnContents(await pi.chat.current(sessionId))).toEqual([contentParts]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Use cobalt.");
    expect(await readFile(file, "utf8")).toBe("agent");
    await pi.chat.undoCheckpoint({sessionId});
    expect(await readFile(file, "utf8")).toBe("original");
  });

  it.each(["stop", "restart"])("keeps the after checkpoint Git already wrote on %s before it was recorded", async (action) => {
    const {pi, sessionId, harness, send} = await openSession();
    const file = await gitProject(pi);
    const published = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture")
      .mockImplementationOnce(capture)
      .mockImplementationOnce(async (input) => {
        await capture(input);
        published.release();
        await resume.wait;
      });
    pi.faux.setResponses([
      async () => {
        await writeFile(file, "agent");
        return fauxAssistantMessage("Done");
      },
    ]);
    await send("edit");
    await published.wait;
    try {
      await writeFile(file, "manual");
      const closing = vi.spyOn(harness, "close");
      const finished = action === "stop" ? pi.sessions.abort({sessionId}) : pi.chat.stop(sessionId);
      if (action === "stop") await waitForStop(harness);
      else await waitUntil(() => expect(closing).toHaveBeenCalled());
      resume.release();
      await finished;
    } finally {
      resume.release();
    }
    await pi.settled(sessionId);
    expect(await pi.turnRecords(sessionId)).toMatchObject([{after: {status: "captured"}}]);
    expect(pi.faux.state.callCount).toBe(1);
    // The recorded after checkpoint is the agent's file, so the manual edit conflicts with undo.
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointConflictError"});
    expect(await readFile(file, "utf8")).toBe("manual");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    await pi.chat.redoCheckpoint({sessionId});
    expect(await readFile(file, "utf8")).toBe("agent");
  });

  it("captures the after checkpoint only once the run's afterRun work ends, though the answer already settled", async () => {
    const {pi, sessionId, registry, send} = await openSession();
    const started = gate();
    const resume = gate();
    const work = defineTask<null, {phase: "run"}, null>({
      name: "test.after-run",
      version: 1,
      initial: () => ({phase: "run"}),
      phases: {
        run: async (_task, runtime, context) => {
          started.release();
          await resume.wait;
          await runtime.commit(() => ({status: "terminal", outcome: {status: "completed", result: null}}), context);
        },
      },
      abort: (_task, runtime, context) => runtime.commit(() => ({status: "terminal", outcome: {status: "aborted"}}), context),
    });
    registry.install(defineExtension({name: "test", tasks: [work], hooks: [hook(GenerationTask, {afterRun: () => ({tasks: [hookTask(work, null)]})})]}));
    pi.faux.setResponses([fauxAssistantMessage("Already answered")]);
    await send("go");
    await started.wait;
    try {
      await waitUntil(async () => expect(assistantTexts(await pi.chat.current(sessionId))).toEqual(["Already answered"]));
      expect((await pi.chat.current(sessionId)).live.run?.afterRun).toBeDefined();
      expect((await pi.turnRecords(sessionId))[0]?.after).toBeUndefined();
    } finally {
      resume.release();
    }
    await pi.settled(sessionId);
    expect(await pi.turnRecords(sessionId)).toMatchObject([{after: {status: "captured"}}]);
  });

  it("reports an unanswered turn once when the session reopens during the after checkpoint", async () => {
    const {pi, sessionId, harness, send} = await openSession();
    const capturing = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture")
      .mockImplementationOnce(async (input) => {
        // The model passed preparation but disappears before generation starts.
        pi.models.deleteProvider(selectedPiModel.provider);
        await capture(input);
      })
      .mockImplementationOnce(async (input) => {
        capturing.release();
        await resume.wait;
        await capture(input);
      });
    await send("go");
    await capturing.wait;
    try {
      const closing = vi.spyOn(harness, "close");
      const stopped = pi.chat.stop(sessionId);
      await waitUntil(() => expect(closing).toHaveBeenCalled());
      resume.release();
      await stopped;
    } finally {
      resume.release();
    }
    await pi.settled(sessionId);
    const notice = "The message was not answered (no_model).";
    await waitUntil(() => {
      expect(pi.lastError(sessionId)).toBe(notice);
      expect(pi.reports).toEqual([notice]);
    });
    expect(await pi.turnRecords(sessionId)).toMatchObject([{after: {status: "captured"}}]);
  });

  it("captures the after checkpoint when the model fails, and the next turn runs", async () => {
    const {pi, sessionId, send} = await openSession();
    pi.faux.setResponses([fauxAssistantMessage("", {stopReason: "error", errorMessage: "Invalid API key"}), fauxAssistantMessage("Recovered")]);
    await send("first");
    await pi.settled(sessionId);
    expect((await pi.chat.current(sessionId)).live.runFailure?.reason).toBe("model_error");
    expect(pi.lastError(sessionId)).toBeNull();
    expect(await pi.turnRecords(sessionId)).toMatchObject([{after: {status: "captured"}}]);
    await send("again");
    await pi.settled(sessionId);
    expect(assistantTexts(await pi.chat.current(sessionId))).toContain("Recovered");
  });

  it("a turn that fails after its run is reported, frees the session, and the next undo asks first", async () => {
    const {pi, sessionId, registry, send} = await openSession();
    const turn = registry.snapshot().task(TURN_TASK) as TurnTask;
    vi.spyOn(turn.definition.phases, "after").mockRejectedValueOnce(new Error("The after checkpoint failed"));
    pi.faux.setResponses([fauxAssistantMessage("Done"), fauxAssistantMessage("Again")]);
    await send("one");
    await pi.settled(sessionId);
    await waitUntil(() => expect(pi.reports.join(" ")).toContain("The after checkpoint failed"));
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    await send("two");
    await pi.settled(sessionId);
    const [first, second] = await pi.turnRecords(sessionId);
    expect(first?.after).toBeUndefined();
    expect(second?.after?.status).toBe("captured");
  });

  it("an older session whose last turn has no after checkpoint keeps it that way and asks before undo", async () => {
    const root = mkdtempSync(join(tmpdir(), "sn-turns-"));
    const projectPath = mkdtempSync(join(tmpdir(), "sn-turns-project-")).split(sep).join("/");
    dirs.push(root, projectPath);
    const file = await gitProject({defaultProjectRoot: projectPath});
    const sessionId = "older";
    const before = {sessionId, checkpointId: "before", status: "captured"};
    // As 0.8.0 left a turn whose run ended while nothing watched it: its before checkpoint is the current one.
    const old = new OldSessionFile(oldSessionFile(root, sessionId), 2);
    const conversation = old.conversation();
    old.document(
      "pi.agent",
      {kind: "conversation", conversationId: conversation},
      {model: {provider: selectedPiModel.provider, modelId: selectedPiModel.id}},
      {history: "rewindable"}
    );
    const turn = old.entry(conversation, {role: "user", text: "edit"}, {kind: "supernova.user", data: {contentParts: [{type: "text", text: "edit"}], turnIndex: 0}});
    old.entry(conversation, {role: "assistant", text: "Done"});
    old.document("supernova.session", {kind: "session"}, {conversation, forks: {}, checkpoints: {[turn]: {capture: true, before}}, workspaceCheckpoint: before}, {version: 2});
    old.close();
    const now = new Date().toISOString();
    writeOldCatalog(root, [{id: sessionId, projectPath, pinned: false, createdAt: now, updatedAt: now}]);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    await pi.checkpointStore.capture({sessionId, checkpointId: "before", projectRoot: projectPath});
    await writeFile(file, "manual");

    await pi.settled(sessionId);
    expect((await pi.turnRecords(sessionId))[0]?.after).toBeUndefined();
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    expect(await readFile(file, "utf8")).toBe("manual");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    expect(await readFile(file, "utf8")).toBe("original");
  });
});
