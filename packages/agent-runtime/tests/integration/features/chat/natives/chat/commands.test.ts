import {execFile} from "node:child_process";
import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {promisify} from "node:util";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {Harness} from "@earendil-works/pi-durable";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {afterEach, describe, expect, it, vi} from "vitest";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents, undoneContents, waitUntil} from "@tests/support/test-runtime";

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return {release, wait};
}

const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];

async function openSession() {
  const pi = await createPiTestRuntime({settings: {compaction: {enabled: false, keepRecentTokens: 1}}});
  runtimes.push(pi);
  const opened = vi.spyOn(Harness, "open");
  const {info} = await pi.createSession();
  const harness = (await opened.mock.results[0]!.value) as Harness;
  opened.mockRestore();
  const sessionId = info.id;
  const send = () => pi.chat.sendMessage({sessionId, contentParts: [{type: "text", text: "racing"}], modelReference: selectedModelReference});
  const compact = () => pi.chat.compact({sessionId, modelReference: {...selectedModelReference, thinkingLevel: "off"}});
  return {pi, sessionId, harness, send, compact};
}

async function holdRestore() {
  const session = await openSession();
  const {pi, sessionId} = session;
  const file = join(pi.defaultProjectRoot, "file");
  await promisify(execFile)("git", ["init", "-q", pi.defaultProjectRoot]);
  await writeFile(file, "original");
  pi.faux.setResponses([
    async () => {
      await writeFile(file, "changed");
      return fauxAssistantMessage("Done");
    },
  ]);
  await pi.sendMessage({message: "edit", modelReference: selectedModelReference, sessionId});
  const applied = gate();
  const resume = gate();
  const restore = pi.checkpointStore.restore.bind(pi.checkpointStore);
  const restores = vi.spyOn(pi.checkpointStore, "restore").mockImplementationOnce(async (input) => {
    await restore(input);
    applied.release();
    await resume.wait;
  });
  return {...session, applied, resume, file, restores};
}

