import {join} from "node:path";
import type {ChordStore} from "@earendil-works/chord";
import {openStore, sqliteBackend} from "@earendil-works/chord";
import {privateDirectory, privateStore} from "@earendil-works/chord/app/files";
import type {Context} from "@earendil-works/chord/context";
import {openNodeSqliteDatabase} from "@earendil-works/chord/sqlite/node";
import {StoreStorage} from "@earendil-works/pi-durable/storage/store";

export const STORE_FILE = "store.sqlite";
/** Fixed once written: renaming it orphans every session's records. */
export const DURABLE_OWNER = "supernova.data.conversations";

/** Private (0700 and 0600): the server's store holds credentials. */
export async function openHostStore(dir: string, context: Context): Promise<ChordStore> {
  await privateDirectory(dir);
  const path = join(dir, STORE_FILE);
  await privateStore(path);
  return openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
}

export function durableStorage(store: ChordStore, context: Context): Promise<StoreStorage> {
  return StoreStorage.open(store, DURABLE_OWNER, context);
}
