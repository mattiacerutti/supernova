import {execFile} from "node:child_process";
import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {promisify} from "node:util";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import type {Registry} from "@earendil-works/pi-durable";
import {defineExtension, defineTask, GenerationTask, Harness, hook, hookTask} from "@earendil-works/pi-durable";
import {afterEach, describe, expect, it, vi} from "vitest";
import type {SessionState} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {SessionStateDoc} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import type {createTurnTask} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {USER_ENTRY_KIND} from "@supernova/contracts/services/chat/schemas";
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

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return {release, wait};
}

const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];

async function openSession() {
  const pi = await createPiTestRuntime();
  runtimes.push(pi);
  const opened = vi.spyOn(Harness, "open");
  const {info} = await pi.createSession();
  const harness = (await opened.mock.results[0]!.value) as Harness;
  const registry = opened.mock.calls[0]![1].registry as Registry;
  opened.mockRestore();
  const sessionId = info.id;
  const send = (text: string) => pi.chat.sendMessage({sessionId, contentParts: [{type: "text", text}], modelReference: selectedModelReference});
  return {pi, sessionId, harness, registry, send};
}

async function waitForStop(harness: Harness) {
  await waitUntil(async () => expect((await harness.inspect(ctx)).tasks.some(({record}) => record.kind === "supernova.turn" && record.abortRequested)).toBe(true));
}

