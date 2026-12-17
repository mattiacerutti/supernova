import {existsSync} from "node:fs";
import {rm} from "node:fs/promises";
import {join} from "node:path";
import type {StoreSelf} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import type {
  ArchiveSessionPayload,
  ArchiveSessionResult,
  SessionIdPayload,
  ListArchivesPayload,
  ListArchivesResult,
  ListComposerSuggestionsPayload,
  ListComposerSuggestionsResult,
  ListModelsPayload,
  ListModelsResult,
  PinSessionPayload,
  RenameSessionPayload,
  SearchSessionsPayload,
  SearchSessionsResult,
} from "@supernova/contracts/services/sessions/procedures";
import {ArchiveSessionError, CreateSessionError, RenameSessionError} from "@supernova/contracts/services/sessions/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {ListedSession, SessionsView} from "@supernova/contracts/services/sessions/services";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";
import {toComposerSuggestions} from "@supernova/agent-runtime/features/sessions/lib/composer-suggestions";
import {toListedSession} from "@supernova/agent-runtime/features/sessions/lib/listed-session";
import {toAgentModelDetails} from "@supernova/agent-runtime/features/sessions/lib/map-model";
import {refreshAuthAndModels} from "@supernova/agent-runtime/features/sessions/lib/refresh-models";
import type {SessionRow, SessionTable} from "@supernova/agent-runtime/features/sessions/lib/catalog";
import {CATALOG_WINDOW, toRecord, toRow} from "@supernova/agent-runtime/features/sessions/lib/catalog";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import type {Resources} from "@supernova/agent-runtime/features/chat/contract";
import type {Providers} from "@supernova/agent-runtime/features/providers/contract";
import type {PiExtensions} from "@supernova/agent-runtime/features/extensions/contract";

export interface SessionsDeps {
  readonly root: string;
  readonly table: SessionTable;
  readonly tx: StoreSelf["tx"];
  readonly context: Context;
  readonly resources: Resources;
  readonly providers: Providers;
  readonly piExtensions: Pick<PiExtensions, "load">;
}

// The old catalog's order, which the sidebar shows.
function compareListed(a: SessionRecord, b: SessionRecord, sortAt: (record: SessionRecord) => string): number {
  return Number(b.pinned) - Number(a.pinned) || sortAt(b).localeCompare(sortAt(a)) || Buffer.compare(Buffer.from(b.id), Buffer.from(a.id));
}

function compareRecent(a: SessionRecord, b: SessionRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || Buffer.compare(Buffer.from(b.id), Buffer.from(a.id));
}

/** The live query re-runs in each write's commit, so reads are current once a write resolves. */
export class Sessions {
  public readonly root: string;
  private readonly deps: SessionsDeps;
  private readonly rows: () => readonly SessionRow[];
  private readonly changing = new Set<string>();
  private seen: readonly SessionRow[] | undefined;
  private byId = new Map<string, SessionRecord>();
  private readonly workspaceUses = new Map<string, number>();
  private archivedCount = 0;

  public constructor(deps: SessionsDeps, rows: () => readonly SessionRow[]) {
    this.deps = deps;
    this.root = deps.root;
    this.rows = rows;
  }

  public find(sessionId: string): SessionRecord | undefined {
    return this.records().get(sessionId);
  }

  public directory(id: string): string {
    return sessionDirectory(this.root, id);
  }

  public all(): IterableIterator<SessionRecord> {
    return this.records().values();
  }

  public isChanging(id: string): boolean {
    return this.changing.has(id);
  }

