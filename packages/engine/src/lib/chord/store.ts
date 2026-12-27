import {chmod, mkdir, open} from "node:fs/promises";
import {join} from "node:path";
import type {ChordStore} from "@earendil-works/chord";
import {openStore, sqliteBackend} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {openNodeSqliteDatabase} from "@earendil-works/chord/sqlite/node";
import {StoreStorage} from "@earendil-works/pi-durable/storage/store";

export const STORE_FILE = "store.sqlite";
/** Fixed once written: renaming it orphans every session's records. */
export const DURABLE_OWNER = "supernova.data.conversations";

/** Private (0700 and 0600): the server's store holds credentials. */
export async function openHostStore(dir: string, context: Context): Promise<ChordStore> {
  await mkdir(dir, {recursive: true, mode: 0o700});
  await chmod(dir, 0o700);
  const path = join(dir, STORE_FILE);
  // SQLite inherits the database mode for new journals. Tighten any left by a previous run too.
  await (await open(path, "a", 0o600)).close();
  await chmod(path, 0o600);
  for (const suffix of ["-wal", "-shm"]) {
    try {
      await chmod(path + suffix, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
}

export function durableStorage(store: ChordStore, context: Context): Promise<StoreStorage> {
  return StoreStorage.open(store, DURABLE_OWNER, context);
}
