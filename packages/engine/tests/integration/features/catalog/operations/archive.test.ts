import {afterEach, describe, expect, it} from "vitest";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {createPiTestRuntime, waitUntil} from "@tests/support/test-runtime";

describe("archiving a session", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it("stops execution, clears notices and retains the archived record", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    const {operations, defaultProjectRoot: projectPath} = pi;
    const session = {id: "archived"};
    await operations.create({id: session.id, projectPath});
    await pi.store.changeStatus(session.id, {kind: "notice", notice: {level: "warning", message: "A retained notice"}});
    (await pi.server.client.get(ChatService, {conversationId: 1, sessionId: session.id}, BACKGROUND_CONTEXT, {readyTimeout: 500})).release();

    const result = await operations.archive({sessionId: session.id, projectPath});

    expect(result).toEqual({sessionId: session.id, projectPath});
    await expect(pi.server.client.get(ChatService, {conversationId: 1, sessionId: session.id}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(pi.statuses().sessions[session.id]).toBeUndefined();
    expect(await pi.store.record(session.id)).toBeNull();
    expect(await pi.store.find(session.id)).toMatchObject({id: session.id, archivedAt: expect.any(String)});
  });

  it("preserves the committed conversation on disk after archiving", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    const before = (await pi.readCommitted(info.id))?.recentEntries;
    expect(before?.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["supernova.user", "pi.assistant"]));

    await pi.operations.archive({sessionId: info.id, projectPath: info.cwd});

    expect((await pi.readCommitted(info.id))?.recentEntries).toEqual(before);
  });

  it.each([true, false])("blocks reopening after archive (running=%s)", async (running) => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());

    const {operations, defaultProjectRoot: projectPath} = pi;
    const sessionId = "archiving";
    await operations.create({id: sessionId, projectPath});

    if (!running) {
      await pi.chat.stop(sessionId);
    }

    const held = running ? await pi.server.client.get(ChatService, {conversationId: 1, sessionId}, BACKGROUND_CONTEXT) : undefined;
    if (held) cleanups.push(async () => held.release());

    await operations.archive({sessionId, projectPath});
    await expect(operations.archive({sessionId, projectPath})).rejects.toThrow("Session is already archived.");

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
    await expect(returning.host.get(ChatService, {conversationId: 1, sessionId}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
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
      reason: {code: "ArchiveSessionError", message: "Session is already archived."},
    });
    await expect(pi.server.client.get(ChatService, {conversationId: 1, sessionId}, BACKGROUND_CONTEXT, {readyTimeout: 500})).rejects.toMatchObject({code: "unavailable"});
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