describe("durable turns", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    while (runtimes.length) await runtimes.pop()!.unregister();
  });

  it("Stop before placement leaves redo intact, including when a second send races the capture", async () => {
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
    const cancelled = expect(send("replacement")).rejects.toThrow("Session was cancelled.");
    await started.wait;
    try {
      await waitUntil(async () => expect((await pi.chat.current(sessionId)).checkpoint).toBe("before"));
      await expect(send("racing")).rejects.toThrow("Session already has active work.");
      await expect(pi.chat.redoCheckpoint({sessionId})).rejects.toThrow("Session already has active work.");
      const stopped = pi.chat.abort({sessionId});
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

  it("resumes before placement with the saved prompt and before-tree, exactly once", async () => {
    const {pi, sessionId, harness} = await openSession();
    const file = join(pi.defaultProjectRoot, "file");
    await promisify(execFile)("git", ["init", "-q", pi.defaultProjectRoot]);
    await writeFile(file, "original");
    const published = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture").mockImplementationOnce(async (input) => {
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
    const skills = vi.spyOn(pi.resources, "listSkills");
    const contentParts = [{type: "reference" as const, kind: "skill" as const, id: "demo", value: "demo", name: "Demo"}];
    const pending = expect(pi.chat.sendMessage({sessionId, contentParts, modelReference: selectedModelReference})).rejects.toThrow();
    await published.wait;
    try {
      expect(turnContents(await pi.chat.current(sessionId))).toEqual([]);
      // Graceful host shutdown drains the send RPC first. Interrupt the engine itself to test an unacknowledged turn.
      const stopped = harness.close(ctx);
      resume.release();
      await Promise.all([pending, stopped]);
      await pi.chat.stop(sessionId);
    } finally {
      resume.release();
    }
    await writeFile(file, "manual");
    await pi.settled(sessionId);
    expect(skills).toHaveBeenCalledTimes(1);
    expect(turnContents(await pi.chat.current(sessionId))).toEqual([contentParts]);
    expect(pi.faux.state.callCount).toBe(1);
    expect(await readFile(file, "utf8")).toBe("agent");
    await pi.chat.undoCheckpoint({sessionId});
    expect(await readFile(file, "utf8")).toBe("original");
  });

  it.each(["stop", "restart"])("reuses the published after-tree on %s between Git and the final commit", async (action) => {
    const {pi, sessionId, harness, send} = await openSession();
    const file = join(pi.defaultProjectRoot, "file");
    await promisify(execFile)("git", ["init", "-q", pi.defaultProjectRoot]);
    await writeFile(file, "original");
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
      const finished = action === "stop" ? pi.chat.abort({sessionId}) : pi.chat.stop(sessionId);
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
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointConflictError"});
    expect(await readFile(file, "utf8")).toBe("manual");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    await pi.chat.redoCheckpoint({sessionId});
    expect(await readFile(file, "utf8")).toBe("agent");
  });

  it("waits for the generation's afterRun work even though the submission has settled", async () => {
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
    const captures = vi.spyOn(pi.checkpointStore, "capture");
    pi.faux.setResponses([fauxAssistantMessage("Already answered")]);
    await send("go");
    await started.wait;
    try {
      await waitUntil(async () => expect(assistantTexts(await pi.chat.current(sessionId))).toEqual(["Already answered"]));
      expect((await pi.chat.current(sessionId)).live.run?.afterRun).toBeDefined();
      expect(captures).toHaveBeenCalledTimes(1);
      expect((await pi.turnRecords(sessionId))[0]?.after).toBeUndefined();
    } finally {
      resume.release();
    }
    await pi.settled(sessionId);
    expect(await pi.turnRecords(sessionId)).toMatchObject([{after: {status: "captured"}}]);
  });

  it("reports an unanswered turn once when the session reopens during finalization", async () => {
    const {pi, sessionId, harness, send} = await openSession();
    const finalizing = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture")
      .mockImplementationOnce(async (input) => {
        // The model passed preparation but disappears before generation starts.
        pi.models.deleteProvider(selectedPiModel.provider);
        await capture(input);
      })
      .mockImplementationOnce(async (input) => {
        finalizing.release();
        await resume.wait;
        await capture(input);
      });
    await send("go");
    await finalizing.wait;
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

  it("records after-coverage on a model failure and lets the next turn run", async () => {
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

  it("a fault in finalization reports the failure and leaves no stale busy flag or workspace baseline", async () => {
    const {pi, sessionId, registry, send} = await openSession();
    const turn = registry.snapshot().task("supernova.turn") as ReturnType<typeof createTurnTask>;
    vi.spyOn(turn.definition.phases, "after").mockRejectedValueOnce(new Error("Finalization failed"));
    pi.faux.setResponses([fauxAssistantMessage("Done"), fauxAssistantMessage("Again")]);
    await send("one");
    await pi.settled(sessionId);
    await waitUntil(() => expect(pi.reports.join(" ")).toContain("Finalization failed"));
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    await send("two");
    await pi.settled(sessionId);
    const [first, second] = await pi.turnRecords(sessionId);
    expect(first?.after).toBeUndefined();
    expect(second?.after?.status).toBe("captured");
  });

  it("does not backfill a missing after-checkpoint or trust the before-tree as the current workspace", async () => {
    const {pi, sessionId, harness} = await openSession();
    const file = join(pi.defaultProjectRoot, "file");
    await promisify(execFile)("git", ["init", "-q", pi.defaultProjectRoot]);
    await writeFile(file, "original");
    const before = {sessionId, checkpointId: "before", status: "captured" as const};
    await pi.checkpointStore.capture({...before, projectRoot: pi.defaultProjectRoot});
    const root = await harness.root(ctx);
    await root.configure({model: {modelId: selectedPiModel.id, provider: selectedPiModel.provider}}, ctx);
    pi.faux.setResponses([fauxAssistantMessage("Done")]);
    const data = {turnIndex: 0, contentParts: [{type: "text", text: "edit"}]};
    const input = await root.submit({type: "input", content: "edit", entry: {kind: USER_ENTRY_KIND, data}}, ctx);
    const placed = await input.wait(ctx);
    await harness.commit(async (tx) => {
      const state = (await tx.doc(SessionStateDoc)) as unknown as SessionState;
      state.checkpoints[String(placed.entry)] = {capture: true, before};
      state.workspaceCheckpoint = before;
    }, ctx);
    await pi.chat.stop(sessionId);
    await writeFile(file, "manual");
    await pi.settled(sessionId);
    expect((await pi.turnRecords(sessionId))[0]?.after).toBeUndefined();
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    expect(await readFile(file, "utf8")).toBe("manual");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    expect(await readFile(file, "utf8")).toBe("original");
  });
});
