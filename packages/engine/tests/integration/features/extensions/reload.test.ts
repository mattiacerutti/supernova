import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents} from "@tests/support/test-runtime";

describe("reloading extensions in open sessions", () => {
  const runtimes: Array<{unregister: () => Promise<void>}> = [];

  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()?.unregister();
  });

  it("reloads an idle session's extensions and continues the conversation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "supernova-reload-"));
    const extensionPath = join(dir, "counter.ts");
    const logPath = join(dir, "log.txt");
    writeFileSync(logPath, "");
    writeFileSync(
      extensionPath,
      `import {appendFileSync} from "node:fs";
export default function (pi) {
  appendFileSync(${JSON.stringify(logPath)}, "load\\n");
  pi.on("session_start", () => appendFileSync(${JSON.stringify(logPath)}, "start\\n"));
  pi.on("session_shutdown", (event) => appendFileSync(${JSON.stringify(logPath)}, "stop:" + event.reason + "\\n"));
}`
    );
    const pi = await createPiTestRuntime({extensionPaths: [extensionPath]});
    runtimes.push({unregister: async () => (await pi.unregister(), rmSync(dir, {recursive: true, force: true}))});
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    pi.faux.setResponses([fauxAssistantMessage("First."), fauxAssistantMessage("Second.")]);

    await pi.sendMessage({message: "One", modelReference: selectedModelReference, sessionId: info.id});
    await pi.chat.reloadExtensions();
    const second = await pi.sendMessage({message: "Two", modelReference: selectedModelReference, sessionId: info.id});

    // A reload stops the session's extensions and starts them again; the project's load is cached until an update.
    expect(readFileSync(logPath, "utf8").trim().split("\n")).toEqual(["load", "start", "stop:reload", "start"]);
    expect(turnContents(second.session)).toEqual([[{text: "Existing request", type: "text"}], [{text: "One", type: "text"}], [{text: "Two", type: "text"}]]);
    expect(second.error).toBeNull();
  });

  it("lets an active turn finish while extensions reload", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    let releaseProvider: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      pi.faux.setResponses([
        async () => {
          resolve();
          await new Promise<void>((release) => {
            releaseProvider = release;
          });
          return fauxAssistantMessage("Finished.");
        },
        fauxAssistantMessage("After reload."),
      ]);
    });

    try {
      await pi.chat.sendMessage({contentParts: [{text: "Long task", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
      await providerStarted;
      await pi.chat.reloadExtensions();
      releaseProvider?.();
      await pi.settled(info.id);
    } finally {
      releaseProvider?.();
    }
    expect(pi.lastError(info.id)).toBeNull();

    const next = await pi.sendMessage({message: "Next", modelReference: selectedModelReference, sessionId: info.id});
    expect(turnContents(next.session)).toHaveLength(3);
  });
});
