import {mkdir} from "node:fs/promises";
import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";

const LOCK_RETRY_MS = 50;
const SQLITE_BUSY = 5;

function isBusy(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && error.errcode === SQLITE_BUSY;
}

function tryLock(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path, {timeout: 0});
  try {
    db.exec("PRAGMA journal_mode = MEMORY");
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    if (isBusy(error)) return undefined;
    throw error;
  }
}

/** SQLite's lock is the OS's, dropped with its process; Chord's socket lock leaves a stale file on macOS after a crash. */
export async function lockFile(path: string, options: {readonly waitMs: number}): Promise<() => void> {
  await mkdir(dirname(path), {recursive: true});
  const deadline = Date.now() + options.waitMs;
  for (;;) {
    const db = tryLock(path);
    if (db) return () => db.close();
    if (Date.now() >= deadline) throw new FileLockedError(path);
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }
}

export class FileLockedError extends Error {
  public constructor(path: string) {
    super(`${path} is locked by another process.`);
  }
}
