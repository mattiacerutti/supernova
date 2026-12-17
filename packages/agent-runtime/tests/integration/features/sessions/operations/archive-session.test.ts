import {existsSync} from "node:fs";
import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {createPiTestRuntime, waitUntil, selectedModelReference, fauxAssistantMessage, assistantTexts} from "@tests/support/test-runtime";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return {resolve, promise};
}

describe("archiving and deleting sessions", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it("releases an idle host, clears notices and retains the archived record", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    const {operations, defaultProjectRoot: projectPath} = pi;
    const session = {id: "archived"};
    await operations.create({id: session.id, projectPath});
    await pi.store.changeStatus(session.id, {kind: "notice", notice: {level: "warning", message: "A retained notice"}});
    (await pi.server.client.get(ChatService, {sessionId: session.id}, BACKGROUND_CONTEXT, {readyTimeout: 500})).release();

    const result = await operations.archive({sessionId: session.id, projectPath});

    expect(result).toEqual({sessionId: session.id, projectPath});
    await expect(pi.server.client.get(ChatService, {sessionId: session.id}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
    expect(pi.statuses().sessions[session.id]).toBeUndefined();
    expect(await pi.store.record(session.id)).toBeNull();
    expect(await pi.store.find(session.id)).toMatchObject({id: session.id, archivedAt: expect.any(String)});
  });

  it("preserves checkpoints, pin and conversation through archive and restore", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());
    const {
      info: {id: sessionId, cwd: projectPath},
    } = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage("Kept answer.")]);
    await pi.sendMessage({sessionId, modelReference: selectedModelReference, message: "Keep this", captureCheckpoints: true});
    const turns = await pi.turnRecords(sessionId);
    expect(turns[0]?.before.status).toBe("captured");
    await pi.sessions.pin({sessionId, pinned: true});
    await pi.operations.archive({sessionId, projectPath});
    await pi.operations.restore(sessionId);
    expect(await pi.turnRecords(sessionId)).toEqual(turns);
    expect(await pi.store.record(sessionId)).toMatchObject({pinned: true});
    expect(assistantTexts(await pi.chat.current(sessionId))).toEqual(["Kept answer."]);
    await pi.chat.undoCheckpoint({sessionId});
    expect(assistantTexts(await pi.chat.current(sessionId))).toEqual([]);
  });

  it("refuses both operations while a send is still preparing its checkpoint", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());
    const {
      info: {id: sessionId, cwd: projectPath},
    } = await pi.createSession();
    const entered = gate();
    const resume = gate();
    const capture = pi.checkpointStore.capture.bind(pi.checkpointStore);
    vi.spyOn(pi.checkpointStore, "capture").mockImplementationOnce(async (input) => {
      entered.resolve();
      await resume.promise;
      await capture(input);
    });
    pi.faux.setResponses([fauxAssistantMessage("Complete.")]);
    const send = pi.sendMessage({sessionId, message: "In flight", modelReference: selectedModelReference, captureCheckpoints: true});
    try {
      await entered.promise;
      await expect(pi.operations.archive({sessionId, projectPath})).rejects.toThrow(/active work/);
      await expect(pi.operations.delete(sessionId)).rejects.toThrow(/active work/);
    } finally {
      resume.resolve();
      await send;
    }
    expect(assistantTexts(await pi.chat.current(sessionId))).toEqual(["Complete."]);
  });

  it.each([
    {running: true, fails: false},
    {running: false, fails: false},
    {running: true, fails: true},
    {running: false, fails: true},
  ])("blocks reopening throughout checkpoint cleanup (running=$running, fails=$fails)", async ({running, fails}) => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    const {operations, defaultProjectRoot: projectPath} = pi;
    const sessionId = "archiving";
    await operations.create({id: sessionId, projectPath});

    if (!running) {
      await pi.chat.stop(sessionId);
    }

    const held = running ? await pi.server.client.get(ChatService, {sessionId}, BACKGROUND_CONTEXT) : undefined;
    if (held) cleanups.push(async () => held.release());

    const entered = gate();
    const resume = gate();
    const deleteSession = pi.checkpointStore.deleteSession.bind(pi.checkpointStore);
    const spy = vi.spyOn(pi.checkpointStore, "deleteSession").mockImplementation(async (input) => {
      entered.resolve();
      await resume.promise;

      if (fails) throw new Error("Checkpoint cleanup failed.");
      await deleteSession(input);
    });

    const removing = operations.delete(sessionId);
    const completed = fails ? expect(removing).rejects.toThrow("Checkpoint cleanup failed.") : expect(removing).resolves.toEqual({});

    try {
      await entered.promise;
      expect(await pi.store.record(sessionId)).toBeNull();
      await expect(operations.restore(sessionId)).rejects.toThrow("already being updated");

      if (held) {
        await waitUntil(() =>
          expect(held.state.value).toMatchObject({
            kind: "failed",
            cause: {error: {code: "unavailable"}},
          })
        );
      }

      await operations.create({id: "other", projectPath});
      expect(await pi.store.find("other")).toBeDefined();

      const browser = await pi.server.connectClient();
      await expect(browser.host.get(ChatService, {sessionId}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
    } finally {
      resume.resolve();
      await completed;
      spy.mockRestore();
    }

    if (fails) {
      expect(await pi.store.find(sessionId)).toMatchObject({disposition: "deleting"});
      await operations.maintain();
    }
    expect(await pi.store.find(sessionId)).toBeUndefined();
    expect(existsSync(join(pi.sessionStorageRoot, sessionId))).toBe(false);
    const returning = await pi.server.connectClient();

    if (held) {
      await waitUntil(() =>
        expect(held.state.value).toMatchObject({
          kind: "failed",
          cause: {error: {code: "unavailable"}},
        })
      );
    }

    expect(await pi.store.record(sessionId)).toBeNull();
    await expect(returning.host.get(ChatService, {sessionId}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
  });

  it("accepts only one of two concurrent archives", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    const {operations, defaultProjectRoot: projectPath} = pi;
    const sessionId = "concurrent";
    await operations.create({id: sessionId, projectPath});

    const results = await Promise.allSettled([operations.archive({sessionId, projectPath}), operations.archive({sessionId, projectPath})]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: {code: "ArchiveSessionError"},
    });
    await expect(pi.server.client.get(ChatService, {sessionId}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
  });

  it("rejects an unknown session with the archive error", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    await expect(pi.operations.archive({sessionId: "missing", projectPath: pi.defaultProjectRoot})).rejects.toMatchObject({
      code: "ArchiveSessionError",
      message: "Session not found.",
    });
  });
});
