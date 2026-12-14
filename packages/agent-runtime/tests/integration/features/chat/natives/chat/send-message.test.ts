import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtempSync, rmSync} from "node:fs";
import {readFile, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fauxProvider} from "@earendil-works/pi-ai";
import {estimateMessageTokens} from "@earendil-works/pi-ai/utils/estimate";
import {Transcript} from "@supernova/agent-runtime/features/chat/natives/transcript";
import {afterEach, describe, expect, it, vi} from "vitest";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {FileCheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {SessionStatuses} from "@supernova/contracts/services/sessions/services";
import {
  assistantTexts,
  createPiTestRuntime,
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  imageAttachment,
  selectedModelReference,
  selectedPiModel,
  turnContents,
  turnIds,
  waitUntil,
} from "@tests/support/test-runtime";

const execFilePromise = promisify(execFile);

async function git(cwd: string, args: readonly string[]): Promise<void> {
  await execFilePromise("git", [...args], {cwd, encoding: "utf8"});
}

async function createGitProject(): Promise<string> {
  const projectPath = mkdtempSync(join(tmpdir(), "supernova-send-message-git-"));
  await git(projectPath, ["init"]);
  await git(projectPath, ["config", "user.email", "test@example.com"]);
  await git(projectPath, ["config", "user.name", "Test User"]);
  await writeFile(join(projectPath, "file.txt"), "before\n");
  await git(projectPath, ["add", "."]);
  await git(projectPath, ["commit", "-m", "initial"]);
  return projectPath;
}

function shownToolCalls(versions: readonly ChatDocument[]): Array<{readonly name: string; readonly arguments: Record<string, unknown>}> {
  return versions.flatMap((session) => {
    const partial = session.live.generation?.message;
    const messages = [...session.entries.items.flatMap((entry) => entry.model ?? []), ...(partial ? [partial] : [])];
    return messages.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part] : [])) : []));
  });
}

function activities(board: readonly SessionStatuses[], sessionId: string): string[] {
  return board.map((value) => value.sessions[sessionId]?.activity ?? "idle").filter((activity, index, all) => activity !== all[index - 1]);
}

function compactionsSeen(versions: readonly ChatDocument[]) {
  return {
    pending: versions.some((session) => (session.live.compactions ?? []).some((compaction) => compaction.blocking)),
    summaries: versions.at(-1)!.entries.items.filter((entry) => entry.kind === "pi.compaction"),
  };
}

