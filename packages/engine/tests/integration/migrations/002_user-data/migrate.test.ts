import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, sep} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {Session} from "@supernova/engine/features/chat/natives/session";
import {migrateUserData} from "@supernova/engine/migrations/002_user-data/migrate";
import {durableStorage, openHostStore} from "@supernova/engine/lib/chord/store";
import {cleanupTempDirs} from "@tests/support/async";
import {oldFolder, oldSessionFile, writeOldCatalog} from "@tests/support/old-layout";
import {OldSessionFile} from "@tests/support/old-session-file";
import {assistantTexts, createPiTestRuntime, fauxAssistantMessage, selectedModelReference, selectedPiModel, turnContents} from "@tests/support/test-runtime";

const now = "2026-01-01T00:00:00.000Z";

/** A 0.8.0 session file (pi-durable 1.5.1): turns, an undo fork after the first answer when `fork`, the state document. */
function writeSession(path: string, texts: readonly string[], options?: {readonly fork?: boolean}): void {
  const file = new OldSessionFile(path, 2);
  const root = file.conversation();
  const agent = {model: {provider: selectedPiModel.provider, modelId: selectedPiModel.id}};
  file.document("pi.agent", {kind: "conversation", conversationId: root}, agent, {history: "rewindable"});
  const checkpoints: Record<string, object> = {};
  const answers = texts.map((text, turnIndex) => {
    const id = file.entry(root, {role: "user", text}, {kind: "supernova.user", data: {contentParts: [{type: "text", text}], turnIndex}});
    const before = {sessionId: options?.fork ? "source" : "plain", status: "captured", checkpointId: `before-${id}`};
    checkpoints[String(id)] = {capture: true, before, after: {...before, checkpointId: `after-${id}`}};
    return file.entry(root, {role: "assistant", text: `Answer to ${text}`});
  });
  // Undone after the first turn's answer: the session shows a fork that ends there, the rest kept to redo.
  const forked = options?.fork ? file.conversation({conversationId: root, at: answers[0]!}) : undefined;
  if (forked !== undefined) file.document("pi.agent", {kind: "conversation", conversationId: forked}, agent, {history: "rewindable"});
  // As 0.8.0 wrote it: a base, then a delta per change, so the conversion replays the deltas.
  const state = file.document(
    "supernova.session",
    {kind: "session"},
    {conversation: root, forks: {}, checkpoints, workspaceCheckpoint: {sessionId: "plain", status: "captured", checkpointId: "last"}},
    {version: 2}
  );
  if (forked !== undefined) {
    file.change(state, "delta", 2, [
      ["s", ["conversation"], forked],
      ["s", ["redoConversation"], root],
      ["s", ["forks", String(answers[0])], forked],
    ]);
  }
  file.close();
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
    writeSession(oldSessionFile(root, "plain"), ["One", "Two"]);
    writeSession(oldSessionFile(root, "forked"), ["Alpha", "Beta"], {fork: true});
    writeOldCatalog(root, [
      {id: "plain", projectPath, title: "Plain", pinned: true, createdAt: now, updatedAt: now},
      {
        id: "forked",
        projectPath,
        forkedFrom: "source",
        title: "Forked",
        pinned: false,
        createdAt: now,
        updatedAt: "2026-01-02T00:00:00.000Z",
        worktree: {branch: "supernova/x", path: "/wt"},
      },
      {id: "archived", projectPath, pinned: false, createdAt: now, updatedAt: now, archivedAt: now},
    ]);
    return {root, old};
  }

  it("removes old and current snapshots but preserves the catalog, credentials, worktrees and conversation history", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    mkdirSync(join(root, "checkpoints", "projects"), {recursive: true});
    mkdirSync(join(root, "worktrees"));
    writeFileSync(join(root, "worktrees", "marker"), "keep");
    const opens = vi.spyOn(Session, "open");
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    // Configuration moves as it is; the catalog lists every session as before.
    expect(JSON.parse(readFileSync(join(root, "settings.json"), "utf8"))).toEqual({compaction: {enabled: false}});
    expect(existsSync(join(root, "models.json"))).toBe(true);
    expect(await pi.store.find("forked")).toEqual({
      conversation: 7,
      id: "forked",
      projectPath,
      title: "Forked",
      forkedFrom: "source",
      pinned: false,
      createdAt: now,
      updatedAt: "2026-01-02T00:00:00.000Z",
      worktree: {branch: "supernova/x", path: "/wt"},
    });
    expect(await pi.store.find("archived")).toMatchObject({archivedAt: now});
    expect((await pi.list(projectPath)).map(({id, conversation}) => [id, conversation])).toEqual([
      ["plain", 1],
      ["forked", 7],
    ]);
    expect(opens).not.toHaveBeenCalled();
    expect(await pi.credentials.list()).toEqual(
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

    expect((await pi.readCommitted("plain"))!.state).toEqual({conversation: 1, forks: {}});
    expect(forked.lastCopiedTurnId).toBe(String(forked.entries.items[0]!.id));
    await pi.chat.redo({sessionId: "forked"});
    const full = await pi.chat.current("forked");
    expect(full.lastCopiedTurnId).toBe(String(full.entries.items[2]!.id));
    const state = (await pi.readCommitted("forked"))!.state;
    expect(state).not.toHaveProperty("checkpoints");
    expect(state).not.toHaveProperty("workspaceCheckpoint");
    expect(existsSync(join(root, "checkpoints"))).toBe(false);
    expect(readFileSync(join(root, "worktrees", "marker"), "utf8")).toBe("keep");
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

  it("keeps other sessions usable and retries backfilling an unreadable main conversation ID on the next start", async () => {
    const projectPath = project();
    const {root} = await oldRoot(projectPath);
    const serverStore = await openHostStore(join(root, "server"), ctx);
    try {
      await migrateUserData({root, serverStore});
    } finally {
      await serverStore.close(ctx);
    }
    const dir = join(root, "sessions", "forked");
    const backup = join(root, "saved");
    renameSync(dir, backup);
    mkdirSync(dir);
    writeFileSync(join(dir, "store.sqlite"), "not a database");
    const first = await createPiTestRuntime({root});
    try {
      expect(turnContents(await first.chat.current("plain"))).toHaveLength(2);
      expect(readFileSync(join(dir, "store.sqlite"), "utf8")).toBe("not a database");
    } finally {
      await first.unregister();
    }
    rmSync(dir, {recursive: true});
    renameSync(backup, dir);
    const opens = vi.spyOn(Session, "open");
    const second = await createPiTestRuntime({root});
    runtimes.push(second);
    expect(await second.store.find("forked")).toMatchObject({conversation: 7});
    expect(opens).not.toHaveBeenCalled();
  });

  it("continues, undoes and redoes a migrated session", async () => {
    const projectPath = project();
    const {root} = await oldRoot(projectPath);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);

    pi.faux.setResponses([fauxAssistantMessage("Three's answer")]);
    const {session} = await pi.sendMessage({message: "Three", modelReference: selectedModelReference, sessionId: "plain"});
    expect(assistantTexts(session).at(-1)).toBe("Three's answer");
    await pi.chat.undo({sessionId: "plain"});
    expect(turnContents(await pi.chat.current("plain"))).toHaveLength(2);
    await pi.chat.redo({sessionId: "plain"});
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

    const store = await openHostStore(join(root, "server"), ctx);
    try {
      await migrateUserData({root, serverStore: store});
      // Moving the layout alone must not move or delete the snapshot files.
      expect(readFileSync(join(oldFolder(root), "checkpoints", "projects", "marker"), "utf8")).toBe("kept");
    } finally {
      await store.close(ctx);
    }
    const first = await createPiTestRuntime({root});
    await first.unregister();
    // Once startup records completion, even a broken backup must not be read again.
    writeFileSync(join(oldFolder(root), "auth.json"), "{broken");
    const second = await createPiTestRuntime({root});
    runtimes.push(second);
    expect(existsSync(join(oldFolder(root), "checkpoints"))).toBe(false);
    expect((await second.list(projectPath)).map((item) => item.id)).toEqual(["plain", "forked"]);
  });

  it("reports a failed import, migrates the others and backfills the recovered conversation on retry", async () => {
    const projectPath = project();
    const {root, old} = await oldRoot(projectPath);
    const path = join(old, "sessions", "forked", "session.sqlite");
    const backup = readFileSync(path);
    writeFileSync(path, "not a database");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const first = await createPiTestRuntime({root});
    try {
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("Session forked keeps its old file"));
      expect(readFileSync(path, "utf8")).toBe("not a database");
      expect(turnContents(await first.chat.current("plain"))).toHaveLength(2);
    } finally {
      await first.unregister();
    }

    writeFileSync(path, backup);
    const opens = vi.spyOn(Session, "open");
    const second = await createPiTestRuntime({root});
    runtimes.push(second);
    expect(await second.store.find("forked")).toMatchObject({conversation: 7});
    expect(opens).not.toHaveBeenCalled();
    expect(turnContents(await second.chat.current("forked")).map((parts) => parts[0])).toEqual([{type: "text", text: "Alpha"}]);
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

  it("keeps each past state of a document whose changes edit what an earlier one set", async () => {
    const projectPath = project();
    const root = mkdtempSync(join(tmpdir(), "sn-migrate-"));
    dirs.push(root);
    // The agent's model set as an object, then one of its fields changed: the later delta edits what the earlier set.
    const file = new OldSessionFile(oldSessionFile(root, "rewound"), 2);
    const conversation = file.conversation();
    const agent = file.document("pi.agent", {kind: "conversation", conversationId: conversation}, {cwd: projectPath}, {history: "rewindable"});
    const first = file.entry(conversation, {role: "user", text: "One"}, {kind: "supernova.user", data: {contentParts: [{type: "text", text: "One"}], turnIndex: 0}});
    file.change(agent, "delta", 1, [["s", ["model"], {provider: "anthropic", modelId: "first-model"}]]);
    file.entry(conversation, {role: "assistant", text: "Answer"});
    file.change(agent, "delta", 1, [["s", ["model", "modelId"], "second-model"]]);
    file.document("supernova.session", {kind: "session"}, {conversation, forks: {}, checkpoints: {}}, {version: 2});
    file.close();
    writeOldCatalog(root, [{id: "rewound", projectPath, pinned: false, createdAt: now, updatedAt: now}]);

    const serverStore = await openHostStore(join(root, "server"), ctx);
    try {
      expect(await migrateUserData({root, serverStore})).toMatchObject({sessions: {migrated: ["rewound"], failed: []}});
    } finally {
      await serverStore.close(ctx);
    }

    // The model as it was at each change, as a fork at that point reads it.
    const store = await openHostStore(join(root, "sessions", "rewound"), ctx);
    const storage = await durableStorage(store, ctx);
    try {
      const id = (await storage.findDocument({kind: "pi.agent", scope: {kind: "conversation", conversationId: conversation as never}}, "current", ctx))!.id;
      const seqOf = async (entryId: number) => (await storage.entry(entryId as never, ctx))!.commitSeq;
      expect((await storage.document(id, (await seqOf(first + 1)) as never, ctx))?.value).toMatchObject({model: {modelId: "first-model"}});
      expect((await storage.document(id, "current", ctx))?.value).toMatchObject({model: {modelId: "second-model"}});
    } finally {
      await storage.close(ctx);
      await store.close(ctx);
    }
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
