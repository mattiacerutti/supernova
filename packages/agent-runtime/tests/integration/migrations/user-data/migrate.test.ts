import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {createModels} from "@earendil-works/pi-ai/models";
import type {Conversation} from "@earendil-works/pi-durable";
import {createRegistry, Harness} from "@earendil-works/pi-durable";
import {openNodeSqliteStorage} from "@earendil-works/pi-durable/storage/sqlite/node";
import {migrateUserData} from "@supernova/agent-runtime/migrations/user-data/migrate";
import {openHostStore} from "@supernova/agent-runtime/lib/chord/store";
import {SessionStateDoc} from "@supernova/agent-runtime/features/chat/durable/session-state";
import {cleanupTempDirs} from "@tests/support/async";
import {oldFolder, oldSessionFile, writeOldCatalog} from "@tests/support/old-layout";
import {assistantTexts, createPiTestRuntime, fauxAssistantMessage, selectedModelReference, selectedPiModel, turnContents} from "@tests/support/test-runtime";

const now = "2026-01-01T00:00:00.000Z";

/** A session file in the current format, written as the server before stores wrote it: turns, a fork, a document. */
async function writeSession(path: string, texts: readonly string[], options?: {readonly fork?: boolean}): Promise<void> {
  const harness = await Harness.open(await openNodeSqliteStorage(path), {models: createModels(), registry: createRegistry()}, ctx);
  try {
    const root = await harness.root(ctx, {agent: {model: {provider: selectedPiModel.provider, modelId: selectedPiModel.id}}});
    const [first] = await appendTurns(root, texts);
    let forked: Conversation | undefined;
    // After the first turn's answer: the second is undone.
    if (options?.fork) forked = await root.fork((first! + 1) as never, {ownership: {kind: "ownerless"}}, ctx);
    await harness.commit(async (tx) => {
      const state = (await tx.doc(SessionStateDoc)) as unknown as {conversation: number; redoConversation?: number; forks: Record<string, number>};
      if (forked) {
        state.conversation = forked.id;
        state.redoConversation = root.id;
        state.forks = {[String(first! + 1)]: forked.id};
      }
    }, ctx);
  } finally {
    await harness.close(ctx);
  }
}

async function appendTurns(conversation: Conversation, texts: readonly string[]): Promise<number[]> {
  const ids: number[] = [];
  await conversation.commit(async (tx) => {
    for (const [turnIndex, text] of texts.entries()) {
      ids.push(
        (
          await tx.appendEntry(conversation.id, {
            kind: "supernova.user",
            model: [{role: "user", content: text, timestamp: 0}],
            data: {contentParts: [{type: "text", text}], turnIndex},
          } as never)
        ).id
      );
      await tx.appendEntry(conversation.id, {kind: "pi.assistant", model: [fauxAssistantMessage(`Answer to ${text}`)]});
    }
  }, ctx);
  return ids;
}

