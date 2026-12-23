import type {StoreSelf, TableOf} from "@earendil-works/chord";
import {defineTable, json, str, unknown} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import type {ModelsStore, ModelsStoreEntry} from "@earendil-works/pi-ai";
export const ModelCatalogRows = defineTable("model-catalogs", {
  version: 1,
  columns: {provider: str(), entry: json(unknown(), {version: 1})},
  key: ["provider"],
});

export function tableModelsStore(self: Pick<StoreSelf, "tx">, rows: TableOf<typeof ModelCatalogRows>, context: Context): ModelsStore {
  return {
    read: async (providerId, options) => {
      options?.signal?.throwIfAborted();
      return (await rows.get({provider: providerId}, context))?.entry as ModelsStoreEntry | undefined;
    },
    write: async (providerId, entry, options) => {
      options?.signal?.throwIfAborted();
      // Strict JSON: a cell refuses `undefined`, which an entry's `etag` may hold.
      await self.tx((tx) => tx.put(rows, {provider: providerId, entry: JSON.parse(JSON.stringify(entry)) as unknown}), context);
    },
    delete: async (providerId) => {
      await self.tx((tx) => tx.delete(rows, {provider: providerId}), context);
    },
  };
}
