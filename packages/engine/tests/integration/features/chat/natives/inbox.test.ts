import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {expect, it, vi} from "vitest";
import {ChatService, InboxService} from "@supernova/contracts/services/chat/services";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import {gate} from "@tests/support/async";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents, undoneContents} from "@tests/support/test-runtime";

const parts = (text: string) => [{type: "text" as const, text}];

async function running() {
  const pi = await createPiTestRuntime();
  const {
    info: {id: sessionId},
  } = await pi.createSession();

  const started = gate();
  const finish = gate();
  pi.faux.setResponses([
    async (_, options) => {
      started.release();
      options?.signal?.addEventListener("abort", finish.release, {once: true});
      await finish.wait;
      return fauxAssistantMessage("Done");
    },
  ]);

  const current = () => pi.chat.current(sessionId);
  await pi.chat.sendMessage({sessionId, contentParts: parts("Start"), modelReference: selectedModelReference});
  await started.wait;

  const first = (await current()).live.run!.first!;
  const address = {sessionId, conversationId: 1};
  const steer = (text: string) => pi.chat.sendMessage({sessionId, whenBusy: "steer", first, contentParts: parts(text)});
  const queue = (text: string) => pi.chat.sendMessage({sessionId, whenBusy: "followUp", contentParts: parts(text)});

  return {pi, sessionId, current, steer, queue, finish, address, first};
}

it("commits the final delivery order, preserving individual undo targets across reopen", async () => {
  const {pi, sessionId, current, steer, queue, finish, address} = await running();

  try {
    const inbox = await pi.server.client.get(InboxService, address, ctx);
    try {
      await queue("one");
      await steer("change");
      await queue("two");
      await steer("also");

      const before = (await current()).pending!.filter((row) => row.mode === "followUp").map((row) => row.id);
      await inbox.reorder({before, after: before.toReversed()}, ctx);
      await expect(inbox.reorder({before, after: before}, ctx)).rejects.toThrow(/queue changed/);
    } finally {
      inbox.release();
    }

    pi.faux.setResponses(["Together", "Two", "One"].map((text) => fauxAssistantMessage(text)));
    finish.release();
    await pi.settled(sessionId);
    expect(pi.faux.state.callCount).toBe(4);

    await pi.chat.stop(sessionId);
    const reopened = await current();
    expect(turnContents(reopened)).toEqual(["Start", "change", "also", "two", "one"].map(parts));
    expect(reopened.entries.items.flatMap((entry) => userEntryData(entry)?.turnIndex ?? [])).toEqual([0, 1, 2, 3, 4]);

    for (let i = 0; i < 3; i++) await pi.chat.undo({sessionId});
    expect(turnContents(await current())).toEqual([parts("Start"), parts("change")]);
    expect(undoneContents(await current())).toEqual(["also", "two", "one"].map(parts));

    await pi.chat.redo({sessionId});
    expect(turnContents(await current())).toEqual([parts("Start"), parts("change"), parts("also")]);
    expect(pi.faux.state.callCount).toBe(4);
  } finally {
    finish.release();
    await pi.unregister();
  }
});

it("rejects a fork of an unanswered turn without touching the queue", async () => {
  const {pi, sessionId, current, queue, first, finish} = await running();

  try {
    await queue("Later");

    await expect(pi.sessions.fork({sessionId, turnId: String(first)})).rejects.toMatchObject({code: "ForkSessionError"});
    expect((await current()).pending).toMatchObject([{preview: "Later"}]);
    await pi.sessions.abort({sessionId});
  } finally {
    finish.release();
    await pi.unregister();
  }
});

