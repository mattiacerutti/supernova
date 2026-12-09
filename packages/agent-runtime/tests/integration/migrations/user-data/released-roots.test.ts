import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {afterEach, describe, expect, it} from "vitest";
import {cleanupTempDirs} from "@tests/support/async";
import {oldFolder} from "@tests/support/old-layout";
import type {ReleasedRoot} from "@tests/support/released-roots";
import {copyReleasedRoot, releasedRoots} from "@tests/support/released-roots";
import {assistantTexts, createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents, undoneContents} from "@tests/support/test-runtime";

const DURABLE = "supernova.data.conversations";

/** Durable's indexed strings in a session's store, as SQL sees them. */
function indexedStrings(path: string): {readonly documentKinds: string[]; readonly taskKinds: string[]} {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const column = (sql: string, ...params: string[]) =>
      db
        .prepare(sql)
        .all(...params)
        .map((row) => String(row.kind));
    return {
      documentKinds: column("SELECT DISTINCT kind FROM chord_documents WHERE owner = ? ORDER BY kind", DURABLE),
      taskKinds: column(`SELECT DISTINCT kind FROM "${DURABLE}:tasks" ORDER BY kind`),
    };
  } finally {
    db.close();
  }
}

// Each root was written by the release named, never by the current libraries: its files are what users have on disk.
describe.each(Object.keys(releasedRoots) as ReleasedRoot[])("starting on a %s data root", (release) => {
  const {sessionId, title, projectPath} = releasedRoots[release];
  const dirs: string[] = [];
  const runtimes: {unregister: () => Promise<void>}[] = [];
  afterEach(async () => {
    while (runtimes.length > 0) await runtimes.pop()!.unregister();
    cleanupTempDirs(dirs);
  });

  async function start() {
    const root = copyReleasedRoot(release);
    dirs.push(root);
    const pi = await createPiTestRuntime({root});
    runtimes.push(pi);
    return {pi, root};
  }

  it("shows the session with its title, its turn, and its undone turn", async () => {
    const {pi} = await start();

    expect(await pi.store.find(sessionId)).toMatchObject({id: sessionId, title, projectPath});
    const session = await pi.chat.current(sessionId);
    expect(turnContents(session)).toEqual([[{type: "text", text: "Hello é ✓ 😀"}]]);
    expect(assistantTexts(session)).toEqual(["First answer ✓"]);
    expect(undoneContents(session)).toEqual([[{type: "text", text: "Second turn"}]]);
  });

  it("continues the session, and redo after an undo brings the new turn back", async () => {
    const {pi} = await start();

    pi.faux.setResponses([fauxAssistantMessage("Third answer")]);
    const {session} = await pi.sendMessage({message: "Third turn", modelReference: selectedModelReference, sessionId, captureCheckpoints: false});
    expect(turnContents(session)).toEqual([[{type: "text", text: "Hello é ✓ 😀"}], [{type: "text", text: "Third turn"}]]);
    expect(assistantTexts(session)).toEqual(["First answer ✓", "Third answer"]);

    await pi.chat.undoCheckpoint({sessionId, force: true});
    expect(turnContents(await pi.chat.current(sessionId))).toHaveLength(1);
    await pi.chat.redoCheckpoint({sessionId, force: true});
    expect(turnContents(await pi.chat.current(sessionId)).at(-1)).toEqual([{type: "text", text: "Third turn"}]);
  });

  it("keeps the session across a restart, its store in Durable's current layout", async () => {
    const {pi, root} = await start();
    pi.faux.setResponses([fauxAssistantMessage("Third answer")]);
    await pi.sendMessage({message: "Third turn", modelReference: selectedModelReference, sessionId, captureCheckpoints: false});
    await runtimes.pop()!.unregister();

    const restarted = await createPiTestRuntime({root});
    runtimes.push(restarted);
    expect(turnContents(await restarted.chat.current(sessionId)).at(-1)).toEqual([{type: "text", text: "Third turn"}]);
    await restarted.chat.stop(sessionId);

    // Durable rewrote the JSON-quoted kinds earlier releases wrote; none is left to be found by its old form.
    const {documentKinds, taskKinds} = indexedStrings(join(root, "sessions", sessionId, "store.sqlite"));
    expect(documentKinds).toContain("supernova.session");
    expect(taskKinds).toContain("pi.generation");
    expect([...documentKinds, ...taskKinds].filter((kind) => kind.startsWith('"'))).toEqual([]);
  });

  if (releasedRoots[release].layout === "sessions") {
    it("leaves the release's own session file in its schema, for that release to open again", async () => {
      const {root} = await start();

      const db = new DatabaseSync(join(oldFolder(root), "sessions", sessionId, "session.sqlite"), {readOnly: true});
      try {
        // The conversion runs on a copy, so the original never meets 1.8.0's schema migration: an older release refuses
        // a newer schema.
        const {version} = db.prepare("SELECT version FROM durable_schema").get() as {version: number};
        expect(version).toBe(release === "v0.7.0" ? 1 : 2);
      } finally {
        db.close();
      }
    });
  }
});