describe("exclusive session commands", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    while (runtimes.length) await runtimes.pop()!.unregister();
  });

  it("admits exactly one of three commands waiting on the same session transaction", async () => {
    const {pi, sessionId, harness, send, compact} = await openSession();
    await pi.appendConversation(sessionId);
    pi.faux.setResponses([fauxAssistantMessage("Done")]);
    const entered = gate();
    const resume = gate();
    const holding = harness.commit(async () => {
      entered.release();
      await resume.wait;
    }, ctx);
    await entered.wait;
    const commits = vi.spyOn(harness, "commit");
    const race = Promise.allSettled([compact(), pi.chat.undoCheckpoint({sessionId}), send()]);
    try {
      await waitUntil(() => expect(commits.mock.calls.length).toBeGreaterThanOrEqual(3));
    } finally {
      resume.release();
      await holding;
    }
    const results = await race;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results) if (result.status === "rejected") expect(result.reason.message).toBe("Session already has active work.");
    await pi.settled(sessionId);
  });

  it("keeps preparation outside the harness and a stopped skill read cannot send on the branch reached by redo", async () => {
    const {pi, sessionId, harness, send, compact} = await openSession();
    await pi.appendConversation(sessionId);
    await pi.chat.undoCheckpoint({sessionId});
    const started = gate();
    const resume = gate();
    const read = pi.resources.listSkills.bind(pi.resources);
    vi.spyOn(pi.resources, "listSkills").mockImplementationOnce(async (project) => {
      started.release();
      await resume.wait;
      return read(project);
    });
    const pending = expect(
      pi.chat.sendMessage({
        sessionId,
        contentParts: [{type: "reference", kind: "skill", id: "demo", value: "demo", name: "Demo"}],
        modelReference: selectedModelReference,
      })
    ).rejects.toThrow("Session was cancelled.");
    await started.wait;
    try {
      expect((await pi.chat.current(sessionId)).checkpoint).toBeUndefined();
      expect((await harness.inspect(ctx)).tasks).toHaveLength(0);
      await Promise.all([send(), compact(), pi.chat.redoCheckpoint({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
      await pi.chat.abort({sessionId});
      await pending;
      expect(undoneContents(await pi.chat.current(sessionId))).toHaveLength(1);
      await pi.chat.redoCheckpoint({sessionId});
    } finally {
      resume.release();
    }
    await pi.appendConversation(sessionId);
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(2);
    expect(pi.faux.state.callCount).toBe(2);
  });

  it("keeps navigation exclusive through the cursor commit, even if Stop arrives after Git", async () => {
    const {pi, sessionId, applied, resume, send, compact, file} = await holdRestore();
    const undo = pi.chat.undoCheckpoint({sessionId});
    await applied.wait;
    try {
      expect(await readFile(file, "utf8")).toBe("original");
      await pi.chat.abort({sessionId});
      await Promise.all([send(), compact(), pi.chat.undoCheckpoint({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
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

  it("never replays force after a restart between Git and the cursor commit", async () => {
    const {pi, sessionId, harness, file, applied, resume, restores} = await holdRestore();
    await writeFile(file, "manual before force");
    const pending = expect(pi.chat.undoCheckpoint({sessionId, force: true})).rejects.toThrow();
    await applied.wait;
    const closing = harness.close(ctx);
    resume.release();
    await Promise.all([pending, closing]);
    await pi.chat.stop(sessionId);
    await writeFile(file, "manual after interruption");
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(1);
    await waitUntil(() => expect(pi.lastError(sessionId)).toContain("Workspace restoration was interrupted"));
    await expect(pi.chat.undoCheckpoint({sessionId})).rejects.toMatchObject({code: "CheckpointUncapturedError"});
    expect(restores).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe("manual after interruption");
    await pi.chat.undoCheckpoint({sessionId, force: true});
    expect(await readFile(file, "utf8")).toBe("original");
  });

  it("drains a restore before archive releases its snapshots", async () => {
    const {pi, sessionId, harness, applied, resume} = await holdRestore();
    // The usual test command reads the conversation again after the reply, but archive prevents reopening it.
    const chat = expectGranted(await pi.server.client.get(ChatService, {sessionId}, ctx), "owner");
    const result = Promise.allSettled([chat.undoCheckpoint({}, ctx)]);
    await applied.wait;
    const waits = vi.spyOn(harness, "waitForTask");
    const cleanup = vi.spyOn(pi.checkpointStore, "deleteSession");
    const archive = pi.operations.archive({sessionId, projectPath: pi.defaultProjectRoot});
    try {
      await waitUntil(() => expect(waits).toHaveBeenCalled());
      expect(cleanup).not.toHaveBeenCalled();
    } finally {
      resume.release();
      await Promise.all([result, archive]);
      chat.release();
    }
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "error", "stop", "restart"])("keeps manual compaction exclusive until %s", async (action) => {
    const {pi, sessionId, harness, send, compact} = await openSession();
    await pi.appendConversation(sessionId);
    const started = gate();
    const resume = gate();
    pi.faux.setResponses([
      async () => {
        started.release();
        await resume.wait;
        return action === "error" ? fauxAssistantMessage("", {stopReason: "error", errorMessage: "Invalid API key"}) : fauxAssistantMessage("Summary");
      },
    ]);
    const compacting = compact();
    await started.wait;
    try {
      await waitUntil(async () => expect((await pi.chat.current(sessionId)).live.compactions).toMatchObject([{trigger: "manual", blocking: false, attempt: 1}]));
      await Promise.all([send(), compact(), pi.chat.undoCheckpoint({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
      if (action === "stop") {
        const abort = pi.chat.abort({sessionId});
        await waitUntil(async () => expect((await harness.inspect(ctx)).tasks.some(({record}) => record.kind === "pi.compaction" && record.abortRequested)).toBe(true));
        resume.release();
        await abort;
      }
      if (action === "restart") {
        const closing = harness.close(ctx);
        resume.release();
        await Promise.all([closing, compacting]);
        await pi.chat.stop(sessionId);
        pi.faux.setResponses([fauxAssistantMessage("Resumed summary")]);
      }
    } finally {
      resume.release();
      await compacting;
    }
    const placed = action === "success" || action === "restart";
    await waitUntil(async () => {
      const doc = await pi.chat.current(sessionId);
      expect(doc.live.compactions).toBeUndefined();
      expect(doc.entries.items.filter((entry) => entry.kind === "pi.compaction")).toHaveLength(placed ? 1 : 0);
      if (action === "error") expect(pi.lastError(sessionId)).toContain("Invalid API key");
      else expect(pi.lastError(sessionId)).toBeNull();
    });
    await pi.appendConversation(sessionId);
    await pi.chat.undoCheckpoint({sessionId});
    const shown = await pi.chat.current(sessionId);
    expect(shown.entries.items.at(-1)?.kind).toBe(placed ? "pi.compaction" : "pi.assistant");
  });
});
