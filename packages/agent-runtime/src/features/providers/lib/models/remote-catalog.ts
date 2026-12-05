// Ported from Pi's packages/coding-agent/src/core/remote-catalog-provider.ts at v1.5.1 (dd30101cf), MIT; tracked (see
// docs/internal/development.md). Unlike upstream, as p3: a catalog never sets a model's endpoint; no OpenRouter catalog.
import type {AnyModel, ModelsStoreEntry, ModelType, Provider} from "@earendil-works/pi-ai";
import {formatUserAgent, getModelType, isModelType} from "@earendil-works/pi-ai";

export const DEFAULT_CATALOG_BASE_URL = "https://pi.dev";
const REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS = 4_000;
const REMOTE_CATALOG_RETRIES = 2;
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
export const REMOTE_CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Sent as `?types=`, so the catalog server returns the full-type shard. */
const REMOTE_CATALOG_MODEL_TYPES: readonly ModelType[] = ["chat", "image", "classifier"];
/** A catalog may not choose where a key is sent. */
const ENDPOINT_FIELDS = ["provider", "api", "baseUrl", "headers"] as const;

function isSupportedModelType(model: {type?: unknown}): boolean {
  return model.type === undefined || (typeof model.type === "string" && REMOTE_CATALOG_MODEL_TYPES.includes(model.type as ModelType));
}

/** A catalog-only model takes the endpoint of a built-in model with the same api. */
function mergeModels<TModel extends AnyModel>(baseline: readonly TModel[], dynamic: readonly TModel[]): TModel[] {
  const merged = new Map<string, TModel>();
  const byApi = new Map<string, TModel>();
  for (const model of baseline) {
    merged.set(`${getModelType(model)}\0${model.id}`, model);
    if (!byApi.has(model.api)) byApi.set(model.api, model);
  }
  for (const model of dynamic) {
    const key = `${getModelType(model)}\0${model.id}`;
    const base = merged.get(key) ?? byApi.get(model.api);
    if (base === undefined) continue;
    // Absent fields too, so a catalog's own `baseUrl` or `headers` never survive.
    const entry: Record<string, unknown> = {...model};
    for (const field of ENDPOINT_FIELDS) {
      if (base[field] === undefined) delete entry[field];
      else entry[field] = base[field];
    }
    merged.set(key, entry as TModel);
  }
  return [...merged.values()];
}

function parseCatalog(providerId: string, value: unknown): AnyModel[] {
  const entries = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && "models" in value && Array.isArray(value.models)
      ? value.models
      : typeof value === "object" && value !== null
        ? Object.values(value)
        : undefined;
  if (!entries) throw new Error(`Invalid model catalog for provider "${providerId}"`);
  return entries
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null && "id" in entry)
    .filter(isSupportedModelType)
    .map((model) => ({...model, provider: providerId}) as AnyModel);
}

async function readCatalog(providerId: string, response: Response): Promise<{models: AnyModel[]; lastModified: number; etag: string | undefined}> {
  const lastModified = Date.parse(response.headers.get("last-modified") ?? "");
  return {
    models: parseCatalog(providerId, await response.json()),
    lastModified: Number.isNaN(lastModified) ? 0 : lastModified,
    etag: response.headers.get("etag") ?? undefined,
  };
}

function isNewer(lastModified: number | undefined, localGeneratedAt: number | undefined): boolean {
  return localGeneratedAt === undefined || (lastModified !== undefined && lastModified > localGeneratedAt);
}

function remoteModels(entry: ModelsStoreEntry | undefined, localGeneratedAt: number | undefined): readonly AnyModel[] {
  return entry && isNewer(entry.lastModified, localGeneratedAt) ? entry.models : [];
}

async function requestCatalog(providerId: string, catalogBaseUrl: string, signal: AbortSignal, validator?: string): Promise<Response> {
  const url = new URL(`/api/models/providers/${encodeURIComponent(providerId)}`, catalogBaseUrl);
  url.searchParams.set("types", REMOTE_CATALOG_MODEL_TYPES.join(","));
  const headers = {accept: "application/json", "User-Agent": formatUserAgent(), ...(validator ? {"if-none-match": validator} : {})};
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(REMOTE_CATALOG_ATTEMPT_TIMEOUT_MS)]);
    try {
      const response = await fetch(url, {headers, signal: attemptSignal});
      if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt >= REMOTE_CATALOG_RETRIES) return response;
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (signal.aborted || attempt >= REMOTE_CATALOG_RETRIES) throw error;
    }
  }
}

export function withRemoteCatalog(provider: Provider, catalogBaseUrl: string, localGeneratedAt: number | undefined): Provider {
  let dynamicModels: readonly AnyModel[] = [];

  return {
    ...provider,
    getModels: () =>
      mergeModels(
        provider.getModels(),
        dynamicModels.filter((model) => isModelType(model, "chat"))
      ),
    getAllModels: () => mergeModels(provider.getAllModels?.() ?? provider.getModels(), dynamicModels),
    // pi.dev serves the catalog, so a stale provider login must not block or fail its refresh.
    refreshModelsAuth: "configured",
    refreshModels: async (context) => {
      const stored = context.stored;
      const restored = remoteModels(stored, localGeneratedAt).filter((model) => model.provider === provider.id);
      if (!(await context.publish({update: () => (dynamicModels = restored)}))) return;
      if (!context.allowNetwork || context.signal.aborted) return;
      // An entry without lastModified (after a failed first request) is always refetched: remoteModels() ignores it.
      if (!context.force && stored?.checkedAt !== undefined && stored.lastModified !== undefined && Date.now() - stored.checkedAt < REMOTE_CATALOG_REFRESH_INTERVAL_MS) return;

      // Only revalidate when a cached body backs the validator, so a 304 can never leave the overlay empty.
      const validator = stored && stored.models.length > 0 ? stored.etag : undefined;
      const response = await requestCatalog(provider.id, catalogBaseUrl, context.signal, validator);
      if (context.signal.aborted) return;
      const checkedAt = Date.now();
      if (response.status === 304 && stored) {
        await context.publish({persist: {...stored, checkedAt}});
        return;
      }
      if (response.status === 404 || response.status === 501) {
        await context.publish({persist: {...(stored ?? {models: []}), checkedAt, lastModified: 0, etag: undefined}});
        return;
      }
      if (!response.ok) {
        // Transient: the cached body and its validator stay valid for the next revalidation.
        await context.publish({persist: {...(stored ?? {models: []}), checkedAt}});
        throw new Error(`Model catalog request failed for ${provider.id}: ${response.status}`);
      }
      const catalog = await readCatalog(provider.id, response);
      if (context.signal.aborted) return;
      const entry: ModelsStoreEntry = {...catalog, checkedAt};
      const published = remoteModels(entry, localGeneratedAt);
      await context.publish({persist: entry, update: () => (dynamicModels = published)});
    },
  };
}
