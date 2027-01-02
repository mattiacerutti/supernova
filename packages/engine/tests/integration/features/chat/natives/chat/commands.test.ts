import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {defineExtension, defineTask, GenerationTask, hook, hookTask} from "@earendil-works/pi-durable";
import {afterEach, describe, expect, it, vi} from "vitest";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {gate} from "@tests/support/async";
import {createSessionWithHarness} from "@tests/support/session-harness";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents, undoneContents, waitUntil} from "@tests/support/test-runtime";

const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];

async function openSession() {
  const pi = await createPiTestRuntime({settings: {compaction: {enabled: false, keepRecentTokens: 1}}});
  runtimes.push(pi);
  const session = await createSessionWithHarness(pi);
  const {sessionId} = session;
  const send = () => pi.chat.sendMessage({sessionId, contentParts: [{type: "text", text: "racing"}], modelReference: selectedModelReference});
  const compact = () => pi.chat.compact({sessionId, modelReference: {...selectedModelReference, thinkingLevel: "off"}});
  return {pi, ...session, send, compact};
}

describe("exclusive session commands", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    while (runtimes.length) await runtimes.pop()!.unregister();
  });

  it("admits exactly one of a send, an undo and a compaction that start together", async () => {
    const {pi, sessionId, harness, send, compact} = await openSession();
    await pi.appendConversation(sessionId);
    pi.faux.setResponses([fauxAssistantMessage("Done")]);
    // Holding the session's write line open lines up all three admissions behind it.
    const entered = gate();
    const resume = gate();
    const holding = harness.commit(async () => {
      entered.release();
      await resume.wait;
    }, ctx);
    await entered.wait;
    const race = Promise.allSettled([compact(), pi.chat.undo({sessionId}), send()]);
    resume.release();
    await holding;
    const results = await race;
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results) if (result.status === "rejected") expect(result.reason.message).toBe("Session already has active work.");
    await pi.settled(sessionId);
  });

  it("an explicit Stop survives a slow reopen without the short host release deadline", async () => {
    const {pi, sessionId} = await openSession();
    await pi.chat.stop(sessionId);
    const started = gate();
    const resume = gate();
    const watch = pi.promptFiles.watch.bind(pi.promptFiles);
    vi.spyOn(pi.promptFiles, "watch").mockImplementationOnce(async (...args) => {
      started.release();
      await resume.wait;
      return watch(...args);
    });
    const opening = pi.chat.current(sessionId);
    await started.wait;
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
    try {
      const stopped = expect(pi.sessions.abort({sessionId})).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      resume.release();
      await Promise.all([opening, stopped]);
    } finally {
      vi.useRealTimers();
      resume.release();
    }
  });

  it("rejects other commands while a message is prepared, and Stop then leaves the undone turn to redo", async () => {
    const {pi, sessionId, send, compact} = await openSession();
    await pi.appendConversation(sessionId);
    await pi.chat.undo({sessionId});
    const started = gate();
    const resume = gate();
    const check = pi.models.checkAuth.bind(pi.models);
    vi.spyOn(pi.models, "checkAuth").mockImplementationOnce(async (...args) => {
      started.release();
      await resume.wait;
      return check(...args);
    });
    const pending = expect(
      pi.chat.sendMessage({
        sessionId,
        contentParts: [{type: "reference", kind: "skill", id: "demo", value: "demo", name: "Demo"}],
        modelReference: selectedModelReference,
      })
    ).rejects.toMatchObject({code: "SendCancelledError"});
    await started.wait;
    try {
      expect((await pi.chat.current(sessionId)).live.run).toBeUndefined();
      await Promise.all([send(), compact(), pi.chat.redo({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
      await pi.sessions.abort({sessionId});
      await pending;
      expect(undoneContents(await pi.chat.current(sessionId))).toHaveLength(1);
      await pi.chat.redo({sessionId});
    } finally {
      resume.release();
    }
    await pi.appendConversation(sessionId);
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(2);
    expect(pi.faux.state.callCount).toBe(2);
  });

  it("keeps commands exclusive until Pi finishes afterRun, even after the answer settles", async () => {
    const {pi, sessionId, registry, send, compact} = await openSession();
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
    pi.faux.setResponses([fauxAssistantMessage("Already answered"), fauxAssistantMessage("Correction answered")]);

    await send();
    await started.wait;
    try {
      await Promise.all([send(), compact(), pi.chat.undo({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));

      // A steer can arrive after the inbox hook but before the last afterRun task settles.
      const first = (await pi.chat.current(sessionId)).live.run!.first!;
      await pi.chat.sendMessage({sessionId, whenBusy: "steer", first, contentParts: [{type: "text", text: "Late correction"}]});
    } finally {
      resume.release();
    }

    await pi.settled(sessionId);
    await pi.chat.undo({sessionId});
    expect(undoneContents(await pi.chat.current(sessionId))).toEqual([[{type: "text", text: "Late correction"}]]);
  });

  it("a single Stop reaches a manual compaction still waiting for its admission commit", async () => {
    const {pi, sessionId, harness, compact} = await openSession();
    await pi.appendConversation(sessionId);
    // Open the target before blocking Durable: opening the view itself needs the writer.
    const held = await pi.server.client.get(ChatService, {sessionId, conversationId: 1}, ctx);
    const entered = gate();
    const resume = gate();
    const holding = harness.commit(async () => {
      entered.release();
      await resume.wait;
    }, ctx);
    await entered.wait;
    try {
      const admission = vi.spyOn(harness, "commit");
      const compacting = compact();
      await waitUntil(() => expect(admission).toHaveBeenCalled());
      const reading = vi.spyOn(harness, "conversation");
      const stopping = pi.sessions.abort({sessionId});
      await waitUntil(() => expect(reading).toHaveBeenCalled());
      resume.release();
      await Promise.all([holding, compacting, stopping]);
      const {items} = await harness.commit((tx) => tx.scanTasks({kind: "pi.compaction"}, 1), ctx);
      expect(items[0]?.state).toMatchObject({status: "terminal", outcome: {status: "aborted"}});
      const doc = await pi.chat.current(sessionId);
      expect(doc.live.compactions).toBeUndefined();
      expect(doc.entries.items.some((entry) => entry.kind === "pi.compaction")).toBe(false);
      expect(pi.lastError(sessionId)).toBeNull();
    } finally {
      held.release();
      resume.release();
    }
  });

  it.each(["success", "error", "stop", "restart"])("rejects other commands during a manual compaction until its %s", async (action) => {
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
      await Promise.all([send(), compact(), pi.chat.undo({sessionId})].map((attempt) => expect(attempt).rejects.toThrow("Session already has active work.")));
      if (action === "stop") {
        const abort = pi.sessions.abort({sessionId});
        // Releasing the model before Stop marks the task would let the summary land.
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
    // The summary lands before the next turn, so undoing that turn keeps it.
    await pi.appendConversation(sessionId);
    await pi.chat.undo({sessionId});
    const shown = await pi.chat.current(sessionId);
    expect(shown.entries.items.at(-1)?.kind).toBe(placed ? "pi.compaction" : "pi.assistant");
  });
});
