import type {AssistantMessage} from "@earendil-works/pi-ai";
import {afterEach, describe, expect, it} from "vitest";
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

function assistantWithUsage(text: string, totalTokens: number, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    ...fauxAssistantMessage(text, {stopReason}),
    api: selectedPiModel.api,
    model: selectedPiModel.id,
    provider: selectedPiModel.provider,
    usage: {cacheRead: 0, cacheWrite: 0, cost: {cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0}, input: totalTokens, output: 0, totalTokens},
  };
}

describe("turn navigation", () => {
  const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];
  afterEach(async () => {
    while (runtimes.length) await runtimes.pop()!.unregister();
  });

  async function setup() {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    const sessionId = info.id;
    const send = (message: string, thinkingLevel = "high") => pi.sendMessage({message, sessionId, modelReference: {...selectedModelReference, thinkingLevel}});
    return {pi, sessionId, send, current: () => pi.chat.current(sessionId)};
  }

  it("reverts backward and forward by user turn and retains the cursor and agent across reopening", async () => {
    const {pi, sessionId, send, current} = await setup();
    pi.faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second"), fauxAssistantMessage("third")]);
    await send("one");
    await send("two", "off");
    await send("three");
    const ids = turnIds(await current());
    await pi.chat.revertToMessage({sessionId, turnId: ids[0]!});
    expect(turnContents(await current())).toHaveLength(0);
    expect((await current()).agent.thinkingLevel).toBe("high");
    await pi.chat.revertToMessage({sessionId, turnId: ids[1]!});
    await pi.chat.stop(sessionId);
    const reopened = await current();
    expect(reopened.agent.thinkingLevel).toBe("off");
    expect(assistantTexts(reopened)).toEqual(["first", "second"]);
    expect(undoneContents(reopened)).toEqual([[{type: "text", text: "three"}]]);
    await pi.chat.redo({sessionId});
    expect(turnIds(await current())).toEqual(ids);
  });

  it("keeps redo when the model is unavailable and drops it before the replacement answer arrives", async () => {
    const {pi, sessionId, send, current} = await setup();
    await pi.appendConversation(sessionId, {requestText: "first"});
    await pi.appendConversation(sessionId, {requestText: "discard me"});
    await pi.chat.undo({sessionId});
    await expect(pi.chat.sendMessage({sessionId, contentParts: [{type: "text", text: "bad"}], modelReference: {...selectedModelReference, id: "missing"}})).rejects.toThrow(
      "not available"
    );
    expect(undoneContents(await current())).toHaveLength(1);
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => (start = resolve));
    const resume = new Promise<void>((resolve) => (release = resolve));
    const prompts: string[] = [];
    pi.faux.setResponses([
      async ({messages}) => {
        prompts.push(JSON.stringify(messages));
        start();
        await resume;
        return fauxAssistantMessage("new answer");
      },
    ]);
    const pending = send("replacement");
    try {
      await started;
      await waitUntil(async () => expect(undoneContents(await current())).toEqual([]));
      expect(prompts[0]).toContain("first");
      expect(prompts[0]).toContain("replacement");
      expect(prompts[0]).not.toContain("discard me");
      await expect(pi.chat.undo({sessionId})).rejects.toThrow("Session already has active work.");
    } finally {
      release();
      await pending;
    }
    await expect(pi.chat.redo({sessionId})).rejects.toThrow("No turn is available to redo.");
    expect(turnContents(await current())).toHaveLength(2);
  });

  it("navigates copied turns independently and moves the fork divider when the fork diverges earlier", async () => {
    const {pi, sessionId, current} = await setup();
    await pi.appendConversation(sessionId, {requestText: "first"});
    await pi.appendConversation(sessionId, {requestText: "second"});
    const source = turnIds(await current());
    const fork = await pi.sessions.fork({sessionId, turnId: source[1]!});
    const copied = await pi.chat.current(fork.id);
    const [first, second] = turnIds(copied);
    expect(copied.lastCopiedTurnId).toBe(second);
    const agent = {model: {provider: selectedModelReference.providerId, modelId: selectedModelReference.id}, thinkingLevel: selectedModelReference.thinkingLevel};
    await pi.chat.undo({sessionId: fork.id});
    expect(await pi.chat.current(fork.id)).toMatchObject({lastCopiedTurnId: first, agent});
    await pi.chat.undo({sessionId: fork.id});
    const empty = await pi.chat.current(fork.id);
    expect(empty.lastCopiedTurnId).toBeUndefined();
    expect(empty.agent).toMatchObject(agent);
    await pi.chat.redo({sessionId: fork.id});
    await pi.appendConversation(fork.id, {requestText: "replacement"});
    await pi.chat.stop(fork.id);
    const branched = await pi.chat.current(fork.id);
    expect(branched.lastCopiedTurnId).toBe(first);
    expect(undoneContents(branched)).toEqual([]);
    expect(turnIds(await current())).toEqual(source);
  });

  it("keeps post-compaction usage when navigating to an aborted turn", async () => {
    const {pi, sessionId, send, current} = await setup();
    await pi.appendConversation(sessionId);
    await pi.appendConversation(sessionId, {requestText: "x".repeat(selectedPiModel.contextWindow * 4)});
    pi.faux.setResponses([fauxAssistantMessage("Compacted summary."), assistantWithUsage("Valid response.", 25_000), assistantWithUsage("Aborted response.", 0, "aborted")]);
    await pi.chat.compact({sessionId, modelReference: selectedModelReference});
    const valid = await send("valid");
    const aborted = await send("abort");
    const tokens = aborted.session.context.usedTokens;
    expect(valid.session.context.usedTokens).toBeGreaterThan(0);
    expect(tokens).toBeGreaterThan(valid.session.context.usedTokens!);
    await pi.chat.undo({sessionId});
    await pi.chat.redo({sessionId});
    await waitUntil(async () => expect((await current()).context.usedTokens).toBe(tokens));
  });
});
