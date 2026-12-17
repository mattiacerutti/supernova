// The old folder is the backup: nothing in it changes except the renamed `checkpoints/` and `npm/`. Procedure and
// guarantees: docs/internal/session-runtime.md#the-move-to-stores.
import {copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync} from "node:fs";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {isDeepStrictEqual} from "node:util";
import type {Columns, ChordStore, Table, TableDefinition, Tx} from "@earendil-works/chord";
import {createHost, defineFacet, defineDocument, local, map, query, str} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {Credential} from "@earendil-works/pi-ai";
import type {StoreStorage} from "@earendil-works/pi-durable/storage/store";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {DurableCounts} from "@supernova/agent-runtime/migrations/user-data/durable";
import {convertDurable, verifyDurable} from "@supernova/agent-runtime/migrations/user-data/durable";
import type {OldSession} from "@supernova/agent-runtime/migrations/user-data/old-session";
import {readOldSession} from "@supernova/agent-runtime/migrations/user-data/old-session";
import type {Rewritten, VersionOneState} from "@supernova/agent-runtime/migrations/user-data/turn-entries";
import {rewrittenCounts, verifyTurnEntries, versionOneState, writeTurnEntries} from "@supernova/agent-runtime/migrations/user-data/turn-entries";
import {ProvidersData} from "@supernova/agent-runtime/features/providers/contract";
import {SessionsData} from "@supernova/agent-runtime/features/sessions/contract";
import type {SessionRow} from "@supernova/agent-runtime/features/sessions/lib/catalog";
import {SessionRows} from "@supernova/agent-runtime/features/sessions/lib/catalog";
import {durableStorage, openHostStore} from "@supernova/agent-runtime/lib/chord/store";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";
import {CredentialRows, isCredential} from "@supernova/agent-runtime/features/providers/lib/storage";

export const OLD_FOLDER = join("userdata", "agent");
const OLD_SESSION_FILE = "session.sqlite";
// Main's turn-entries rewrite renamed the file here first: a crash before its second rename left only this one.
const OLD_SESSION_BACKUP = "session.pre-migration.sqlite";
const JOURNAL = ["", "-wal", "-shm"];
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONFIGURATION_FILES = ["settings.json", "models.json"];

export interface MigrationSummary {
  readonly root: string;
  readonly dryRun: boolean;
  readonly configuration: readonly string[];
  readonly catalog: Moved;
  readonly credentials: Moved;
  readonly checkpoints: "migrated" | "done" | "absent" | "kept";
  readonly sessions: {
    readonly migrated: readonly string[];
    readonly skipped: readonly string[];
    readonly failed: readonly {readonly id: string; readonly error: string}[];
  };
  readonly entries: number;
  readonly documents: number;
}

type Moved = {readonly kind: "migrated"; readonly count: number} | {readonly kind: "done"} | {readonly kind: "absent"};

// Once nothing failed: later starts skip the scan.
// When each migration finished, by name; later starts skip what is here.
const CompletedDoc = defineDocument("completed", {version: 1, schema: map(str()), initial: () => ({}), persist: true, checkpointWhen: () => true});
const MigrationsData = local("supernova.data.migrations", {version: 1, params: {}, members: {}});
const USER_DATA = "user-data";
const CATALOG_COPIED = "user-data-catalog";

