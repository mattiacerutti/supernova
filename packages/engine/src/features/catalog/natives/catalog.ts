import {ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {existsSync} from "node:fs";
import {rm} from "node:fs/promises";
import {join} from "node:path";
import type {StoreSelf} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import type {
  ArchiveSessionPayload,
  ArchiveSessionResult,
  SessionIdPayload,
  PinSessionPayload,
  RenameSessionPayload,
  SearchSessionsPayload,
  SearchSessionsResult,
} from "@supernova/contracts/services/catalog/procedures";
import {ArchiveSessionError, CreateSessionError, RenameSessionError} from "@supernova/contracts/services/catalog/procedures";
import type {SessionWorktree, SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {CatalogView} from "@supernova/contracts/services/catalog/services";
import {compareListed, compareRecent} from "@supernova/engine/features/catalog/lib/listing/ordering";
import {encodeCursor, decodeCursor} from "@supernova/engine/features/catalog/lib/listing/cursor";
import {resolveProjectPath} from "@supernova/engine/lib/project-path";
import {toSessionSummary} from "@supernova/engine/features/catalog/lib/listing/records";
import type {SessionRow, SessionTable} from "@supernova/engine/features/catalog/persistence/sessions";
import {toRow} from "@supernova/engine/features/catalog/persistence/sessions";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";

export interface CatalogDeps {
  readonly root: string;
  readonly table: SessionTable;
  readonly rows: {readonly value: readonly SessionRow[]};
  readonly tx: StoreSelf["tx"];
  readonly context: Context;
}

/** The live query re-runs in each write's commit, so reads are current once a write resolves. */
export class Catalog {
  public readonly root: string;
  private readonly deps: CatalogDeps;
  private seen: readonly SessionRow[] | undefined;
  private byId = new Map<string, SessionRecord>();

  public constructor(deps: CatalogDeps) {
    this.deps = deps;
    this.root = deps.root;
  }

  public find(sessionId: string): SessionRecord | undefined {
    return this.records().get(sessionId);
  }

  public async create(input: {
    readonly id: string;
    readonly projectPath: string;
    readonly worktree?: SessionWorktree;
    readonly forkedFrom?: string;
    readonly title?: string;
  }): Promise<SessionRecord> {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      id: input.id,
      conversation: ROOT_CONVERSATION_ID,
      projectPath: resolveProjectPath(input.projectPath),
      ...(input.worktree ? {worktree: input.worktree} : {}),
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

  public summary(sessionId: string): SessionSummary | null {
    return listedUnlessArchived(this.find(sessionId));
  }

  public async delete(input: SessionIdPayload): Promise<void> {
    await rm(join(this.root, input.sessionId), {force: true, recursive: true});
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

  public async setConversation(sessionId: string, conversation: number): Promise<void> {
    await this.update(sessionId, (record) => (record.conversation === conversation ? record : {...record, conversation}));
  }

  public async touch(input: {readonly sessionId: string; readonly at: string}): Promise<void> {
    await this.update(input.sessionId, (record) => (input.at > record.updatedAt ? {...record, updatedAt: input.at} : record));
  }

  public async pin(input: PinSessionPayload): Promise<void> {
    if (!this.find(input.sessionId)) throw new Error("Session not found.");

    await this.update(input.sessionId, (record) => ({...record, pinned: input.pinned}));
  }

  public async archive(input: ArchiveSessionPayload): Promise<ArchiveSessionResult> {
    const {projectPath, sessionId} = input;
    if (!this.find(sessionId)) throw new ArchiveSessionError({message: "Session not found."});

    await this.update(sessionId, (current) => {
      if (current.archivedAt !== undefined) throw new ArchiveSessionError({message: "Session is already archived."});
      return {...current, archivedAt: new Date().toISOString()};
    });

    return {projectPath, sessionId};
  }

  public view(
    {openId, projects}: {readonly projects: Readonly<Record<string, number>>; readonly openId: string | null},
    anchors: ReadonlyMap<string, string> = new Map()
  ): CatalogView {
    const records = [...this.records().values()].filter((record) => record.archivedAt === undefined);
    const sortAt = (record: SessionRecord) => anchors.get(record.id) ?? record.updatedAt;
    return {
      projects: Object.fromEntries(
        Object.entries(projects).map(([projectPath, depth]) => {
          const path = resolveProjectPath(projectPath);
          const listed = records.filter((record) => record.projectPath === path).sort((a, b) => compareListed(a, b, sortAt));
          return [projectPath, {depth, loading: false, items: listed.slice(0, depth).map(toSessionSummary), hasMore: listed.length > depth}];
        })
      ),
      open: openId === null ? null : this.summary(openId),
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
    return {sessions: page.map(toSessionSummary), nextCursor: records.length > input.limit && last ? encodeCursor(last) : null};
  }

  private records(): ReadonlyMap<string, SessionRecord> {
    const rows = this.deps.rows.value;
    if (rows !== this.seen) {
      this.seen = rows;
      this.byId = new Map(rows.map((row) => [row.id, row]));
    }
    return this.byId;
  }

  private async update(sessionId: string, change: (record: SessionRecord) => SessionRecord): Promise<void> {
    await this.deps.tx(async (tx) => {
      const row = await tx.get(this.deps.table, {id: sessionId});
      if (!row) throw new Error("Session not found.");
      const current = row;
      const next = change(current);
      if (next === current) return;
      if (next.id !== sessionId) throw new Error("A session record keeps its id.");
      tx.put(this.deps.table, toRow(next));
    }, this.deps.context);
  }
}

function listedUnlessArchived(record: SessionRecord | undefined): SessionSummary | null {
  return record && record.archivedAt === undefined ? toSessionSummary(record) : null;
}
