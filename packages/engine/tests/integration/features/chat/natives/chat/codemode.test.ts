import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {awaitWithContext} from "@earendil-works/chord/context";
import {fauxAssistantMessage, fauxToolCall} from "@earendil-works/pi-ai";
import {NodeExecutionEnv} from "@earendil-works/pi-durable/env/node";
import {expect, it, vi} from "vitest";
import {gate} from "@tests/support/async";
import {assistantTexts, createPiTestRuntime, selectedModelReference, waitUntil} from "@tests/support/test-runtime";

it("resumes a script after the session host closes without repeating a completed write", async () => {
  const pi = await createPiTestRuntime();
  const reading = gate();
  const resume = gate();
  const open = NodeExecutionEnv.prototype.openBinaryReader;
  const held = vi.spyOn(NodeExecutionEnv.prototype, "openBinaryReader").mockImplementationOnce(async function (this: NodeExecutionEnv, path, options, context) {
    reading.release();
    await awaitWithContext(resume.wait, context);
    return open.call(this, path, options, context);
  });
  try {
    const {info} = await pi.createSession();
    const code = `await tools.write({path: "note", content: "initial"});
      try { await tools.read({path: "note"}) } catch {}
      return "script finished";`;
    pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("codemode", {code}), {stopReason: "toolUse"}), fauxAssistantMessage("Done.")]);
    await pi.chat.sendMessage({sessionId: info.id, contentParts: [{type: "text", text: "Run script"}], modelReference: selectedModelReference});
    await reading.wait;
    await pi.chat.stop(info.id);
    const file = join(info.cwd, "note");
    expect(await readFile(file, "utf8")).toBe("initial");
    await writeFile(file, "changed while offline");
    await waitUntil(async () => expect(assistantTexts(await pi.chat.current(info.id))).toContain("Done."));
    await pi.settled(info.id);
    const result = (await pi.readCommitted(info.id))?.recentEntries.find((entry) => entry.kind === "pi.tool-result");
    expect(JSON.stringify(result?.model)).toContain("script finished");
    expect(await readFile(file, "utf8")).toBe("changed while offline");
  } finally {
    resume.release();
    held.mockRestore();
    await pi.unregister();
  }
});
