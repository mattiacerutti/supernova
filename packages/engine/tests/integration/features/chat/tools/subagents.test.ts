import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {getCurrentTools} from "@earendil-works/pi-ai";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import {expectGranted} from "@supernova/engine/lib/chord/principals";
import {createPiTestRuntime, fauxAssistantMessage as reply, fauxToolCall, selectedModelReference, waitUntil} from "@tests/support/test-runtime";
import {afterEach, expect, it} from "vitest";

const runtimes: Awaited<ReturnType<typeof createPiTestRuntime>>[] = [];
afterEach(async () => {
  for (const pi of runtimes.splice(0)) await pi.unregister();
});
async function setup() {
  const pi = await createPiTestRuntime();
  runtimes.push(pi);
  const {
    info: {id: sessionId},
  } = await pi.createSession();
  const send = () => pi.chat.sendMessage({sessionId, modelReference: selectedModelReference, contentParts: [{type: "text", text: "delegate"}]});
  const open = async (conversationId: number) => expectGranted(await pi.server.client.get(ChatService, {sessionId, conversationId}, ctx), "owner");
  return {pi, sessionId, send, open};
}
function script(code: string) {
  return reply(fauxToolCall("codemode", {code}, {id: "shared/call"}), {stopReason: "toolUse"});
}
function result(view: ChatView) {
  const message = view.entries.items.findLast((e) => e.kind === "pi.tool-result")?.model?.[0];
  if (message?.role !== "toolResult") throw new Error("Missing script result");
  return message;
}

it("stores the right target for each invocation, even after errors, and never gives rejected calls a link", async () => {
  const {pi, sessionId, send, open} = await setup();
  pi.faux.setResponses([
    script(
      `text(await tools.agent_models({}));for(const extra of [{model:'no/such'}, {tools:['missing']}, {schema:{$ref:'#/missing'}}, {schema:{type:'number'}}, {}])try{text(await tools.agent({label:'same',prompt:'inspect',...extra}))}catch(e){text(String(e))}`
    ),
    reply("bad"),
    reply("still bad"),
    reply("bad again"),
    reply("**only this**"),
    reply("done"),
  ]);
  await send();
  await pi.settled(sessionId);
  await pi.chat.stop(sessionId);
  const message = result(await pi.chat.current(sessionId));
  expect(message).toMatchObject({
    details: {
      calls: [
        {status: "ok"},
        {status: "error"},
        {status: "error"},
        {status: "error"},
        {status: "error", subject: {sessionId, label: "same", conversationId: expect.any(Number)}},
        {status: "ok", subject: {sessionId, label: "same", conversationId: expect.any(Number)}},
      ],
    },
  });
  const calls = (message?.details as {calls: {subject?: {conversationId?: number}}[]}).calls;
  expect(calls.slice(1, 4).some((c) => c.subject?.conversationId)).toBe(false);
  expect(calls[4]?.subject?.conversationId).not.toEqual(calls[5]?.subject?.conversationId);
  const output = JSON.stringify(message?.content);
  expect(output).toContain("anthropic/claude-sonnet");
  expect(output).toContain("**only this**");
  expect(output).not.toContain("still bad");
  const failed = await open(calls[4]!.subject!.conversationId!);
  try {
    expect(failed.view.value.entries.items.filter((e) => e.kind === "pi.assistant")).toHaveLength(3);
    await expect(failed.undo(ctx)).rejects.toThrow("no longer main");
  } finally {
    failed.release();
  }
});

it("narrows direct and script tools through recursive delegation and only returns final answer text", async () => {
  const {pi, sessionId, send} = await setup();
  const offered: string[][] = [];
  const results: string[] = [];
  pi.faux.setResponses([
    ({messages}) => {
      offered.push(getCurrentTools(messages).map((t) => t.name));
      return script(`return await tools.agent({prompt:'review',tools:['agent','codemode'],thinkingLevel:'off'})`);
    },
    ({messages}) => {
      offered.push(getCurrentTools(messages).map((t) => t.name));
      return script(
        `text('write' in tools);try{await tools.agent({prompt:'invalid',tools:['write']})}catch(e){text(String(e))}return await tools.agent({prompt:'nested',tools:[]})`
      );
    },
    ({messages}) => {
      offered.push(getCurrentTools(messages).map((t) => t.name));
      return reply("private nested answer");
    },
    ({messages}) => {
      results.push(JSON.stringify(messages.at(-1)));
      return reply("**final answer**");
    },
    ({messages}) => {
      results.push(JSON.stringify(messages.at(-1)));
      return reply("parent done");
    },
  ]);
  await send();
  await pi.settled(sessionId);
  expect(offered[0]).toContain("write");
  expect(offered[0]).not.toContain("agent");
  expect(offered[0]).not.toContain("agent_models");
  expect(offered.slice(1)).toEqual([["codemode"], []]);
  expect(results[0]).toMatch(/false.*Cannot delegate tool: write.*private nested answer/);
  expect(results[1]).toContain("**final answer**");
  expect(results[1]).not.toContain("private nested answer");
});

it("keeps completed links across a restart, then recovers both targets when the parent stops", async () => {
  const {pi, sessionId, send, open} = await setup();
  const held = async (signal?: AbortSignal) => {
    if (!signal?.aborted) await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), {once: true}));
    return reply("interrupted");
  };
  pi.faux.setResponses([script(`for(const prompt of ['one','two']) await tools.agent({prompt,label:'same'})`), reply("first"), (_, options) => held(options?.signal)]);
  await send();
  async function links() {
    const {live} = await pi.chat.current(sessionId);
    const [one, two] = live.nestedTools ?? [];
    const details = live.tools?.[0]?.details as {links?: Record<number, {conversationId: number}>} | undefined;
    const first = one && details?.links?.[one.taskId]?.conversationId;
    const second = (two?.details as {conversationId?: number} | undefined)?.conversationId;
    expect(first).toBeTypeOf("number");
    expect(second).toBeTypeOf("number");
    return [first!, second!];
  }
  await waitUntil(async () => {
    await links();
  });
  const before = await links();
  await pi.chat.stop(sessionId);
  pi.faux.setResponses([(_, options) => held(options?.signal)]);
  await waitUntil(async () => expect(await links()).toEqual(before));
  const child = await open(before[0]!);
  try {
    expect(JSON.stringify(child.view.value.entries)).toContain("first");
  } finally {
    child.release();
  }
  await pi.sessions.abort({sessionId});
  await pi.settled(sessionId);
  await pi.chat.stop(sessionId);
  expect(result(await pi.chat.current(sessionId))).toMatchObject({isError: true, details: {calls: before.map((conversationId) => ({subject: {conversationId}}))}});
});
