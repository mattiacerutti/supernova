import {getCurrentSystemMessage, getCurrentTools} from "@earendil-works/pi-ai";
import {afterEach, describe, expect, it} from "vitest";
import {cleanupTempDirs} from "@tests/support/async";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference} from "@tests/support/test-runtime";

describe("live settings", () => {
  const dirs: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
    cleanupTempDirs(dirs);
  });

  it("switches code mode and its prompt together without removing direct coding tools", async () => {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());
    const {info} = await pi.createSession();
    const requests: {tools: string[]; prompt: boolean}[] = [];
    for (const settings of [{}, {codemode: false}, {codemode: true}]) {
      pi.setSettings(settings);
      pi.faux.setResponses([
        ({messages}) => {
          requests.push({tools: getCurrentTools(messages).map((tool) => tool.name), prompt: Boolean(getCurrentSystemMessage(messages)?.sections?.codemode)});
          return fauxAssistantMessage("Done.");
        },
      ]);
      await pi.sendMessage({message: "Check tools", modelReference: selectedModelReference, sessionId: info.id});
    }
    expect(requests.map(({prompt}) => prompt)).toEqual([true, false, true]);
    expect(requests.map(({tools}) => tools.includes("codemode"))).toEqual([true, false, true]);
    for (const {tools} of requests) expect(tools).toEqual(expect.arrayContaining(["read", "edit", "write", "bash", "web_fetch"]));
  });

  it("applies a settings.json edit to an open session's next turn, without reopening it", async () => {
    const pi = await createPiTestRuntime({settings: {shellCommandPrefix: "export GREETING=before"}});
    cleanups.push(() => pi.unregister());
    const {info} = await pi.createSession();
    const run = (marker: string) => {
      pi.faux.setResponses([
        fauxAssistantMessage({type: "toolCall", id: `call-${marker}`, name: "bash", arguments: {command: "echo $GREETING"}}, {stopReason: "toolUse"}),
        (context) => fauxAssistantMessage(JSON.stringify(context.messages.at(-1))),
      ]);
      return pi.sendMessage({message: marker, modelReference: selectedModelReference, sessionId: info.id});
    };

    const first = await run("one");
    expect(JSON.stringify(first.session.entries.items.at(-1))).toContain("before");
    pi.setSettings({shellCommandPrefix: "export GREETING=after"});
    const second = await run("two");
    expect(JSON.stringify(second.session.entries.items.at(-1))).toContain("after");
  });
});