  public async exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (this.changing.has(id)) throw new Error("This chat is already being updated.");
    this.changing.add(id);
    try {
      return await operation();
    } finally {
      this.changing.delete(id);
    }
  }

  public sharedWorktree(record: SessionRecord): boolean {
    if (!record.worktree) return false;
    if (this.records().size >= CATALOG_WINDOW) return true;
    return (this.workspaceUses.get(record.worktree.path) ?? 0) > 1;
  }

  public async create(input: {
    readonly id: string;
    readonly projectPath: string;
    readonly worktree?: SessionWorktree;
    readonly worktreeIdentity?: string;
    readonly forkedFrom?: string;
    readonly title?: string;
  }): Promise<SessionRecord> {
    sessionDirectory(this.root, input.id);
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: input.id,
      projectPath: resolveProjectPath(input.projectPath),
      ...(input.worktree ? {worktree: input.worktree} : {}),
      ...(input.worktreeIdentity ? {worktreeIdentity: input.worktreeIdentity} : {}),
      ...(input.title ? {title: input.title} : {}),
      ...(input.forkedFrom ? {forkedFrom: input.forkedFrom} : {}),
      pinned: false,
      createdAt: now,
      updatedAt: now,
    };

    await this.deps.tx(async (tx) => {
      if ((await tx.get(this.deps.table, {id: input.id})) || existsSync(join(this.root, input.id)))
        throw new CreateSessionError({message: "A session with this id already exists."});
      tx.put(this.deps.table, toRow(record));
    }, this.deps.context);
    return record;
  }

  public async record(input: SessionIdPayload): Promise<ListedSession | null> {
    const record = this.find(input.sessionId);
    return record && !record.archivedAt ? this.listed(record) : null;
  }

  public async delete(input: SessionIdPayload): Promise<void> {
    await rm(sessionDirectory(this.root, input.sessionId), {force: true, recursive: true});
    if (this.find(input.sessionId)) await this.deps.tx((tx) => tx.delete(this.deps.table, {id: input.sessionId}), this.deps.context);
  }

  public async rename(input: RenameSessionPayload): Promise<void> {
    const title = input.title.trim();
    if (title.length === 0) throw new RenameSessionError({message: "Session title cannot be empty."});
    if (!this.find(input.sessionId)) throw new RenameSessionError({message: "Session not found."});

    await this.update(input.sessionId, (record) => ({...record, title}));
  }

  public async proposeTitle(input: {readonly sessionId: string; readonly title: string}): Promise<void> {
    const title = input.title.trim();
    if (!title || this.find(input.sessionId)?.title !== undefined) return;

    await this.update(input.sessionId, (record) => (record.title === undefined ? {...record, title} : record));
  }

  public async touch(input: {readonly sessionId: string; readonly at: string}): Promise<void> {
    await this.update(input.sessionId, (record) => (input.at > record.updatedAt ? {...record, updatedAt: input.at} : record));
  }

  public async pin(input: PinSessionPayload): Promise<void> {
    if (!this.find(input.sessionId)) throw new Error("Session not found.");

    await this.exclusive(input.sessionId, () => this.update(input.sessionId, (record) => ({...record, pinned: input.pinned})));
  }

  public async archive(input: ArchiveSessionPayload, expectedUpdate?: string): Promise<ArchiveSessionResult> {
    const {projectPath, sessionId} = input;
    if (!this.find(sessionId)) throw new ArchiveSessionError({message: "Session not found."});

    await this.update(sessionId, (current) => {
      if (current.archivedAt !== undefined) throw new ArchiveSessionError({message: "Session is already archived."});
      if (expectedUpdate && (current.updatedAt !== expectedUpdate || current.pinned)) throw new Error("Chat changed during cleanup.");
      return {...current, archivedAt: new Date().toISOString(), disposition: "archive"};
    });

    return {projectPath, sessionId};
  }

  public async restore({sessionId}: SessionIdPayload): Promise<void> {
    await this.update(sessionId, ({archivedAt, disposition, ...record}) => {
      if (!archivedAt || disposition !== "archive") throw new Error("Archived chat not found.");
      return {...record, updatedAt: new Date().toISOString()};
    });
  }

  public async markDeleting(id: string, expectedUpdate?: string): Promise<void> {
    sessionDirectory(this.root, id);
    await this.update(id, (record) => {
      if (expectedUpdate && (record.updatedAt !== expectedUpdate || (!record.archivedAt && record.pinned))) throw new Error("Chat changed during cleanup.");
      return {...record, archivedAt: record.archivedAt ?? new Date().toISOString(), disposition: "deleting"};
    });
  }

  public listArchives(input: ListArchivesPayload): ListArchivesResult {
    const query = input.text.trim().toLowerCase();
    const after = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    const projects = new Set<string>();
    const records: (SessionRecord & {archivedAt: string})[] = [];
    for (const record of this.all()) {
      const {id, archivedAt, projectPath} = record;
      if (!archivedAt || record.disposition !== "archive") continue;
      projects.add(projectPath);
      if (input.projectPath !== undefined && projectPath !== input.projectPath) continue;
      if (!(record.title ?? "Untitled session").toLowerCase().includes(query)) continue;
      if (after && (archivedAt > after.updatedAt || (archivedAt === after.updatedAt && id >= after.id))) continue;
      records.push({...record, archivedAt});
    }
    records.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const page = records.slice(0, input.limit);
    const last = page.at(-1);
    return {
      sessions: page.map((record) => ({...this.listed(record), archivedAt: record.archivedAt})),
      projects: [...projects].sort(),
      nextCursor: records.length > input.limit && last ? encodeCursor({id: last.id, updatedAt: last.archivedAt}) : null,
    };
  }

  public view(
    {openId, projects}: {readonly projects: Readonly<Record<string, number>>; readonly openId: string | null},
    anchors: ReadonlyMap<string, string> = new Map()
  ): SessionsView {
    const open = openId === null ? undefined : this.find(openId);
    const records = [...this.records().values()].filter((record) => record.archivedAt === undefined);
    const sortAt = (record: SessionRecord) => anchors.get(record.id) ?? record.updatedAt;
    return {
      projects: Object.fromEntries(
        Object.entries(projects).map(([projectPath, depth]) => {
          const path = resolveProjectPath(projectPath);
          const listed = records.filter((record) => record.projectPath === path).sort((a, b) => compareListed(a, b, sortAt));
          return [projectPath, {depth, loading: false, items: listed.slice(0, depth).map((record) => this.listed(record)), hasMore: listed.length > depth}];
        })
      ),
      open: open && !open.archivedAt ? this.listed(open) : null,
      ...(this.archivedCount ? {archivedCount: this.archivedCount} : {}),
      ...(open?.archivedAt ? {closed: {sessionId: open.id, projectPath: open.projectPath, deleted: open.disposition === "deleting"}} : {}),
    };
  }

  public async search(input: SearchSessionsPayload): Promise<SearchSessionsResult> {
    if (input.projectPaths.length === 0) return {sessions: [], nextCursor: null};

    const after = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    const query = input.text.trim().toLowerCase();
    const projects = new Set(input.projectPaths.map(resolveProjectPath));
    // A plain substring: `%` and `_` match themselves, as in the old catalog's escaped LIKE.
    const records = [...this.records().values()]
      .filter((record) => record.archivedAt === undefined && projects.has(record.projectPath) && (record.title ?? "").toLowerCase().includes(query))
      .sort(compareRecent)
      .filter(
        (record) =>
          after === undefined || record.updatedAt < after.updatedAt || (record.updatedAt === after.updatedAt && Buffer.compare(Buffer.from(record.id), Buffer.from(after.id)) < 0)
      );

    const page = records.slice(0, input.limit);
    const last = page.at(-1);
    return {sessions: page.map((record) => this.listed(record)), nextCursor: records.length > input.limit && last ? encodeCursor(last) : null};
  }

  public async listModels(input: ListModelsPayload): Promise<ListModelsResult> {
    // Pi extensions: a project's extensions register providers, which must exist before the models list.
    await this.deps.piExtensions.load(input.projectPath);
    const {providers} = this.deps;
    await refreshAuthAndModels(providers);
    return providers.available().map((model) => toAgentModelDetails(model, providers.models.getProvider(model.provider)?.name ?? model.provider));
  }

  public async listComposerSuggestions(input: ListComposerSuggestionsPayload): Promise<ListComposerSuggestionsResult> {
    return {items: toComposerSuggestions(await this.deps.resources.listSkills(input.projectPath))};
  }

  private listed(record: SessionRecord): ListedSession {
    const listed = toListedSession(record);
    return this.sharedWorktree(record) ? {...listed, sharedWorktree: true} : listed;
  }

  private records(): ReadonlyMap<string, SessionRecord> {
    const rows = this.rows();
    if (rows !== this.seen) {
      this.seen = rows;
      this.byId = new Map();
      this.workspaceUses.clear();
      this.archivedCount = 0;
      for (const row of rows) {
        this.byId.set(row.id, toRecord(row));
        if (row.disposition === "archive") this.archivedCount++;
        this.workspaceUses.set(row.projectPath, (this.workspaceUses.get(row.projectPath) ?? 0) + 1);
        if (row.worktree) this.workspaceUses.set(row.worktree.path, (this.workspaceUses.get(row.worktree.path) ?? 0) + 1);
      }
    }
    return this.byId;
  }

  private async update(sessionId: string, change: (record: SessionRecord) => SessionRecord): Promise<void> {
    await this.deps.tx(async (tx) => {
      const row = await tx.get(this.deps.table, {id: sessionId});
      if (!row) throw new Error("Session not found.");
      const current = toRecord(row);
      const next = change(current);
      if (next === current) return;
      if (next.id !== sessionId) throw new Error("A session record keeps its id.");
      tx.put(this.deps.table, toRow(next));
    }, this.deps.context);
  }
}

function sessionDirectory(root: string, id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error("Invalid session id.");
  return join(root, id);
}

type SearchPosition = {readonly id: string; readonly updatedAt: string};

function encodeCursor(record: SearchPosition): string {
  return Buffer.from(JSON.stringify({id: record.id, updatedAt: record.updatedAt})).toString("base64url");
}

function decodeCursor(cursor: string): SearchPosition {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {id?: unknown; updatedAt?: unknown};
    if (typeof value.id === "string" && typeof value.updatedAt === "string") return {id: value.id, updatedAt: value.updatedAt};
  } catch {}
  throw new Error("The search cursor is invalid.");
}
