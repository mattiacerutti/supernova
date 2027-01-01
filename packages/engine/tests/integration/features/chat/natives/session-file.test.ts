import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Api} from "@earendil-works/pi-ai";
import {fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore, InMemoryModelsStore} from "@earendil-works/pi-ai";
import {afterEach, describe, expect, it} from "vitest";
import type {SessionFileSetup} from "@supernova/engine/features/chat/natives/session-file";
import {SessionFile} from "@supernova/engine/features/chat/natives/session-file";
import {createResources} from "@supernova/engine/features/workspace/lib/prompt/resources";
import {chatDocument} from "@supernova/engine/features/chat/lib/transcript/document";
import {BACKGROUND_CONTEXT, withAbortSignal} from "@earendil-works/chord/context";
import {openHostStore} from "@supernova/engine/lib/chord/store";
import {Providers} from "@supernova/engine/features/providers/natives/providers";
import {Settings} from "@supernova/engine/features/settings/lib/values";

const ctx = BACKGROUND_CONTEXT;
import {ROOT_CONVERSATION_ID, type ConversationId, type ConversationView, type EntryRecord} from "@earendil-works/pi-durable";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import {createPiTestRuntime, selectedPiModel, waitUntil} from "@tests/support/test-runtime";

async function frameOf(file: SessionFile, id: ConversationId) {
  const snapshot = await file.transcript(id).follow({advance: () => undefined, end: () => undefined}, ctx);
  snapshot.detach();
  const observedState = await file.observeState({advance: () => undefined, end: () => undefined}, ctx);
  observedState!.detach();
  const state = observedState!.value;
  return {state, view: snapshot.value, ...(await file.transcript(id).redoPage(state, ctx))};
}

async function waitForTurn(file: SessionFile, id: ConversationId) {
  await waitUntil(async () => {
    const {view} = await frameOf(file, id);
    expect(view.docs["pi.live"]?.run).toBeUndefined();
  });
}

async function openFile(setup: Omit<SessionFileSetup, "images" | "skills"> & {readonly sessionId: string; readonly dir: string}) {
  const store = await openHostStore(setup.dir, ctx);
  let main = ROOT_CONVERSATION_ID;
  const file = await SessionFile.open(
    {
      ...setup,
      images: undefined,
      skills: createResources({home: () => setup.dir}),
      store,
      onReport: () => undefined,
      onPlaced: () => undefined,
    },
    ctx
  );
  const observedState = await file.observeState(
    {
      advance: (call) => {
        if (call.kind === "value") main = call.value.conversation;
      },
      end: () => undefined,
    },
    ctx
  );
  main = observedState!.value.conversation;
  const close = file.close.bind(file);
  file.close = async (context) => {
    observedState?.detach();
    await close(context);
    await store.close(context);
  };
  return {file, main: () => main};
}

async function documentOf(file: SessionFile, id: ConversationId) {
  const frame = await frameOf(file, id);
  return chatDocument({...frame, contextUsage: await file.transcript(id).contextUsage(frame.view, ctx)});
}

