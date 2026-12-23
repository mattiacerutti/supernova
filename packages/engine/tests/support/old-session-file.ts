import {mkdirSync} from "node:fs";
import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";

// pi-durable's SQLite storage as released Supernova servers left it, in its own DDL: schema 1 (pi-durable 1.2.0, 0.7.0)
// and schema 2 (1.5.1, 0.8.0, which only adds the `sleeping` task status). Taken from those releases' files; neither
// changes again, so neither does this.
const SCHEMA = (version: 1 | 2) => `
  CREATE TABLE durable_schema (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL CHECK (version >= 0)) STRICT;
  CREATE TABLE durable_metadata (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), next_id TEXT NOT NULL, next_seq INTEGER NOT NULL) STRICT;
  CREATE TABLE record_ids (id INTEGER PRIMARY KEY, record_type TEXT NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document'))) STRICT;
  CREATE TABLE conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER, owner_task_id INTEGER, record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
  CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, head INTEGER, commit_seq INTEGER NOT NULL, record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', ${version === 2 ? "'sleeping', " : ""}'completing', 'terminal')),
    abort_requested INTEGER NOT NULL CHECK (abort_requested IN (0, 1)), background INTEGER NOT NULL CHECK (background IN (0, 1)),
    record TEXT NOT NULL CHECK (json_valid(record))
  ) STRICT;
  CREATE TABLE submissions (
    id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, request_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')), record TEXT NOT NULL CHECK (json_valid(record))
  ) STRICT;
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, family INTEGER NOT NULL CHECK (family IN (0, 1)), key_value TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')), owner_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL, retired_at INTEGER, record TEXT NOT NULL CHECK (json_valid(record))
  ) STRICT;
  CREATE TABLE document_revisions (
    document_id INTEGER NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')), version INTEGER NOT NULL,
    content TEXT NOT NULL CHECK (json_valid(content)), PRIMARY KEY (document_id, seq)
  ) STRICT;
  INSERT INTO durable_schema VALUES (1, ${version});
`;

type Scope = {readonly kind: "session"} | {readonly kind: "conversation"; readonly conversationId: number};

interface Message {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/**
 * Writes one session file as an old release did, a record at a time: ids from one counter, each write its own Durable
 * commit (seq). Indexed strings are JSON string literals, as both schemas stored them.
 */
export class OldSessionFile {
  private readonly db: DatabaseSync;
  private nextId = 1;
  private seq = 0;

  public constructor(path: string, schema: 1 | 2) {
    mkdirSync(dirname(path), {recursive: true});
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA(schema));
    // One transaction for the whole file: SQLite syncs every autocommitted write, which is slow on Windows runners.
    this.db.exec("BEGIN");
  }

  public conversation(parent?: {readonly conversationId: number; readonly at: number}): number {
    const id = this.id("conversation");
    this.db.prepare("INSERT INTO conversations VALUES (?, NULL, NULL, ?)").run(id, JSON.stringify({id, ...(parent ? {parent} : {})}));
    return id;
  }

  /** A `pi.user` (or `kind`) entry for a user message, a `pi.assistant` one for an answer. */
  public entry(conversationId: number, message: Message, options?: {readonly kind?: string; readonly data?: unknown}): number {
    const id = this.id("entry");
    const model =
      message.role === "user"
        ? [{role: "user", content: message.text, timestamp: 0}]
        : [
            {
              role: "assistant",
              content: [{type: "text", text: message.text}],
              api: "faux:test",
              provider: "anthropic",
              model: "claude-sonnet",
              usage: USAGE,
              stopReason: "stop",
              timestamp: 0,
            },
          ];
    const kind = options?.kind ?? (message.role === "user" ? "pi.user" : "pi.assistant");
    const record = {kind, ...(options?.data === undefined ? {} : {data: options.data}), model, id, conversationId};
    this.db.prepare("INSERT INTO entries VALUES (?, ?, NULL, ?, ?)").run(id, conversationId, this.commit(), JSON.stringify(record));
    return id;
  }

  /** A singleton document created with `value` as its first base. */
  public document(kind: string, scope: Scope, value: object, options?: {readonly version?: number; readonly history?: "latest" | "rewindable"}): number {
    const id = this.id("document");
    const seq = this.commit();
    const ownerId = scope.kind === "conversation" ? scope.conversationId : 0;
    const history = scope.kind === "conversation" ? {history: options?.history ?? "latest", fork: options?.history === "rewindable" ? "asOf" : "initial"} : {};
    const record = {id, kind, scope, ...history, createdAt: seq};
    this.db.prepare("INSERT INTO documents VALUES (?, ?, 0, '\"\"', ?, ?, ?, NULL, ?)").run(id, JSON.stringify(kind), scope.kind, ownerId, seq, JSON.stringify(record));
    this.revision(id, "base", options?.version ?? 1, value, seq);
    return id;
  }

  /** A later revision of document `id`: a new base, or delta ops on the current one. */
  public change(id: number, kind: "base" | "delta", version: number, content: unknown): void {
    this.revision(id, kind, version, content, this.commit());
  }

  public close(): void {
    this.db.prepare("INSERT INTO durable_metadata VALUES (1, ?, ?)").run(String(this.nextId), this.seq + 1);
    this.db.exec("COMMIT");
    this.db.close();
  }

  private revision(id: number, kind: "base" | "delta", version: number, content: unknown, seq: number): void {
    this.db.prepare("INSERT INTO document_revisions VALUES (?, ?, ?, ?, ?)").run(id, seq, kind, version, JSON.stringify(content));
  }

  private id(type: string): number {
    const id = this.nextId++;
    this.db.prepare("INSERT INTO record_ids VALUES (?, ?)").run(id, type);
    return id;
  }

  private commit(): number {
    return ++this.seq;
  }
}

const USAGE = {input: 0, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 1, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}};