it("places a late correction normally only on the same conversation", async () => {
  const {pi, sessionId, current, steer, address, first, finish} = await running();
  const chat = await pi.server.client.get(ChatService, address, ctx);

  try {
    finish.release();
    await pi.settled(sessionId);

    pi.faux.setResponses([fauxAssistantMessage("New answer")]);
    await steer("Correction");
    await pi.settled(sessionId);
    expect(turnContents(await current())).toEqual([parts("Start"), parts("Correction")]);

    await pi.chat.undo({sessionId});
    await expect(chat.send({whenBusy: "steer", first, contentParts: parts("Stale")}, ctx)).rejects.toThrow(/no longer main/);
    expect(undoneContents(await current())).toEqual([parts("Correction")]);
  } finally {
    finish.release();
    chat.release();
    await pi.unregister();
  }
});

it("never replays withdrawn messages on reopen", async () => {
  const {pi, sessionId, current, steer, queue, finish} = await running();

  try {
    await steer("change");
    await queue("later");
    await pi.sessions.abort({sessionId});

    await pi.chat.stop(sessionId);
    expect((await current()).pending).toBeUndefined();

    await pi.appendConversation(sessionId, {requestText: "Next"});
    expect(turnContents(await current())).toEqual([parts("Start"), parts("Next")]);
  } finally {
    finish.release();
    await pi.unregister();
  }
});

it("does not replace or reissue a message placed during edit preparation", async () => {
  const {pi, sessionId, current, queue, finish, address} = await running();
  const inbox = await pi.server.client.get(InboxService, address, ctx);
  const preparing = gate();
  const release = gate();

  try {
    await queue("Original");
    const {id, revision} = (await current()).pending![0]!;
    pi.faux.setResponses([fauxAssistantMessage("Done")]);

    const check = pi.models.checkAuth.bind(pi.models);
    vi.spyOn(pi.models, "checkAuth").mockImplementationOnce(async (...args) => {
      preparing.release();
      await release.wait;
      return check(...args);
    });

    const save = expect(inbox.edit({id, revision, contentParts: parts("Changed")}, ctx)).rejects.toThrow(/no longer queued/);
    await preparing.wait;

    finish.release();
    await pi.settled(sessionId);

    release.release();
    await save;

    expect(turnContents(await current())).toEqual([parts("Start"), parts("Original")]);
    expect(pi.faux.state.callCount).toBe(2);
  } finally {
    vi.restoreAllMocks();
    release.release();
    finish.release();
    inbox.release();
    await pi.unregister();
  }
});

it("rejects a steer prepared across the start of another run", async () => {
  const {pi, sessionId, current, steer, queue, finish} = await running();
  const preparing = gate();
  const next = gate();
  const release = gate();
  const answer = gate();

  try {
    await queue("Next");
    pi.faux.setResponses([
      async () => {
        next.release();
        await answer.wait;
        return fauxAssistantMessage("Final");
      },
    ]);

    const check = pi.models.checkAuth.bind(pi.models);
    vi.spyOn(pi.models, "checkAuth").mockImplementationOnce(async (...args) => {
      preparing.release();
      await release.wait;
      return check(...args);
    });

    const correction = expect(steer("For the first run")).rejects.toThrow(/different run/);
    await preparing.wait;

    finish.release();
    await next.wait;

    release.release();
    await correction;

    answer.release();
    await pi.settled(sessionId);
    expect(turnContents(await current())).toEqual([parts("Start"), parts("Next")]);
  } finally {
    vi.restoreAllMocks();
    release.release();
    finish.release();
    answer.release();
    await pi.unregister();
  }
});

it("uses the conversation's updated reasoning level for the next request", async () => {
  const {pi, sessionId, queue, finish, address} = await running();
  const chat = await pi.server.client.get(ChatService, address, ctx);

  try {
    await queue("Next");
    await chat.selectModel!({...selectedModelReference, thinkingLevel: "low"}, ctx);

    let level;
    pi.faux.setResponses([
      async (_, options) => {
        level = options?.reasoning;
        return fauxAssistantMessage("Next");
      },
    ]);

    finish.release();
    await pi.settled(sessionId);
    expect(level).toBe("low");
  } finally {
    finish.release();
    chat.release();
    await pi.unregister();
  }
});
