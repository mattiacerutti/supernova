import type {StoreSelf, TableOf} from "@earendil-works/chord";
import {defineTable, json, query, str, unknown} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import type {Credential, CredentialInfo, CredentialStore, ModelsStore, ModelsStoreEntry} from "@earendil-works/pi-ai";
import {KeyedMutex} from "@supernova/agent-runtime/lib/keyed-mutex";

// One server per data root is the only writer, so an in-process lock per provider is all a rotated token needs.
export const CredentialRows = defineTable("credentials", {
  version: 1,
  columns: {provider: str(), credential: json(unknown(), {version: 1})},
  key: ["provider"],
});

export const ModelCatalogRows = defineTable("model-catalogs", {
  version: 1,
  columns: {provider: str(), entry: json(unknown(), {version: 1})},
  key: ["provider"],
});

const ALL_CREDENTIALS = query(CredentialRows);

export function isCredential(value: unknown): value is Credential {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.type === "api_key") return record.key === undefined || typeof record.key === "string";
  return record.type === "oauth" && typeof record.access === "string" && typeof record.refresh === "string" && typeof record.expires === "number";
}

export function tableCredentials(self: Pick<StoreSelf, "tx">, rows: TableOf<typeof CredentialRows>, context: Context): CredentialStore {
  const locks = new KeyedMutex<string>();
  const read = async (providerId: string): Promise<Credential | undefined> => {
    const row = await rows.get({provider: providerId}, context);
    return row && isCredential(row.credential) ? row.credential : undefined;
  };
  return {
    read: async (providerId, options) => {
      options?.signal?.throwIfAborted();
      return read(providerId);
    },
    list: async (options) => {
      options?.signal?.throwIfAborted();
      const listed: CredentialInfo[] = [];
      for await (const row of rows.rows(ALL_CREDENTIALS, context)) if (isCredential(row.credential)) listed.push({providerId: row.provider, type: row.credential.type});
      return listed;
    },
    modify: (providerId, fn, options) =>
      locks.withLock(providerId, async () => {
        options?.signal?.throwIfAborted();
        const current = await read(providerId);
        const next = await fn(current);
        if (next === undefined) return current;
        // Under the object's context, not the caller's: a refreshed token the provider rotated must be kept.
        await self.tx((tx) => tx.put(rows, {provider: providerId, credential: next}), context);
        return next;
      }),
    delete: (providerId) => locks.withLock(providerId, () => self.tx((tx) => tx.delete(rows, {provider: providerId}), context)),
  };
}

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

/** The models exist before any host, the tables only once `ProvidersData` opens: these forward to them then. */
export class StoredModels {
  private target: {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore} | undefined;

  public attach(target: {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore}): () => void {
    this.target = target;
    return () => {
      if (this.target === target) this.target = undefined;
    };
  }

  public readonly credentials: CredentialStore = {
    read: (providerId, options) => this.open().credentials.read(providerId, options),
    list: (options) => this.open().credentials.list(options),
    modify: (providerId, fn, options) => this.open().credentials.modify(providerId, fn, options),
    delete: (providerId, options) => this.open().credentials.delete(providerId, options),
  };

  public readonly modelsStore: ModelsStore = {
    read: (providerId, options) => this.open().modelsStore.read(providerId, options),
    write: (providerId, entry, options) => this.open().modelsStore.write(providerId, entry, options),
    delete: (providerId, options) => this.open().modelsStore.delete(providerId, options),
  };

  private open(): {readonly credentials: CredentialStore; readonly modelsStore: ModelsStore} {
    if (!this.target) throw new Error("The credential store is not open.");
    return this.target;
  }
}
