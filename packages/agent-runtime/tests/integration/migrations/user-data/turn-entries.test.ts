import {existsSync, mkdtempSync, renameSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {createModels} from "@earendil-works/pi-ai/models";
import type {Conversation, JsonObject} from "@earendil-works/pi-durable";
import {createRegistry, defineDoc, Harness} from "@earendil-works/pi-durable";
import {openNodeSqliteStorage} from "@earendil-works/pi-durable/storage/sqlite/node";
import {migrateToTurnEntries} from "@supernova/agent-runtime/migrations/user-data/turn-entries";
import {oldFolder, oldSessionFile, writeOldCatalog} from "@tests/support/old-layout";
import {cleanupTempDirs} from "@tests/support/async";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, selectedPiModel, turnContents, undoneContents} from "@tests/support/test-runtime";

const SESSION_ID = "old-session";

/** Version 1: each turn a `pi.user` entry with a record in the state holding what the user wrote; undo moved `leaf`. */
const VersionOneState = defineDoc<JsonObject>({kind: "supernova.session", version: 1, scope: "session", initial: () => ({branch: 1, turns: {}}), checkpointWhen: () => true});
const ctx = BACKGROUND_CONTEXT;

async function writeVersionOne(path: string, build: (harness: Harness, root: Conversation) => Promise<JsonObject>): Promise<void> {
  const harness = await Harness.open(await openNodeSqliteStorage(path), {models: createModels(), registry: createRegistry()}, ctx);
  try {
    const root = await harness.root(ctx, {agent: {model: {provider: selectedPiModel.provider, modelId: selectedPiModel.id}}});
    const state = await build(harness, root);
    await harness.commit(async (tx) => void Object.assign(await tx.doc(VersionOneState), state), ctx);
  } finally {
    await harness.close(ctx);
  }
}

async function appendTurns(conversation: Conversation, texts: readonly string[]): Promise<number[]> {
  const ids: number[] = [];
  await conversation.commit(async (tx) => {
    for (const text of texts) {
      ids.push((await tx.appendEntry(conversation.id, {kind: "pi.user", model: [{role: "user", content: text, timestamp: 0}]})).id);
      await tx.appendEntry(conversation.id, {kind: "pi.assistant", model: [fauxAssistantMessage(`Answer to ${text}`)]});
    }
  }, ctx);
  return ids;
}

function turnRecords(sessionId: string, entries: Readonly<Record<number, string>>): JsonObject {
  const boundary = {checkpointId: "c", sessionId, status: "disabled"};
  return Object.fromEntries(Object.entries(entries).map(([id, text]) => [id, {contentParts: [{type: "text", text}], capture: false, before: boundary, after: boundary}]));
}

