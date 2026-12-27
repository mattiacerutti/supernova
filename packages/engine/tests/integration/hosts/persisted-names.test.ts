import {chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {afterEach, describe, expect, it} from "vitest";
import {oldFolder} from "@tests/support/old-layout";
import {cleanupTempDirs} from "@tests/support/async";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference} from "@tests/support/test-runtime";

/** The names a store file holds: its tables and its documents' owners and kinds, Chord's own left out. */
function persistedNames(path: string): {readonly tables: string[]; readonly documents: string[]} {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'chord\\_%' ESCAPE '\\' ORDER BY name")
      .all()
      .map((row) => String(row.name));
    const documents = db
      .prepare("SELECT DISTINCT owner || ' ' || kind AS document FROM chord_documents ORDER BY document")
      .all()
      .map((row) => String(row.document));
    return {tables, documents};
  } finally {
    db.close();
  }
}

// These names are on users' disks: changing one orphans its data unless a migration moves it. A failure here means a
// rename needs a migration, not a new expectation.
describe("persisted names", () => {
  const dirs: string[] = [];
  const runtimes: {unregister: () => Promise<void>}[] = [];
  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()!.unregister();
    cleanupTempDirs(dirs);
  });

  it.skipIf(process.platform === "win32")("makes existing server and new session stores private before use", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-permissions-"));
    dirs.push(root);
    const server = join(root, "server");
    mkdirSync(server);
    chmodSync(server, 0o755);
    const file = join(server, "store.sqlite");
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    for (const dir of [server, join(root, "sessions", info.id)]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "store.sqlite")).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps the server's and each session's stores under their fixed names", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-names-"));
    dirs.push(root);
    // An old folder, empty, so the migration runs and records itself.
    mkdirSync(oldFolder(root), {recursive: true});
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    const {info} = await pi.createSession();
    pi.faux.setResponses([fauxAssistantMessage("Answer")]);
    await pi.sendMessage({message: "Hi", modelReference: selectedModelReference, sessionId: info.id});
    await pi.chat.stop(info.id);

    expect(persistedNames(join(root, "server", "store.sqlite"))).toEqual({
      tables: ["supernova.data.providers:credentials", "supernova.data.providers:model-catalogs", "supernova.data.sessions:catalog"],
      documents: ["supernova.data.installation id", "supernova.data.migrations completed"],
    });
    expect(persistedNames(join(root, "sessions", info.id, "store.sqlite"))).toEqual({
      tables: [
        "supernova.data.conversations:conversations",
        "supernova.data.conversations:entries",
        "supernova.data.conversations:entry_heads",
        "supernova.data.conversations:record_ids",
        "supernova.data.conversations:submissions",
        "supernova.data.conversations:tasks",
      ],
      // `pi.*` are pi-durable's own, `supernova.session` ours (shipped in nightlies). Durable 1.8.0 and later store kinds as plain
      // text; it rewrites the JSON-quoted kinds of earlier stores when it opens them.
      documents: expect.arrayContaining(["supernova.data.conversations supernova.session"]),
    });
  });
});
