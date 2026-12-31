import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {StoreStorage} from "@earendil-works/pi-durable/storage/store";
import {durableStorage, openHostStore} from "@supernova/engine/lib/chord/store";

export async function withDurable<T>(dir: string, read: (storage: StoreStorage) => Promise<T>): Promise<T> {
  const store = await openHostStore(dir, context);
  try {
    const storage = await durableStorage(store, context);
    try {
      return await read(storage);
    } finally {
      await storage.close(context);
    }
  } finally {
    await store.close(context);
  }
}