describe("a session file", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, {recursive: true, force: true});
  });

  it("moves undo and redo to a conversation ending at the shown turns, reusing one that does, and drops the undone turns on a send", async () => {
    const pi = await createPiTestRuntime();
    const root = mkdtempSync(join(tmpdir(), "sn-file-"));
    dirs.push(root);
    const id = "s1";
    const settings = new Settings({compaction: {enabled: false, keepRecentTokens: 1}});
    const {file, main} = await openFile({
      sessionId: id,
      dir: join(root, id),
      cwd: pi.defaultProjectRoot,
      models: pi.models,
      settings: () => settings,
      resources: () => ({contextFiles: [], skills: []}),
      extensions: () => [],
    });
    try {
      const model = {providerId: selectedPiModel.provider, id: selectedPiModel.id, thinkingLevel: "off"};
      const send = async (text: string) => {
        pi.faux.setResponses([fauxAssistantMessage(`Response to ${text}`)]);
        await file.send(main(), {contentParts: [{type: "text", text}], modelReference: model}, ctx);
        await waitForTurn(file, main());
      };
      const userTexts = (entries: readonly {readonly kind: string; readonly model?: readonly unknown[]}[]) =>
        entries.filter((entry) => entry.kind === USER_ENTRY_KIND).map((entry) => (entry.model?.[0] as {content?: unknown} | undefined)?.content);
      await send("First");
      await send("Second");
      const full = await documentOf(file, main());
      // A cancelled call stops its reads.
      const cancelled = withAbortSignal(AbortSignal.abort(), ctx);
      const secondTurn = full.entries.items.findLast((entry) => entry.kind === USER_ENTRY_KIND)!.id;
      await expect(file.transcript(main()).loadHistory({side: "entries", edge: secondTurn}, cancelled)).rejects.toThrow("This operation was aborted");
      const stateOf = async () => (await frameOf(file, main())).state;
      const documentAfter = async (kind: "undo" | "redo") => {
        await file.navigate(main(), {kind}, ctx);
        return documentOf(file, main());
      };

      const undone = await documentAfter("undo");
      expect(userTexts(undone.entries.items)).toEqual(["First"]);
      expect(userTexts(undone.undone.items)).toEqual(["Second"]);
      const afterFirst = await stateOf();
      expect(afterFirst).toMatchObject({redoConversation: 1});
      expect(afterFirst.conversation).not.toBe(1);

      const empty = await documentAfter("undo");
      expect(empty.entries.items).toEqual([]);
      expect(userTexts(empty.undone.items)).toEqual(["First", "Second"]);
      // Undoing everything starts an empty conversation: it keeps the agent the first turn began with.
      expect(empty.agent).toMatchObject({model: {modelId: selectedPiModel.id}});

      // Redo to the end returns to the conversation the turns are on; back to one turn reuses the fork made for it.
      await documentAfter("redo");
      expect((await documentAfter("redo")).entries).toEqual(full.entries);
      expect(await stateOf()).toMatchObject({conversation: 1});
      expect((await stateOf()).redoConversation).toBeUndefined();
      await documentAfter("undo");
      expect((await stateOf()).conversation).toBe(afterFirst.conversation);

      await send("Branch");
      const branched = await documentOf(file, main());
      expect(userTexts(branched.entries.items)).toEqual(["First", "Branch"]);
      expect(branched.undone.items).toEqual([]);
      const state = await stateOf();
      expect(state).toMatchObject({conversation: afterFirst.conversation});
      expect(state.redoConversation).toBeUndefined();

      // The fork has grown past where it was made, so undoing the new turn forks again instead of reusing it.
      await documentAfter("undo");
      expect((await stateOf()).conversation).not.toBe(afterFirst.conversation);

      pi.faux.setResponses([fauxAssistantMessage("Compacted summary")]);
      await file.compact(main(), model, ctx);
      expect((await documentOf(file, main())).entries.items.at(-1)?.kind).toBe("pi.compaction");
    } finally {
      await file.close(ctx);
      await pi.unregister();
    }
  });

  it("follows the conversation from its newest turns: a seed arrives whole, a fresh view starts with the newest page, and a revert leaves the observation on its original conversation", async () => {
    const pi = await createPiTestRuntime();
    const root = mkdtempSync(join(tmpdir(), "sn-file-"));
    dirs.push(root);
    const settings = new Settings({});
    const {file, main} = await openFile({
      sessionId: "s1",
      dir: join(root, "s1"),
      cwd: pi.defaultProjectRoot,
      models: pi.models,
      settings: () => settings,
      resources: () => ({contextFiles: [], skills: []}),
      extensions: () => [],
    });
    const frames: ConversationView[] = [];
    const modelReference = {providerId: selectedPiModel.provider, id: selectedPiModel.id, thinkingLevel: "off"};
    const send = async (text: string) => {
      pi.faux.setResponses([fauxAssistantMessage(`Response to ${text}`)]);
      await file.send(main(), {contentParts: [{type: "text", text}], modelReference}, ctx);
      await waitForTurn(file, main());
    };
    const following = await file.transcript(main()).follow({advance: (call) => void (call.kind === "value" && frames.push(call.value)), end: () => undefined}, ctx);
    try {
      // 40 turns in the one commit a fork's seed writes: 80 entries, past the 50 a default view starts with.
      const entries: EntryRecord[] = [];
      for (let turn = 1; turn <= 40; turn++) {
        const id = 2 * turn - 1;
        const data = {contentParts: [{type: "text", text: `Request ${turn}`}], turnIndex: turn - 1};
        entries.push(
          {id, conversationId: 1, kind: USER_ENTRY_KIND, model: [{role: "user", content: `Request ${turn}`, timestamp: 0}], data} as unknown as EntryRecord,
          {id: id + 1, conversationId: 1, kind: "pi.assistant", model: [fauxAssistantMessage(`Answer ${turn}`)]} as unknown as EntryRecord
        );
      }
      await file.seed({entries}, ctx);

      const userCount = (entries: readonly EntryRecord[]) => entries.filter((entry) => entry.kind === USER_ENTRY_KIND).length;
      expect(userCount(frames.at(-1)!.entries)).toBe(40);
      await expect(file.seed({entries}, ctx)).rejects.toThrow("non-empty");
      const newest = await frameOf(file, main());
      expect(userCount(newest.view.entries)).toBe(21);
      expect(newest.view.entries[0]?.kind).toBe(USER_ENTRY_KIND);
      await send("Forty-one");
      expect(userCount(frames.at(-1)!.entries)).toBe(41);
      const page = await file.transcript(main()).loadHistory({side: "entries", edge: newest.view.entries[0]!.id}, ctx);
      const eleventh = page.items.find((entry) => userEntryData(entry)?.turnIndex === 10)!;
      await file.navigate(main(), {kind: "revert", turnId: String(eleventh.id)}, ctx);
      const reverted = await frameOf(file, main());
      expect(reverted.state.redoConversation).toBe(1);
      expect(frames.every((frame) => frame.conversation.id === ROOT_CONVERSATION_ID)).toBe(true);
      expect(userCount(reverted.view.entries)).toBe(10);
      expect(reverted.view.before).toBeUndefined();
      expect(userCount(reverted.undone)).toBe(21);
      expect(reverted.undone[0]!.id).toBeGreaterThan(reverted.view.entries.at(-1)!.id);
      expect(userCount(frames.at(-1)!.entries)).toBe(41);
    } finally {
      following.detach();
      await file.close(ctx);
      await pi.unregister();
    }
  });

  it("runs a tool turn and builds its document from pi-durable's entries", async () => {
    const root = mkdtempSync(join(tmpdir(), "sn-store-"));
    const project = mkdtempSync(join(tmpdir(), "sn-project-"));
    dirs.push(root, project);
    writeFileSync(join(project, "hello.txt"), "hi there\n");
    const faux = fauxProvider({
      api: "faux:smoke" as Api,
      provider: "anthropic",
      models: [{id: "m", name: "M", reasoning: false, contextWindow: 100000, maxTokens: 1000, input: ["text"], cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}}],
    });
    const providers = new Providers({
      credentials: new InMemoryCredentialStore(),
      modelsStore: new InMemoryModelsStore(),
      providers: [{...faux.provider, name: "Anthropic", auth: {apiKey: {name: "Key", resolve: async () => ({auth: {apiKey: "k"}})}}}],
    });
    await providers.refresh({allowNetwork: false});
    let systemPrompt = "";
    faux.setResponses([
      (context) => {
        systemPrompt = JSON.stringify(context.messages.find((m) => m.role === "system"));
        return fauxAssistantMessage(fauxToolCall("read", {path: "hello.txt"}), {stopReason: "toolUse"});
      },
      fauxAssistantMessage("It says hi."),
    ]);
    const {file, main} = await openFile({
      sessionId: "s1",
      dir: join(root, "s1"),
      cwd: project,
      models: providers.models,
      settings: () => new Settings({}),
      resources: () => ({contextFiles: [], skills: []}),
      extensions: () => [],
    });
    await file.send(
      main(),
      {
        contentParts: [{type: "text", text: "What does hello.txt say?"}],
        modelReference: {providerId: "anthropic", id: "m", thinkingLevel: "off"},
      },
      ctx
    );
    await waitForTurn(file, main());
    const snapshot = await documentOf(file, main());
    const [user] = snapshot.entries.items;
    expect(snapshot.entries.items.map((entry) => entry.kind)).toEqual([USER_ENTRY_KIND, "pi.assistant", "pi.tool-result", "pi.assistant"]);
    expect(userEntryData(user)).toEqual({contentParts: [{type: "text", text: "What does hello.txt say?"}], turnIndex: 0});
    expect(snapshot).not.toHaveProperty("turns");
    expect(snapshot.entries.items[2]?.model?.[0]).toMatchObject({role: "toolResult", toolName: "read", content: [{type: "text", text: "hi there\n"}]});
    expect(systemPrompt).toContain("read: Read file contents");
    await file.close(ctx);
  });
});