describe("sending messages", () => {
  const runtimes: Array<{unregister: () => Promise<void>}> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()?.unregister();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, {force: true, recursive: true});
  });

  it("streams the run as replicated pi-durable state, ending idle with the answer in its entries", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    pi.faux.setResponses([fauxAssistantMessage([fauxThinking("Checking the workspace"), fauxText("Done.")])]);
    const before = await pi.sessions.get({sessionId: info.id});

    const {board, session, versions} = await pi.sendMessage({message: "Fix it", modelReference: selectedModelReference, sessionId: info.id});

    expect(session.agent).toMatchObject({model: {modelId: "claude-sonnet", provider: "anthropic"}, thinkingLevel: "high"});
    expect(activities(board, info.id)).toEqual(["idle", "running", "idle"]);
    expect(session).toEqual(await pi.sessions.get({sessionId: info.id}));
    const running = versions.find((version) => version.runStart !== undefined);
    expect(userEntryData(running?.entries.items.find((entry) => entry.id === running.runStart))?.contentParts).toEqual([{text: "Fix it", type: "text"}]);
    expect(turnContents(session)).toEqual([[{text: "Existing request", type: "text"}], [{text: "Fix it", type: "text"}]]);
    expect(assistantTexts(session)).toEqual(["Existing response", "Done."]);
    const answer = session.entries.items.at(-1)?.model?.[0];
    expect(answer?.role === "assistant" && answer.content.map((part) => part.type)).toEqual(["thinking", "text"]);
    expect(session.live.run).toBeUndefined();
    expect(session.runStart).toBeUndefined();
    // While it runs the context grows by the new prompt; the measure settles a moment after each commit.
    const lastRunning = versions.findLast((version) => version.runStart !== undefined);
    expect(lastRunning?.context.usedTokens).toBeGreaterThan(before.context.usedTokens!);
  });

  it("reveals each tool's completed inputs while later calls are still streaming", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([
      fauxAssistantMessage(
        [
          {type: "toolCall", id: "call-1", name: "read", arguments: {path: "one.ts"}},
          {type: "toolCall", id: "call-2", name: "read", arguments: {path: "two.ts"}},
        ],
        {stopReason: "toolUse"}
      ),
      fauxAssistantMessage("Done."),
    ]);

    const {session, versions} = await pi.sendMessage({message: "Read both files", modelReference: selectedModelReference, sessionId: info.id});

    // Partials are coalesced by the engine; the client hides a streaming partial's last call, every other call is whole.
    expect(shownToolCalls(versions).map((call) => call.name)).toContain("read");
    expect(shownToolCalls([session]).map((call) => call.arguments)).toEqual([{path: "one.ts"}, {path: "two.ts"}]);
    expect(session.entries.items.filter((entry) => entry.kind === "pi.tool-result")).toHaveLength(2);
  });

  it("advances catalog time for tool entries before settlement but keeps the running turn's send time", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    let releaseTool!: () => void;
    let releaseAnswer!: () => void;
    const toolRound = new Promise<void>((resolve) => (releaseTool = resolve));
    const answer = new Promise<void>((resolve) => (releaseAnswer = resolve));
    const seen = await pi.observe(info.id);
    pi.faux.setResponses([
      async () => {
        await toolRound;
        return fauxAssistantMessage([{type: "toolCall", id: "one", name: "read", arguments: {path: "missing.txt"}}], {stopReason: "toolUse"});
      },
      async () => {
        await answer;
        return fauxAssistantMessage("Done.");
      },
    ]);
    try {
      await pi.chat.sendMessage({sessionId: info.id, contentParts: [{type: "text", text: "Read the file"}], modelReference: selectedModelReference});
      await waitUntil(() => expect(seen.board.at(-1)?.sessions[info.id]?.activeTurnSentAt).toBeDefined());
      const sentAt = seen.board.at(-1)!.sessions[info.id]!.activeTurnSentAt!;
      await waitUntil(async () => expect((await pi.store.find(info.id))!.updatedAt >= sentAt).toBe(true));
      const before = (await pi.store.find(info.id))!.updatedAt;
      releaseTool();
      await waitUntil(() => expect(seen.versions.at(-1)?.entries.items.some((entry) => entry.kind === "pi.tool-result")).toBe(true));
      await waitUntil(async () => expect((await pi.store.find(info.id))!.updatedAt > before).toBe(true));
      expect(seen.board.at(-1)?.sessions[info.id]).toMatchObject({activity: "running", activeTurnSentAt: sentAt});
    } finally {
      releaseTool();
      releaseAnswer();
      seen.stop();
    }
    await pi.settled(info.id);
  });

  it("keeps the session untitled without persisting a fallback when title generation fails", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    vi.spyOn(pi.titles, "next").mockRejectedValue(new Error("Title generation failed"));
    pi.faux.setResponses([fauxAssistantMessage("Done.")]);

    await pi.sendMessage({message: "Fix the flaky tests", modelReference: selectedModelReference, sessionId: info.id});

    expect((await pi.store.find(info.id))!.title).toBeUndefined();
    expect(await pi.sessions.record({sessionId: info.id})).toMatchObject({title: "Untitled session"});
  });

  it("sends authored text and images to the provider while displaying authored content parts", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    const contentParts = [
      {text: "Review ", type: "text" as const},
      {id: "ref-1", kind: "file" as const, name: "file.ts", type: "reference" as const, value: "@src/file.ts"},
      imageAttachment,
    ];
    let providerUserContent: unknown;
    pi.faux.setResponses([
      (context) => {
        providerUserContent = context.messages.find((message) => message.role === "user")?.content;
        return fauxAssistantMessage("Reviewed.");
      },
    ]);

    const {session} = await pi.sendMessage({contentParts, modelReference: selectedModelReference, sessionId: info.id});

    expect(providerUserContent).toEqual([
      {text: "Review @src/file.ts", type: "text"},
      {data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", mimeType: "image/png", type: "image"},
    ]);
    // Authored parts are stored without the image payload; pi-durable's user entry carries the image.
    expect(turnContents(session)).toMatchObject([
      [
        {text: "Review ", type: "text"},
        {id: "ref-1", kind: "file", value: "@src/file.ts"},
        {id: "image-1", type: "attachment"},
      ],
    ]);
    expect(turnContents(session)[0]?.[2]).not.toHaveProperty("contentBase64");
    expect(session.entries.items[0]?.model?.[0]).toMatchObject({role: "user", content: expect.arrayContaining([expect.objectContaining({type: "image", mimeType: "image/png"})])});
    expect(assistantTexts(session)).toEqual(["Reviewed."]);
  });

  it("applies settings.json's thinking budgets and WebSocket connect timeout to turns and compactions, and edits to the next request", async () => {
    const pi = await createPiTestRuntime({settings: {thinkingBudgets: {high: 4096}, websocketConnectTimeoutMs: 7000, compaction: {enabled: false}}});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    const seen: unknown[] = [];
    const answer = (text: string) => (_context: unknown, options: {readonly thinkingBudgets?: unknown; readonly websocketConnectTimeoutMs?: unknown} | undefined) => {
      seen.push({thinkingBudgets: options?.thinkingBudgets, websocketConnectTimeoutMs: options?.websocketConnectTimeoutMs});
      return fauxAssistantMessage(text);
    };
    pi.faux.setResponses([answer("First.")]);
    await pi.sendMessage({message: "One", modelReference: selectedModelReference, sessionId: info.id, captureCheckpoints: false});
    // Enough history that the compaction has something to summarize.
    await pi.appendConversation(info.id, {requestText: "x".repeat(selectedPiModel.contextWindow * 4), assistantText: "Old response."});

    pi.setSettings({thinkingBudgets: {high: 8192}, compaction: {enabled: false}});
    pi.faux.setResponses([answer("Summary.")]);
    await pi.chat.compact({sessionId: info.id, modelReference: selectedModelReference});

    expect(seen).toEqual([
      {thinkingBudgets: {high: 4096}, websocketConnectTimeoutMs: 7000},
      {thinkingBudgets: {high: 8192}, websocketConnectTimeoutMs: undefined},
    ]);
  });

  it("gives the model each selected skill once and text attachments escaped, but stores only what the user wrote", async () => {
    const skill = {
      baseDir: "/skills/demo",
      description: "demo skill",
      disableModelInvocation: false,
      filePath: "/skills/demo/SKILL.md",
      name: "demo",
      sourceInfo: {origin: "top-level" as const, path: "/skills/demo/SKILL.md", scope: "project" as const, source: "test"},
    };
    const pi = await createPiTestRuntime({skills: [skill], skillContentByPath: {[skill.filePath]: "---\nname: demo\n---\n\nUse cobalt.\n"}});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    const notes = {
      contentBase64: Buffer.from("Use <tag> & 'quote'").toString("base64"),
      id: "text-1",
      kind: "text" as const,
      mime: "text/plain",
      name: `a&b<'".txt`,
      size: 19,
      type: "attachment" as const,
    };
    const contentParts = [
      {text: "Use ", type: "text" as const},
      {id: "skill-1", kind: "skill" as const, name: "Demo", type: "reference" as const, value: "demo"},
      {text: " and ", type: "text" as const},
      {id: "skill-2", kind: "skill" as const, name: "Demo", type: "reference" as const, value: "demo"},
      {id: "skill-3", kind: "skill" as const, name: "Gone", type: "reference" as const, value: "uninstalled"},
      notes,
      imageAttachment,
    ];
    let prompt: unknown;
    pi.faux.setResponses([
      (context) => {
        prompt = context.messages.find((message) => message.role === "user")?.content;
        return fauxAssistantMessage("Done.");
      },
    ]);

    const {session} = await pi.sendMessage({contentParts, modelReference: selectedModelReference, sessionId: info.id});

    expect(prompt).toEqual([
      {
        text: [
          "Use demo and demouninstalled",
          "<skill>\n<name>demo</name>\n<path>/skills/demo/SKILL.md</path>\n---\nname: demo\n---\n\nUse cobalt.\n</skill>",
          `<attachment id="text-1" name="a&amp;b&lt;&apos;&quot;.txt" mime="text/plain" size="19">\nUse &lt;tag&gt; &amp; &apos;quote&apos;\n</attachment>`,
        ].join("\n\n"),
        type: "text",
      },
      {data: imageAttachment.contentBase64, mimeType: "image/png", type: "image"},
    ]);
    // The turn shows what was authored; neither attachment's bytes are kept in it.
    const stored = (part: typeof notes | typeof imageAttachment) => Object.fromEntries(Object.entries(part).filter(([key]) => key !== "contentBase64"));
    expect(turnContents(session)).toEqual([[...contentParts.slice(0, 5), stored(notes), stored(imageAttachment)]]);
  });

  it("streams a pending auto-compaction in pi.live and commits its summary entry", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id, {requestText: "Older request", assistantText: "Older response."});
    // Sized to cross the compaction threshold but stay under the window, so the engine compacts before the request
    // rather than on overflow; the text's token estimate is the engine's (`estimateMessageTokens`).
    // Earlier turns with automatic compaction off, so none compacts before the run this test watches.
    pi.setSettings({compaction: {enabled: false}});
    const request = "x".repeat(Math.floor((selectedPiModel.contextWindow - 20_000) * 3.5));
    await pi.appendConversation(info.id, {requestText: request, assistantText: "Old response."});
    expect(estimateMessageTokens({role: "user", content: request, timestamp: 0})).toBeLessThan(selectedPiModel.contextWindow);
    // The context now sits below the window but within the reserve: the next request crosses the threshold.
    pi.setSettings({compaction: {enabled: true, reserveTokens: selectedPiModel.contextWindow - 100_000}});
    // The engine compacts before the request once the estimate crosses the threshold, so the summary comes first.
    pi.faux.setResponses([fauxAssistantMessage("Compacted summary."), fauxAssistantMessage("Done.")]);

    const {board, versions} = await pi.sendMessage({message: "Continue", modelReference: selectedModelReference, sessionId: info.id});
    const seen = compactionsSeen(versions);

    expect(seen.pending).toBe(true);
    expect(activities(board, info.id)).toContain("compacting");
    expect(JSON.stringify(seen.summaries)).toContain("Compacted summary.");
    expect(assistantTexts(versions.at(-1)!).at(-1)).toBe("Done.");
  });

  it("keeps pre-prompt compaction in the submitted turn", async () => {
    const pi = await createPiTestRuntime({settings: {compaction: {enabled: false}}});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id, {requestText: "Older request", assistantText: "Older response."});
    await pi.appendConversation(info.id, {requestText: "x".repeat(selectedPiModel.contextWindow * 4), assistantText: "Large previous response"});
    pi.setSettings({compaction: {enabled: true, reserveTokens: 1000}});
    pi.faux.setResponses([fauxAssistantMessage("Pre-prompt compacted summary."), fauxAssistantMessage("Response after pre-prompt compaction.")]);

    const {session, versions} = await pi.sendMessage({message: "Continue after pre-prompt compaction", modelReference: selectedModelReference, sessionId: info.id});
    const seen = compactionsSeen(versions);
    const userIndex = session.entries.items.findIndex((entry) =>
      userEntryData(entry)?.contentParts.some((part) => part.type === "text" && part.text === "Continue after pre-prompt compaction")
    );
    const summaryIndex = session.entries.items.findIndex((entry, index) => index > userIndex && entry.kind === "pi.compaction");

    expect(seen.pending).toBe(true);
    // The summary follows the turn's user entry, so it renders inside the submitted turn.
    expect(userIndex).toBeGreaterThanOrEqual(0);
    expect(summaryIndex).toBeGreaterThan(userIndex);
    expect(JSON.stringify(session.entries.items[summaryIndex])).toContain("Pre-prompt compacted summary.");
    expect(assistantTexts(session).at(-1)).toBe("Response after pre-prompt compaction.");
  });

  it("keeps one open session across commands and reopens it from its file", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage("First response."), fauxAssistantMessage("Second response."), fauxAssistantMessage("Third response.")]);

    await pi.sendMessage({message: "first", modelReference: selectedModelReference, sessionId: info.id});
    await pi.sendMessage({message: "second", modelReference: selectedModelReference, sessionId: info.id});
    const loadsBefore = pi.loadCount;
    const {session} = await pi.sendMessage({message: "third", modelReference: selectedModelReference, sessionId: info.id});
    expect(pi.loadCount).toBe(loadsBefore);

    // The session's host stops and its file closes; the next read starts it again from the file.
    await pi.chat.release({sessionId: info.id, workspacePath: pi.defaultProjectRoot});
    const reopened = await pi.sessions.get({sessionId: info.id});
    expect(reopened.entries).toEqual(session.entries);
    expect(turnContents(reopened)).toEqual([[{text: "first", type: "text"}], [{text: "second", type: "text"}], [{text: "third", type: "text"}]]);
  });

  it("records one checkpoint per git-backed turn, captured before its first model request and none after it", async () => {
    const projectPath = await createGitProject();
    tempDirs.push(projectPath);
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession(projectPath);
    pi.faux.setResponses([
      async () => {
        await writeFile(join(projectPath, "file.txt"), "after\n");
        await writeFile(join(projectPath, "created.txt"), "created\n");
        return fauxAssistantMessage("Changed files.");
      },
    ]);

    await pi.sendMessage({message: "change files", modelReference: selectedModelReference, sessionId: info.id});

    const [record] = await pi.turnRecords(info.id);

    expect(record).toMatchObject({before: {status: "captured", sessionId: info.id}});
    expect(record?.after).toBeUndefined();
    await expect(readFile(join(projectPath, "file.txt"), "utf8")).resolves.toBe("after\n");
  });

  it("skips the capture and records a disabled checkpoint when the payload turns capture off", async () => {
    let captureCount = 0;
    const checkpointStore: CheckpointStore = {
      capture: async () => {
        captureCount++;
      },
      deleteSession: async () => undefined,
      restore: async () => undefined,
    };
    const pi = await createPiTestRuntime({checkpointStore});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage("Changed files.")]);

    const {error} = await pi.sendMessage({captureCheckpoints: false, message: "change files", modelReference: selectedModelReference, sessionId: info.id});

    expect(captureCount).toBe(0);
    expect(error).toBeNull();
    expect(await pi.turnRecords(info.id)).toEqual([{capture: false, before: expect.objectContaining({status: "disabled"})}]);
  });

  it("runs the turn with an uncovered checkpoint when its capture fails", async () => {
    const checkpointStore: CheckpointStore = {
      capture: async () => {
        throw new Error("Sensitive Git failure");
      },
      deleteSession: async () => undefined,
      restore: async () => undefined,
    };
    const pi = await createPiTestRuntime({checkpointStore});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage("Changed files.")]);

    const {error, session} = await pi.sendMessage({message: "change files", modelReference: selectedModelReference, sessionId: info.id});

    expect(error).toBeNull();
    expect(await pi.turnRecords(info.id)).toEqual([{capture: true, before: expect.objectContaining({status: "failed"})}]);
    expect(turnContents(session).at(-1)).toEqual([{text: "change files", type: "text"}]);
    expect(pi.faux.state.callCount).toBe(1);
  });

  it("captures once per turn, before the first model request, however many tool rounds the run takes", async () => {
    let requestsAtCapture: number[] = [];
    const pi = await createPiTestRuntime({
      checkpointStore: {
        capture: async () => {
          requestsAtCapture = [...requestsAtCapture, pi.faux.state.callCount];
        },
        deleteSession: async () => undefined,
        restore: async () => undefined,
      },
    });
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage(fauxToolCall("read", {path: "missing.txt"}), {stopReason: "toolUse"}), fauxAssistantMessage("Read it.")]);

    await pi.sendMessage({message: "read", modelReference: selectedModelReference, sessionId: info.id});

    expect(pi.faux.state.callCount).toBe(2);
    expect(requestsAtCapture).toEqual([0]);
  });

  it("records the turn's checkpoint once when the server stops during its capture", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-capture-restart-"));
    const projectPath = await createGitProject();
    tempDirs.push(root, projectPath);
    const files = new FileCheckpointStore(join(root, "checkpoint-files"));
    let captureStarted!: () => void;
    const started = new Promise<void>((resolve) => (captureStarted = resolve));
    const first = await createPiTestRuntime({
      root,
      checkpointStore: {
        capture: () => {
          captureStarted();
          return new Promise(() => undefined);
        },
        deleteSession: (input) => files.deleteSession(input),
        restore: (input) => files.restore(input),
      },
    });
    const {info} = await first.createSession(projectPath);
    first.faux.setResponses([fauxAssistantMessage("never")]);
    await first.chat.sendMessage({contentParts: [{text: "change", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    await started;
    expect(first.faux.state.callCount).toBe(0);
    await first.unregister();

    const captured: string[] = [];
    const second = await createPiTestRuntime({
      root,
      checkpointStore: {
        capture: async (input) => {
          captured.push(input.checkpointId);
          await files.capture(input);
        },
        deleteSession: (input) => files.deleteSession(input),
        restore: (input) => files.restore(input),
      },
    });
    try {
      second.faux.setResponses([fauxAssistantMessage("Recovered.")]);
      await second.sessions.get({sessionId: info.id});
      await waitUntil(async () => expect(assistantTexts(await second.sessions.get({sessionId: info.id}))).toContain("Recovered."), {timeoutMs: 20_000});
      await second.settled(info.id);

      const turnId = turnIds(await second.chat.current(info.id))[0]!;
      expect(captured).toEqual([`turn-${turnId}`]);
      expect(await second.turnRecords(info.id)).toEqual([{capture: true, before: {checkpointId: `turn-${turnId}`, sessionId: info.id, status: "captured"}}]);
    } finally {
      await second.unregister();
    }
  });

  it("keeps overflow compaction continuation in the same live turn", async () => {
    const pi = await createPiTestRuntime({settings: {compaction: {enabled: true, keepRecentTokens: 16}}});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id, {requestText: "Older request", assistantText: "Older response."});
    // Keep pre-prompt estimation below the threshold so the provider error triggers recovery.
    await pi.appendConversation(info.id, {requestText: "Recent request ".repeat(20), assistantText: "Old response."});
    pi.faux.setResponses([
      fauxAssistantMessage("", {errorMessage: "prompt is too long", stopReason: "error"}),
      fauxAssistantMessage("Compacted overflow summary."),
      fauxAssistantMessage("Continued after compaction."),
    ]);

    const {session, versions} = await pi.sendMessage({message: "Fix overflow", modelReference: selectedModelReference, sessionId: info.id});
    const userIndex = session.entries.items.findIndex((entry) => userEntryData(entry)?.contentParts.some((part) => part.type === "text" && part.text === "Fix overflow"));
    const after = session.entries.items.slice(userIndex + 1);

    expect(compactionsSeen(versions).pending).toBe(true);
    // The summary and the continuation both follow the turn's user entry, with no other turn between.
    expect(after.some((entry) => entry.kind === "pi.compaction" && JSON.stringify(entry).includes("Compacted overflow summary."))).toBe(true);
    expect(assistantTexts({entries: {items: after, remaining: 0, precedingEntryId: session.entries.items[userIndex]!.id}}).at(-1)).toBe("Continued after compaction.");
    expect(after.some((entry) => userEntryData(entry) !== undefined)).toBe(false);
  });

  it("rejects an unavailable model without leaving the session locked", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();

    await expect(pi.sendMessage({message: "Fix it", modelReference: {...selectedModelReference, id: "missing-model"}, sessionId: info.id})).rejects.toThrow(
      "Selected model is not available."
    );

    pi.faux.setResponses([fauxAssistantMessage("Recovered.")]);
    await pi.sendMessage({message: "Try again", modelReference: selectedModelReference, sessionId: info.id});
    expect(pi.faux.state.callCount).toBe(1);
  });

  it("rejects a registered model whose provider has no credentials with an auth error before any provider work", async () => {
    const locked = fauxProvider({
      api: selectedPiModel.api,
      provider: "unauthenticated",
      models: [{id: "locked-model", name: "Locked Model", contextWindow: selectedPiModel.contextWindow, maxTokens: selectedPiModel.maxTokens}],
    });
    // No credential and no ambient key: the provider is listed but not configured.
    const pi = await createPiTestRuntime({providers: [{...locked.provider, name: "Unauthenticated", auth: {apiKey: {name: "Key", resolve: async () => undefined}}}]});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    expect(pi.models.getModel("unauthenticated", "locked-model")).toBeDefined();
    expect(pi.providers.available().some((model) => model.provider === "unauthenticated")).toBe(false);

    await expect(
      pi.sendMessage({message: "Fix it", modelReference: {id: "locked-model", providerId: "unauthenticated", thinkingLevel: "off"}, sessionId: info.id})
    ).rejects.toThrow("No API key for unauthenticated/locked-model");
    expect(pi.faux.state.callCount).toBe(0);

    pi.faux.setResponses([fauxAssistantMessage("Recovered.")]);
    await pi.sendMessage({message: "Try again", modelReference: selectedModelReference, sessionId: info.id});
    expect(pi.faux.state.callCount).toBe(1);
  });

  it("rejects the command when the session cannot be found", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);

    await expect(pi.sendMessage({message: "Fix it", modelReference: selectedModelReference, sessionId: "missing-session"})).rejects.toThrow("Session not found.");
    expect(pi.faux.state.callCount).toBe(0);
  });

  it("does not prompt the model when aborted during message preparation", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    // Preparation reads the session's skills; holding that read open holds the send before it prompts the model.
    let completePreparation: (() => void) | undefined;
    const preparationStarted = new Promise<void>((resolveStarted) => {
      vi.spyOn(pi.resources, "listSkills").mockImplementation(
        () =>
          new Promise((resolveSkills) => {
            completePreparation = () => resolveSkills([]);
            resolveStarted();
          })
      );
    });
    pi.faux.setResponses([fauxAssistantMessage("Should not run.")]);

    const sendRun = pi.chat.sendMessage({
      contentParts: [
        {text: "Use ", type: "text"},
        {id: "skill-1", kind: "skill", name: "anything", type: "reference", value: "anything"},
      ],
      modelReference: selectedModelReference,
      sessionId: info.id,
    });

    await preparationStarted;
    await pi.chat.abort({sessionId: info.id});
    completePreparation?.();
    await expect(sendRun).rejects.toThrow("Session was cancelled.");

    expect(pi.faux.state.callCount).toBe(0);
  });

  it("shows the running turn in reads and settles idle after aborting an active provider request", async () => {
    const pi = await createPiTestRuntime();
    runtimes.push(pi);
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    let providerSignal: AbortSignal | undefined;
    let releaseProvider: (() => void) | undefined;
    const providerStarted = new Promise<void>((resolve) => {
      pi.faux.setResponses([
        async (_context, options) => {
          providerSignal = options?.signal;
          resolve();
          await new Promise<void>((release) => {
            releaseProvider = release;
          });
          return fauxAssistantMessage("Done.");
        },
      ]);
    });
    const observation = await pi.observe(info.id);
    try {
      const run = pi.chat.sendMessage({contentParts: [{text: "Fix it", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
      await providerStarted;
      const running = await pi.sessions.get({sessionId: info.id});
      expect(running.live.run).toBeDefined();
      expect(turnContents(running)).toEqual([[{text: "Existing request", type: "text"}], [{text: "Fix it", type: "text"}]]);

      const abortRun = pi.chat.abort({sessionId: info.id});
      await waitUntil(() => expect(activities(observation.board, info.id)).toContain("running"));
      await waitUntil(() => expect(providerSignal?.aborted).toBe(true));
      releaseProvider?.();
      await abortRun;
      await run;
    } finally {
      releaseProvider?.();
      observation.stop();
    }

    expect(providerSignal?.aborted).toBe(true);
    await pi.settled(info.id);
    expect((await pi.sessions.get({sessionId: info.id})).live.run).toBeUndefined();
  });
});

describe("observing a run", () => {
  it("lets an observer that subscribed mid-run follow the replicated state to the server's final document", async () => {
    const pi = await createPiTestRuntime({tokensPerSecond: 1_000});
    try {
      const {info} = await pi.createSession();
      pi.faux.setResponses([fauxAssistantMessage(`Streamed. ${"word ".repeat(150)}`)]);
      await pi.chat.sendMessage({contentParts: [{text: "Go", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
      const observation = await pi.observe(info.id);
      try {
        await pi.settled(info.id);
        const final: ChatDocument = await pi.sessions.get({sessionId: info.id});
        await waitUntil(() => expect(observation.versions.at(-1)).toEqual(final));
      } finally {
        observation.stop();
      }
      expect(observation.versions[0]?.live.run).toBeDefined();
      expect(observation.versions.length).toBeGreaterThan(1);
    } finally {
      await pi.unregister();
    }
  });
});

describe("recovering a session after the server stops mid-turn", () => {
  it("resumes the interrupted turn from its file and settles it", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-restart-"));
    const first = await createPiTestRuntime({root});
    const {info} = await first.createSession();
    const started = new Promise<void>((resolve) => {
      first.faux.setResponses([
        async (_context, options) => {
          resolve();
          // Never answers: the server stops while this request is in flight.
          await new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
          return fauxAssistantMessage("never");
        },
      ]);
    });
    await first.chat.sendMessage({contentParts: [{text: "Long task", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    await started;
    await first.unregister();

    const second = await createPiTestRuntime({root});
    try {
      second.faux.setResponses([fauxAssistantMessage("Recovered answer.")]);
      await second.sessions.get({sessionId: info.id});
      expect(second.lastError(info.id)).toBeNull();
      await waitUntil(async () => {
        const session = await second.sessions.get({sessionId: info.id});
        expect(assistantTexts(session)).toContain("Recovered answer.");
      });
      expect(turnContents(await second.sessions.get({sessionId: info.id}))).toEqual([[{text: "Long task", type: "text"}]]);
    } finally {
      await second.unregister();
      rmSync(root, {force: true, recursive: true});
    }
  });
});

describe("state under delayed frames", () => {
  it("never shows a streamed answer and its final entry together", async () => {
    const pi = await createPiTestRuntime({tokensPerSecond: 1_000});
    try {
      // Delay every frame's handling past the next commit, as a busy server would.
      const follow = Transcript.prototype.follow;
      vi.spyOn(Transcript.prototype, "follow").mockImplementation(function (this: Transcript, observer, context) {
        return follow.call(this, {advance: (call, at) => void setTimeout(() => observer.advance(call, at), 150), end: (end) => observer.end(end)}, context);
      });
      const {info} = await pi.createSession();
      // A slow stream: partials are committed (every 100 ms) before the final answer.
      pi.faux.setResponses([fauxAssistantMessage(`The one answer. ${"word ".repeat(200)}`)]);
      const {versions} = await pi.sendMessage({message: "Answer once", modelReference: selectedModelReference, sessionId: info.id});
      for (const version of versions) {
        const partial = version.live.generation?.message;
        const shown = assistantTexts(version).filter((text) => text.includes("The one answer.")).length;
        const streaming = partial?.content.some((part) => part.type === "text" && part.text.includes("The one answer.")) ? 1 : 0;
        expect(shown + streaming).toBeLessThanOrEqual(1);
      }
    } finally {
      await pi.unregister();
    }
  });
});