describe("migrating a data root to stores", () => {
  const dirs: string[] = [];
  const runtimes: {unregister: () => Promise<void>}[] = [];
  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()!.unregister();
    vi.restoreAllMocks();
    cleanupTempDirs(dirs);
  });

  function project(): string {
    const path = mkdtempSync(join(tmpdir(), "sn-migrate-project-")).split(sep).join("/");
    dirs.push(path);
    return path;
  }

  /** An old data root: settings, a models.json, credentials, the user's own files, a catalog and two sessions. */
  async function oldRoot(projectPath: string) {
    const root = mkdtempSync(join(tmpdir(), "sn-migrate-"));
    dirs.push(root);
    const old = oldFolder(root);
    mkdirSync(join(old, "skills", "mine"), {recursive: true});
    writeFileSync(join(old, "settings.json"), JSON.stringify({compaction: {enabled: false}}));
    writeFileSync(join(old, "models.json"), JSON.stringify({providers: {local: {baseUrl: "http://localhost:1", api: "openai-completions", apiKey: "k", models: [{id: "m"}]}}}));
    writeFileSync(join(old, "auth.json"), JSON.stringify({openai: {type: "api_key", key: "sk-1"}, google: {type: "oauth", access: "a", refresh: "r", expires: 1}}));
    writeFileSync(join(old, "AGENTS.md"), "My instructions");
    writeFileSync(join(old, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Mine\n---\n");
    mkdirSync(join(old, "checkpoints", "projects"), {recursive: true});
    writeFileSync(join(old, "checkpoints", "projects", "marker"), "kept");
    mkdirSync(join(old, "npm"), {recursive: true});
    writeFileSync(join(old, "npm", "marker"), "installed");
    await writeSession(oldSessionFile(root, "plain"), ["One", "Two"]);
    await writeSession(oldSessionFile(root, "forked"), ["Alpha", "Beta"], {fork: true});
    writeOldCatalog(root, [
      {id: "plain", projectPath, title: "Plain", pinned: true, createdAt: now, updatedAt: now},
      {id: "forked", projectPath, title: "Forked", pinned: false, createdAt: now, updatedAt: "2026-01-02T00:00:00.000Z", worktree: {branch: "supernova/x", path: "/wt"}},
      {id: "archived", projectPath, pinned: false, createdAt: now, updatedAt: now, archivedAt: now},
    ]);
    return {root, old};
  }

  it("moves settings, credentials, the catalog, checkpoints and every session, and leaves the old folder as it was", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    // Configuration moves as it is; the catalog lists every session as before.
    expect(JSON.parse(readFileSync(join(root, "settings.json"), "utf8"))).toEqual({compaction: {enabled: false}});
    expect(existsSync(join(root, "models.json"))).toBe(true);
    expect(await pi.store.find("forked")).toEqual({
      id: "forked",
      projectPath,
      title: "Forked",
      pinned: false,
      createdAt: now,
      updatedAt: "2026-01-02T00:00:00.000Z",
      worktree: {branch: "supernova/x", path: "/wt"},
    });
    expect(await pi.store.find("archived")).toMatchObject({archivedAt: now});
    expect((await pi.list(projectPath)).map((item) => item.id)).toEqual(["plain", "forked"]);
    expect(await pi.modelRuntime.listCredentials()).toEqual(
      expect.arrayContaining([
        {providerId: "openai", type: "api_key"},
        {providerId: "google", type: "oauth"},
      ])
    );

    // Each session reads back with its turns, and a fork's undone turns.
    expect(turnContents(await pi.chat.current("plain")).map((parts) => parts[0])).toEqual([
      {type: "text", text: "One"},
      {type: "text", text: "Two"},
    ]);
    const forked = await pi.chat.current("forked");
    expect(turnContents(forked).map((parts) => parts[0])).toEqual([{type: "text", text: "Alpha"}]);
    expect(forked.undone.items.length).toBeGreaterThan(0);

    // The old folder is the backup: everything stays but the checkpoints, which are renamed.
    expect(readFileSync(join(root, "checkpoints", "projects", "marker"), "utf8")).toBe("kept");
    expect(readdirSync(old).sort()).toEqual(["AGENTS.md", "auth.json", "models.json", "sessions", "settings.json", "skills"]);
    // Pi packages move where Pi's package manager keeps them now: nothing is installed again.
    expect(existsSync(join(root, "extensions", "npm", "marker"))).toBe(true);
    for (const path of [join("sessions", "catalog.sqlite"), join("sessions", "plain", "session.sqlite"), join("sessions", "forked", "session.sqlite")]) {
      expect(existsSync(join(old, path))).toBe(true);
    }
    expect(readFileSync(join(old, "AGENTS.md"), "utf8")).toBe("My instructions");
    expect(readFileSync(join(old, "settings.json"), "utf8")).toBe(readFileSync(join(root, "settings.json"), "utf8"));
    // The server's store keeps credentials: only its owner reads it.
    if (process.platform !== "win32") expect(statSync(join(root, "server", "store.sqlite")).mode & 0o077).toBe(0);
  });

  it("continues, undoes and redoes a migrated session", async () => {
    const projectPath = project();
    const {root} = await oldRoot(projectPath);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    pi.faux.setResponses([fauxAssistantMessage("Three's answer")]);
    const {session} = await pi.sendMessage({message: "Three", modelReference: selectedModelReference, sessionId: "plain", captureCheckpoints: false});
    expect(assistantTexts(session).at(-1)).toBe("Three's answer");
    await pi.chat.undoCheckpoint({sessionId: "plain", force: true});
    expect(turnContents(await pi.chat.current("plain"))).toHaveLength(2);
    await pi.chat.redoCheckpoint({sessionId: "plain", force: true});
    expect(turnContents(await pi.chat.current("plain"))).toHaveLength(3);
  });

  it("changes nothing on a second start, and nothing at all in a dry run", async () => {
    const projectPath = project();
    const {root} = await oldRoot(projectPath);

    const dryStore = await openHostStore(join(root, "server"), ctx);
    const dry = await migrateUserData({root, serverStore: dryStore, dryRun: true});
    await dryStore.close(ctx);
    expect(dry).toMatchObject({
      dryRun: true,
      catalog: {kind: "migrated", count: 3},
      credentials: {kind: "migrated", count: 2},
      sessions: {migrated: ["forked", "plain"], failed: []},
    });
    expect(readdirSync(root).sort()).toEqual(["server", "userdata"]);
    expect(existsSync(join(oldFolder(root), "checkpoints"))).toBe(true);

    const first = await createPiTestRuntime({root});
    await first.unregister();
    const store = await openHostStore(join(root, "server"), ctx);
    try {
      // The marker skips the scan.
      expect(await migrateUserData({root, serverStore: store})).toBeUndefined();
    } finally {
      await store.close(ctx);
    }
    const second = await createPiTestRuntime({root});
    runtimes.push(second);
    expect((await second.list(projectPath)).map((item) => item.id)).toEqual(["plain", "forked"]);
  });

  it("keeps a session it cannot read in its old file and reports it, and migrates the others", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    writeFileSync(join(old, "sessions", "plain", "session.sqlite"), "not a database");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    expect(errors).toHaveBeenCalledWith(expect.stringContaining("Session plain keeps its old file"));
    expect(existsSync(join(old, "sessions", "plain", "session.sqlite"))).toBe(true);
    expect(turnContents(await pi.chat.current("forked")).map((parts) => parts[0])).toEqual([{type: "text", text: "Alpha"}]);
  });

  it("redoes a session a crash left half built", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    // A crash while "plain" was being built.
    mkdirSync(join(root, "sessions", ".plain.migrating"), {recursive: true});
    writeFileSync(join(root, "sessions", ".plain.migrating", "store.sqlite"), "half");
    const first = await createPiTestRuntime({root});
    await first.unregister();
    expect(existsSync(join(root, "sessions", ".plain.migrating"))).toBe(false);
    expect(existsSync(join(old, "sessions", "plain", "session.sqlite"))).toBe(true);

    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    expect(turnContents(await pi.chat.current("plain"))).toHaveLength(2);
  });

  it("refuses a credentials file it cannot read, changing nothing", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    writeFileSync(join(old, "auth.json"), "{broken");
    if (process.platform !== "win32") chmodSync(join(old, "auth.json"), 0o600);

    await expect(createPiTestRuntime({root})).rejects.toThrow();
    expect(existsSync(join(old, "auth.json"))).toBe(true);
  });
});