describe("a version 1 session file", () => {
  const tempDirs: string[] = [];
  const runtimes: Array<{unregister: () => Promise<void>}> = [];

  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()?.unregister();
    cleanupTempDirs(tempDirs);
  });

  // A pi-durable 1.2.0 file in the layout before stores: the start converts it, then moves it into the session's store.
  async function opened(build: Parameters<typeof writeVersionOne>[1], options?: {readonly crashedRewrite?: boolean}) {
    const root = mkdtempSync(join(tmpdir(), "supernova-turn-entries-"));
    const projectPath = mkdtempSync(join(tmpdir(), "supernova-turn-entries-project-")).split(sep).join("/");
    tempDirs.push(root, projectPath);
    await writeVersionOne(oldSessionFile(root, SESSION_ID), build);
    // Main's rewrite renamed the file aside first; a crash before the second rename left only that one.
    if (options?.crashedRewrite) renameSync(oldSessionFile(root, SESSION_ID), join(oldFolder(root), "sessions", SESSION_ID, "session.pre-migration.sqlite"));
    const now = new Date().toISOString();
    writeOldCatalog(root, [{id: SESSION_ID, projectPath, title: "Old session", pinned: false, createdAt: now, updatedAt: now}]);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    return {pi, root, session: await pi.sessions.get({sessionId: SESSION_ID})};
  }

  it("keeps only the branch's turns, though the state still has another one's, and keeps the old file", async () => {
    // A send after undoing every turn started a new branch, and left the old one's turn record behind.
    const {pi, root, session} = await opened(async (harness, root) => {
      const [first] = await appendTurns(root, ["Remember the number 2"]);
      const restarted = await harness.createConversation({ownership: {kind: "ownerless"}}, ctx);
      const [second, third] = await appendTurns(restarted, ["What was the number?", "hello"]);
      return {branch: restarted.id, turns: turnRecords(SESSION_ID, {[first!]: "Remember the number 2", [second!]: "What was the number?", [third!]: "hello"})};
    });

    expect(turnContents(session)).toEqual([[{type: "text", text: "What was the number?"}], [{type: "text", text: "hello"}]]);
    expect(session.entries.remaining).toBe(0);
    expect(session.undone.items).toEqual([]);
    // The original file stays in the old folder, untouched: the conversion runs on a copy.
    expect(existsSync(oldSessionFile(root, SESSION_ID))).toBe(true);
    expect(existsSync(join(root, "userdata", "agent", "sessions", SESSION_ID, "session.pre-migration.sqlite"))).toBe(false);

    pi.faux.setResponses([fauxAssistantMessage("Answer")]);
    const {session: continued} = await pi.sendMessage({message: "Next", modelReference: selectedModelReference, sessionId: SESSION_ID, captureCheckpoints: false});
    expect(turnContents(continued).at(-1)).toEqual([{type: "text", text: "Next"}]);
  });

  it("keeps the undone turns after the undo point, and redo brings them back", async () => {
    const {pi, session} = await opened(async (_harness, root) => {
      const ids = await appendTurns(root, ["One", "Two", "Three"]);
      return {branch: root.id, leaf: ids[0]! + 1, turns: turnRecords(SESSION_ID, {[ids[0]!]: "One", [ids[1]!]: "Two", [ids[2]!]: "Three"})};
    });

    expect(turnContents(session)).toEqual([[{type: "text", text: "One"}]]);
    expect(undoneContents(session)).toEqual([[{type: "text", text: "Two"}], [{type: "text", text: "Three"}]]);
    expect(session.undone.remaining).toBe(0);

    // The migration keeps no model history, so a fork before its entries has the session's model.
    await pi.chat.undoCheckpoint({sessionId: SESSION_ID});
    expect((await pi.chat.current(SESSION_ID)).agent).toMatchObject({model: {modelId: selectedPiModel.id}});
    for (let turn = 0; turn < 3; turn++) await pi.chat.redoCheckpoint({sessionId: SESSION_ID});
    expect(turnContents(await pi.chat.current(SESSION_ID)).map((parts) => parts[0])).toEqual([
      {type: "text", text: "One"},
      {type: "text", text: "Two"},
      {type: "text", text: "Three"},
    ]);
  });

  it("keeps every turn undone when nothing was shown, and the next message starts over with the session's model", async () => {
    const {pi, session} = await opened(async (_harness, root) => {
      const ids = await appendTurns(root, ["One", "Two"]);
      return {branch: root.id, leaf: null, turns: turnRecords(SESSION_ID, {[ids[0]!]: "One", [ids[1]!]: "Two"})};
    });

    expect(turnContents(session)).toEqual([]);
    expect(undoneContents(session)).toEqual([[{type: "text", text: "One"}], [{type: "text", text: "Two"}]]);
    expect(session.agent).toMatchObject({model: {modelId: selectedPiModel.id}});

    pi.faux.setResponses([fauxAssistantMessage("Answer")]);
    const {session: continued} = await pi.sendMessage({message: "Again", modelReference: selectedModelReference, sessionId: SESSION_ID, captureCheckpoints: false});
    expect(turnContents(continued)).toEqual([[{type: "text", text: "Again"}]]);
    expect(continued.undone.items).toEqual([]);
  });

  it("moves a root whose sessions are partly rewritten already: each file by its own version", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-mixed-"));
    const projectPath = mkdtempSync(join(tmpdir(), "supernova-mixed-project-")).split(sep).join("/");
    tempDirs.push(root, projectPath);
    await writeVersionOne(oldSessionFile(root, "version-one"), async (_harness, conversation) => {
      const [id] = await appendTurns(conversation, ["Old format"]);
      return {branch: conversation.id, turns: turnRecords("version-one", {[id!]: "Old format"})};
    });
    // Opened once on main: rewritten in place, its version 1 file kept beside it.
    await writeVersionOne(oldSessionFile(root, "version-two"), async (_harness, conversation) => {
      const [id] = await appendTurns(conversation, ["Rewritten on main"]);
      return {branch: conversation.id, turns: turnRecords("version-two", {[id!]: "Rewritten on main"})};
    });
    await migrateToTurnEntries(oldSessionFile(root, "version-two"), ctx);
    const now = new Date().toISOString();
    writeOldCatalog(root, [
      {id: "version-one", projectPath, pinned: false, createdAt: now, updatedAt: now},
      {id: "version-two", projectPath, pinned: false, createdAt: now, updatedAt: now},
    ]);

    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    expect(turnContents(await pi.chat.current("version-one"))).toEqual([[{type: "text", text: "Old format"}]]);
    expect(turnContents(await pi.chat.current("version-two"))).toEqual([[{type: "text", text: "Rewritten on main"}]]);
  });

  it("moves a session a crash on main left as only its pre-migration file", async () => {
    const {pi, root} = await opened(
      async (_harness, conversation) => {
        const [id] = await appendTurns(conversation, ["Survived the crash"]);
        return {branch: conversation.id, turns: turnRecords(SESSION_ID, {[id!]: "Survived the crash"})};
      },
      {crashedRewrite: true}
    );

    expect(turnContents(await pi.chat.current(SESSION_ID))).toEqual([[{type: "text", text: "Survived the crash"}]]);
    // Still the backup, as it was.
    expect(existsSync(join(oldFolder(root), "sessions", SESSION_ID, "session.pre-migration.sqlite"))).toBe(true);
    expect(existsSync(oldSessionFile(root, SESSION_ID))).toBe(false);
  });
});
