import {mkdirSync} from "node:fs";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {createPiTestRuntime} from "@tests/support/test-runtime";
import {waitUntil} from "@tests/support/async";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";
import {OLD_FOLDER} from "@supernova/engine/migrations/user-data/migrate";

/** Version 2, the old catalog's last. */
const OLD_CATALOG_SCHEMA = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    worktree_branch TEXT,
    worktree_path TEXT,
    title TEXT,
    forked_from TEXT,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  PRAGMA user_version = 2;
`;

export function oldFolder(root: string): string {
  return join(root, OLD_FOLDER);
}

export function writeOldCatalog(root: string, records: readonly Omit<SessionRecord, "conversation">[]): void {
  const dir = join(oldFolder(root), "sessions");
  mkdirSync(dir, {recursive: true});
  const db = new DatabaseSync(join(dir, "catalog.sqlite"));
  try {
    db.exec(OLD_CATALOG_SCHEMA);
    const insert = db.prepare(
      "INSERT INTO sessions (id, project_path, worktree_branch, worktree_path, title, forked_from, pinned, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const record of records) {
      insert.run(
        record.id,
        record.projectPath,
        record.worktree?.branch ?? null,
        record.worktree?.path ?? null,
        record.title ?? null,
        record.forkedFrom ?? null,
        record.pinned ? 1 : 0,
        record.archivedAt ?? null,
        record.createdAt,
        record.updatedAt
      );
    }
  } finally {
    db.close();
  }
}

/** Like the main pane, follow the catalog if opening the session corrects its default root address. */
export async function openMigratedSession(pi: Awaited<ReturnType<typeof createPiTestRuntime>>, sessionId: string) {
  const conversationId = (await pi.store.record(sessionId))!.conversation;
  const held = pi.server.client.hold(ChatService, {sessionId, conversationId}, BACKGROUND_CONTEXT);
  try {
    await waitUntil(async () => {
      if (held.state.value.kind !== "live" && (await pi.store.record(sessionId))?.conversation === conversationId) throw new Error("Waiting for the main conversation.");
    });
    return await pi.chat.current(sessionId);
  } finally {
    held.release();
  }
}

export function oldSessionFile(root: string, id: string): string {
  const dir = join(oldFolder(root), "sessions", id);
  mkdirSync(dir, {recursive: true});
  return join(dir, "session.sqlite");
}