/** Reads, then optionally changes, the completed migrations, on a host of `store` of its own. */
async function withCompleted<T>(store: ChordStore, fn: (completed: Readonly<Record<string, string>>, mark: (name: string) => Promise<void>) => Promise<T>): Promise<T> {
  let outcome: {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: unknown} | undefined;
  const facet = defineFacet<RuntimePrincipal>((host) =>
    host.serve(MigrationsData, (_params, self) => {
      const doc = self.document(CompletedDoc);
      self.open(
        async () => {
          try {
            const mark = async (name: string) => void (await self.tx(async (tx) => void ((await tx.draft(doc))[name] = new Date().toISOString()), context));
            outcome = {ok: true, value: await fn(doc.value, mark)};
          } catch (error) {
            outcome = {ok: false, error};
          }
          return null;
        },
        () => undefined
      );
      return {};
    })
  );
  const host = createHost<RuntimePrincipal>({principal: {kind: "server"}, store, onError: () => undefined});
  try {
    const report = await host.load([{name: "@supernova/migrations", facet}], context);
    if (report.failed.length > 0) throw report.failed[0]!.error;
    (await host.get(MigrationsData, {}, context)).release();
  } finally {
    await host.close(context);
  }
  if (!outcome) throw new Error("The migration could not open its record.");
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

type Run = <R>(fn: (tx: Tx) => R | Promise<R>) => Promise<R>;

/** Rows are written under `owner`, the server object's type name, so that object finds them once the server starts. */
async function withTable<C extends Columns, K extends readonly string[], T>(
  store: ChordStore,
  owner: string,
  definition: TableDefinition<C, K>,
  fn: (table: Table<C, K>, run: Run) => Promise<T>
): Promise<T> {
  const Owner = local(owner, {version: 1, params: {}, members: {}});
  let outcome: {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: unknown} | undefined;
  const facet = defineFacet<RuntimePrincipal>((host) =>
    host.serve(Owner, (_params, self) => {
      const table = self.table(definition);
      self.open(
        async () => {
          try {
            outcome = {ok: true, value: await fn(table, (run) => self.tx(run, context))};
          } catch (error) {
            outcome = {ok: false, error};
          }
          return null;
        },
        () => undefined
      );
      return {};
    })
  );
  const errors: unknown[] = [];
  const host = createHost<RuntimePrincipal>({principal: {kind: "server"}, store, onError: (error) => errors.push(error)});
  try {
    const report = await host.load([{name: "@supernova/migration", facet}], context);
    if (report.failed.length > 0) throw report.failed[0]!.error;
    // A host-lifetime object starts with the host; this waits for it.
    (await host.get(Owner, {}, context)).release();
  } finally {
    await host.close(context);
  }
  if (!outcome) throw errors[0] ?? new Error(`The migration could not open ${owner}.`);
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

async function rowsOf<C extends Columns, K extends readonly string[]>(table: Table<C, K>, definition: TableDefinition<C, K>) {
  const rows = [];
  for await (const row of table.rows(query(definition), context)) rows.push(row);
  return rows;
}

function copySqlite(from: string, to: string): void {
  mkdirSync(dirname(to), {recursive: true, mode: 0o700});
  for (const suffix of JOURNAL) if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
}

/** Reads both of the old catalog's schema versions, 1 and 2. */
function readOldCatalog(path: string): SessionRow[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const version = Number((db.prepare("PRAGMA user_version").get() as {user_version: number}).user_version);
    if (version < 1 || version > 2) throw new Error(`catalog.sqlite: unsupported schema version ${version}`);
    const text = (value: unknown) => (value === null || value === undefined ? undefined : String(value));
    return (db.prepare("SELECT * FROM sessions ORDER BY id").all() as Record<string, unknown>[]).map((row) => {
      const branch = text(row.worktree_branch);
      const worktreePath = text(row.worktree_path);
      const title = text(row.title);
      const forkedFrom = text(row.forked_from);
      const archivedAt = text(row.archived_at);
      return {
        id: String(row.id),
        // Version 2 resolved project paths in SQL; version 1's are resolved here.
        projectPath: resolveProjectPath(String(row.project_path)),
        ...(branch !== undefined && worktreePath !== undefined ? {worktree: {branch, path: worktreePath}} : {}),
        ...(title !== undefined ? {title} : {}),
        ...(forkedFrom !== undefined ? {forkedFrom} : {}),
        pinned: row.pinned === 1,
        ...(archivedAt !== undefined ? {archivedAt} : {}),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    });
  } finally {
    db.close();
  }
}

function readOldCredentials(path: string): Map<string, Credential> {
  const content = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  const parsed: unknown = content.trim() ? JSON.parse(content) : {};
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("auth.json: expected an object");
  const credentials = new Map<string, Credential>();
  for (const [provider, credential] of Object.entries(parsed)) {
    if (!isCredential(credential)) throw new Error(`auth.json: the credential of ${provider} is not valid`);
    credentials.set(provider, credential);
  }
  return credentials;
}

/** A table that already holds rows is a finished move from an earlier start. */
async function moveRows<C extends Columns, K extends readonly string[], R>(
  store: ChordStore,
  owner: string,
  definition: TableDefinition<C, K>,
  rows: readonly R[],
  keyOf: (row: R) => string
): Promise<"migrated" | "done"> {
  const written = await withTable(store, owner, definition, async (table, run) => {
    if ((await table.count(query(definition), context)) > 0) return "done" as const;
    await run((tx) => {
      for (const row of rows) tx.put(table, row as never);
    });
    return "migrated" as const;
  });
  if (written === "done") return "done";
  // Read back on a host of its own: what was committed is what is stored.
  const stored = (await withTable(store, owner, definition, (table) => rowsOf(table, definition))) as unknown as R[];
  const sorted = (list: readonly R[]) => [...list].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  if (!isDeepStrictEqual(sorted(stored), sorted(rows))) throw new Error(`${definition.name} differs after the move.`);
  return "migrated";
}

async function migrateSession(oldRoot: string, work: string, id: string, dryRun: boolean): Promise<"done" | DurableCounts> {
  const oldDir = join(oldRoot, "sessions", id);
  const target = join(work, "sessions", id);
  // Only a verified store is renamed to `target`.
  if (!dryRun && existsSync(target)) return "done";
  const staging = join(work, "sessions", `.${id}.migrating`);
  // What a crash left of an earlier attempt is built again.
  rmSync(staging, {recursive: true, force: true});
  // A copy: opening the file read-only may still checkpoint its journal.
  const copy = join(staging, ".old", OLD_SESSION_FILE);
  copySqlite(oldSessionPath(oldDir)!, copy);
  const old = readOldSession(copy);
  rmSync(join(staging, ".old"), {recursive: true, force: true});

  // A version 1 session's entries are rewritten into turns; a later one is replayed as it is.
  const versionOne = versionOneState(old);
  const counts = versionOne ? await rewriteVersionOne(old, versionOne, staging) : await replay(old, staging);
  if (!dryRun) renameSync(staging, target);
  return counts;
}

async function replay(old: OldSession, staging: string): Promise<DurableCounts> {
  const store = await openHostStore(staging, context);
  let converted: Awaited<ReturnType<typeof convertDurable>>;
  try {
    const storage = await durableStorage(store, context);
    converted = await convertDurable(old, storage, store, context);
    await storage.close(context);
  } finally {
    await store.close(context);
  }
  // Read back on a store of its own: what was committed is what is stored.
  await withDurable(staging, (after) => verifyDurable(old, after, converted.seqs, context));
  return converted.counts;
}

async function rewriteVersionOne(old: OldSession, state: VersionOneState, staging: string): Promise<DurableCounts> {
  const store = await openHostStore(staging, context);
  let rewritten: Rewritten;
  try {
    rewritten = await writeTurnEntries(old, state, store, context);
  } finally {
    await store.close(context);
  }
  let counts: {readonly conversations: number; readonly documents: number} = {conversations: 0, documents: 0};
  await withDurable(staging, async (after) => {
    await verifyTurnEntries(old, state, rewritten, after, context);
    counts = await rewrittenCounts(after, context);
  });
  return {...counts, entries: rewritten.ids.size, tasks: 0, submissions: 0, revisions: 0};
}

async function withDurable(dir: string, read: (storage: StoreStorage) => Promise<void>): Promise<void> {
  const store = await openHostStore(dir, context);
  try {
    const storage = await durableStorage(store, context);
    try {
      await read(storage);
    } finally {
      await storage.close(context);
    }
  } finally {
    await store.close(context);
  }
}

function oldSessionPath(dir: string): string | undefined {
  return [OLD_SESSION_FILE, OLD_SESSION_BACKUP].map((name) => join(dir, name)).find((path) => existsSync(path));
}

function sessionIds(oldRoot: string): string[] {
  const sessions = join(oldRoot, "sessions");
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions, {withFileTypes: true})
    .filter((entry) => entry.isDirectory() && SESSION_ID.test(entry.name) && oldSessionPath(join(sessions, entry.name)) !== undefined)
    .map((entry) => entry.name)
    .sort();
}

/** `serverStore` must have no host open: the migration is its only writer. `dryRun` changes nothing in `root`. */
export async function migrateUserData(input: {readonly root: string; readonly serverStore: ChordStore; readonly dryRun?: boolean}): Promise<MigrationSummary | undefined> {
  const {root, serverStore} = input;
  const dryRun = input.dryRun ?? false;
  const oldRoot = join(root, OLD_FOLDER);
  if (!existsSync(oldRoot)) return undefined;
  const completed = await withCompleted(serverStore, async (markers) => ({finished: markers[USER_DATA] !== undefined, catalog: markers[CATALOG_COPIED] !== undefined}));
  if (completed.finished && !dryRun) return undefined;

  const work = dryRun ? await mkdtemp(join(tmpdir(), "supernova-migrate-dry-run-")) : root;
  try {
    const configuration: string[] = [];
    for (const name of CONFIGURATION_FILES) {
      // A file at the root already is the user's, edited after a migration that did not finish.
      if (!existsSync(join(oldRoot, name)) || existsSync(join(root, name))) continue;
      if (!dryRun) copyFileSync(join(oldRoot, name), join(root, name));
      configuration.push(name);
    }

    // The server's tables: a dry run writes them into a scratch store, the real one into the root's.
    const store = dryRun ? await openHostStore(join(work, "server"), context) : serverStore;
    let catalog: Moved = {kind: "absent"};
    const deleted = new Set<string>();
    let credentials: Moved = {kind: "absent"};
    try {
      const catalogPath = join(oldRoot, "sessions", "catalog.sqlite");
      if (existsSync(catalogPath)) {
        // Read from a copy: opening the file may checkpoint its journal.
        copySqlite(catalogPath, join(work, ".catalog", "catalog.sqlite"));
        const rows = readOldCatalog(join(work, ".catalog", "catalog.sqlite"));
        rmSync(join(work, ".catalog"), {recursive: true, force: true});
        // A failed conversion retries from the backup. The live catalog can now be empty because the user deleted every chat.
        const moved = completed.catalog && !dryRun ? "done" : await moveRows(store, SessionsData.name, SessionRows, rows, (row) => row.id);
        if (moved === "done") {
          const live = await withTable(store, SessionsData.name, SessionRows, async (table) => new Set((await rowsOf(table, SessionRows)).map((row) => row.id)));
          for (const row of rows) if (!live.has(row.id)) deleted.add(row.id);
        }
        if (!dryRun && !completed.catalog) await withCompleted(serverStore, (_markers, mark) => mark(CATALOG_COPIED));
        catalog = moved === "done" ? {kind: "done"} : {kind: "migrated", count: rows.length};
      }
      const authPath = join(oldRoot, "auth.json");
      if (existsSync(authPath)) {
        const rows = [...readOldCredentials(authPath)].map(([provider, credential]) => ({provider, credential}));
        const moved = await moveRows(store, ProvidersData.name, CredentialRows, rows, (row) => row.provider);
        credentials = moved === "done" ? {kind: "done"} : {kind: "migrated", count: rows.length};
      }
    } finally {
      if (dryRun) await store.close(context);
    }

    // Pi extensions: moved where Pi's package manager now looks, so none is installed again.
    if (existsSync(join(oldRoot, "npm")) && !existsSync(join(root, "extensions", "npm"))) {
      if (!dryRun) {
        mkdirSync(join(root, "extensions"), {recursive: true, mode: 0o700});
        renameSync(join(oldRoot, "npm"), join(root, "extensions", "npm"));
      }
      configuration.push("npm");
    }

    // Safe to rename: shadow repositories hold no paths into the data folder.
    let checkpoints: MigrationSummary["checkpoints"] = "absent";
    if (existsSync(join(oldRoot, "checkpoints"))) {
      if (existsSync(join(root, "checkpoints"))) checkpoints = "kept";
      else {
        if (!dryRun) renameSync(join(oldRoot, "checkpoints"), join(root, "checkpoints"));
        checkpoints = "migrated";
      }
    } else if (existsSync(join(root, "checkpoints"))) checkpoints = "done";

    const sessions = {migrated: [] as string[], skipped: [] as string[], failed: [] as {id: string; error: string}[]};
    let entries = 0;
    let documents = 0;
    mkdirSync(join(work, "sessions"), {recursive: true, mode: 0o700});
    for (const id of sessionIds(oldRoot)) {
      if (deleted.has(id)) continue;
      try {
        const result = await migrateSession(oldRoot, work, id, dryRun);
        if (result === "done") {
          sessions.skipped.push(id);
          continue;
        }
        sessions.migrated.push(id);
        entries += result.entries;
        documents += result.documents;
      } catch (error) {
        sessions.failed.push({id, error: error instanceof Error ? error.message : String(error)});
      }
    }

    if (!dryRun && sessions.failed.length === 0) {
      await withCompleted(serverStore, (_completed, mark) => mark(USER_DATA));
    }
    return {root, dryRun, configuration, catalog, credentials, checkpoints, sessions, entries, documents};
  } finally {
    if (dryRun) rmSync(work, {recursive: true, force: true});
  }
}
