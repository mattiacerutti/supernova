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

export const ModelCatalogRows = defineTable("catalogs", {
  version: 1,
  columns: {provider: str(), entry: json(unknown(), {version: 1})},
  key: ["provider"],
});

// pi-ai's `getDeviceId`: a login that sends it (OpenAI's agent host id) must get the same id every time.
export const InstallationRows = defineTable("installation", {
  version: 1,
  columns: {key: str(), id: str()},
  key: ["key"],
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
