# Session runtime

## Design and goals

pi-durable owns execution and persisted session state. Supernova adds turn entries, workspace checkpoints, project/session metadata, and product recovery policy. The browser receives the server's chat document (`ChatDocument`) and builds the timeline; it does not maintain a competing execution model.

The active run is part of the durable engine view, not a separate uncommitted browser stream. Published engine output has already been committed, so reopening a session can recover interrupted work rather than treating it as lost.

Preserve these goals:

1. **Server-owned work:** acceptance must not tie execution to a request, route, or subscription.
2. **Independent sessions:** different sessions run concurrently without sharing lifecycle state or a storage commit line.
3. **Single-run consistency:** navigation and manual compaction cannot race a session's active work; busy sends are rejected.
4. **pi-durable's shapes end to end:** carry engine-owned state rather than inventing lookalike models; timeline rows are a client rendering concern.
5. **Responsive streaming:** propagate changes, not a growing copy of the whole transcript.
6. **Distinct failure outcomes:** rejection, run failure, user abort, disconnect, and shutdown are not interchangeable.

Client-owned execution, durable client replay of every stream event, and multi-client fencing are not goals of this design.

## Ownership and storage

Start with [Chat](../../packages/agent-runtime/src/features/chat/natives/chat.ts) for product coordination and [SessionFile](../../packages/agent-runtime/src/features/chat/natives/session-file.ts) for the engine boundary: it is the only writer of the Durable harness and our turn records, and its [Transcript](../../packages/agent-runtime/src/features/chat/natives/transcript.ts) reads what the timeline shows. A session's host owns its store: the hosts open `sessions/<id>/store.sqlite` before the host and closes it after, `ChatState` opens `Chat` over it, and the host gets its catalog record once, when it starts. [Sessions](../../packages/agent-runtime/src/features/sessions/natives/sessions.ts) holds the catalog and the session folders, nothing open.

| State                                 | Owner                                | Lifetime       |
| ------------------------------------- | ------------------------------------ | -------------- |
| Transcript, runs, tasks               | Durable, in the session's store      | Durable        |
| Turn checkpoints and navigation       | Supernova document beside it         | Durable        |
| Project/session metadata              | Catalog table, in the server's store | Durable        |
| Published document, activity, notices | Server runtime                       | Server process |
| Loaded history and optimistic intent  | Client `ChatHistory`, optimism       | Client process |

Each session has its own store. This isolates storage failures and commit contention and allows idle sessions to close. One host writes a store; a reader outside it (a test's check of what was committed) opens a second, read-only connection. The catalog is a separate table because Durable cannot list sessions by project: lookup, listings and search must not open every session.

The catalog is a Chord table served by `SessionsData`, with a live query over every row (`CATALOG_WINDOW`). Each write is one transaction of that store, which re-runs the query in its commit, so the sidebar's view, derived from the rows, is current before the write resolves. `Sessions` reads the query's last result: lookups, project windows and search run in memory. That costs one query per catalog write and every row in memory; revisit with per-project windows if a catalog reaches tens of thousands of sessions. The table lives in [session-catalog.ts](../../packages/agent-runtime/src/features/sessions/natives/session-catalog.ts).

### Persistence changes

These stores are user data across releases. Migrate in place; never require deletion of session data to upgrade.

- Change a table with `evolveTable`, never by editing an applied definition. Owner names (`supernova.data.*`) are fixed once written.
- Version changes to the persisted Supernova document. Its migration must be pure and return a complete current value. A change that also needs the entries rewritten bumps the version without a `migrate` and rewrites the entries in a migration (`migrations/`): version 2 made each turn's user entry a `supernova.user` entry, which files from before stores take during the move below (`migrations/user-data/turn-entries.ts`).
- Refuse unsupported newer formats rather than guessing; downgrades are not supported.

### The move to stores

[`migrations/user-data/`](../../packages/agent-runtime/src/migrations/user-data) moves a data root from the layout before stores (`<root>/userdata/agent/`) at the server's first start, under the root lock and before any host. It follows p2's procedure (`.context/pi/apps/p2/scripts/migrate-*.ts`):

1. `settings.json` and `models.json` are copied to the root unchanged.
2. The catalog and `auth.json` are written into the server's store, one transaction each, then read back on a host of their own and compared. A table already holding rows is not written again.
3. `checkpoints/` and `npm/` (installed Pi packages, to `extensions/npm/`) are renamed, not copied, for their size: neither holds paths into the data folder.
4. Each session is built in `sessions/.<id>.migrating/` from a copy of its file (`session.sqlite`, or `session.pre-migration.sqlite` where a crash during main's turn-entries rewrite left only that): the turn-entries step first, which rewrites a version 1 file and leaves a version 2 one as it is, then Durable's records replayed into `StoreStorage` in seq order and every record read back through Durable's `Storage` from both and compared. Only then is it renamed into place.
5. Once nothing failed, `supernova.data.migrations` records `user-data` with when it finished, and later starts skip the scan.

The old folder is the backup: apart from those two renames, the migration only reads it. A part is skipped by what it wrote (a session's new folder, a table's rows), so a crash redoes only the part it was in. A session that fails is logged and retried at the next start; the others are unaffected. Worktrees stay in the old folder, since their paths are recorded in users' repositories and in checkpoints. A dry run (`migrateUserData({dryRun: true})`) builds and verifies everything in a temporary folder and changes nothing. The migration covers production roots only: a development root starts empty.

## Observation and publication

A browser tab holds three kinds of object:

- `SessionsService {clientId}`: the tab's sessions. Its `view` holds a window per sidebar project the tab shows, and the record of the session the tab has open (`open`), whether or not a window has it. Its methods are the operations on any session (create, fork, rename, pin, archive) and a one-shot, paged title search. The view re-reads its windows and its open record after each catalog write.
- `SessionStatusService {}`: what every live session is doing, and its notices. Session hosts report into it, as their worker principal: activity, notices, entry commits, and a generated title. The catalog records the latest reported entry commit or settlement, not streaming partials; a crash before the report lands can leave it behind. For sidebar windows only, a running chat sorts at its durable user entry's time. Merge running rows at that time with the indexed idle rows before limiting the window; search and visit markers use the catalog time directly. It is the one channel a session host tells the server about its session.
- `ChatService {sessionId}`, served by the session's own host: its conversation and commands.

A route change must never redirect an already-issued command to another session.

The catalog is the one source of a session's record: title, pin, project, worktree. The conversation document never copies it, and no session host keeps it: a rename or pin is a catalog write, which the tab's view follows. Operations on a record return the record (`fork`) or nothing (`rename`, `pin`); only `create` returns a conversation, the first message already in it.

Status must be available without following every full transcript. A subscription observes feature-owned state; releasing it does not stop work. A later hold begins from the current document. Follow [Agent runtime](agent-runtime.md#streams) for state ownership and [Contracts](contracts.md#errors) for wire failures.

Chord owns snapshot/delta synchronization. Reconnect from a new authoritative snapshot rather than maintaining hand-written replay counters. A slow client can be disconnected and resynchronize; do not retain unbounded output for it or assume clients saw every intermediate transition.

`ChatState` follows Durable instead of rebuilding on demand: one `self.follow` over the state document and the view of its current conversation, and a synchronous derive over it builds the document for each commit. Durable's view carries the entries, so the derive needs no read for them; the one routine reads the context usage. Context usage therefore settles a moment after the commit that changed it.

Publication must preserve coherence:

- Build from the current engine view, so delayed notifications cannot move state backwards.
- A turn is its user entry: a `supernova.user` entry holding what the user wrote and the turn's index, placed by the engine with the input, so no revision shows a message without what it needs. Pi's own user entries, such as an extension's continuation, belong to the turn before them.
- Make the accepted message visible before its optimistic placeholder disappears. A successful send response must not briefly erase the user's message.
- Never combine newer final transcript entries with older live partials. Partial tool arguments may be incomplete; do not present them as a finished invocation.

## History and presentation

The document combines the history before and after the undo point, the agent state, and live state. The current conversation ends at the undo point, so Durable's view carries its agent state; the undone turns are on `redoConversation`. Workspace checkpoint records stay server-side.

Keep the replicated history bounded around the undo point, preserving whole turns. Repeated undo/revert must not grow it without bound.

The server holds no copy of the conversation. The follow attaches Durable's view of the current conversation from the start of the turn before the newest page, which shows the page is complete, and never lets Durable trim it, so a commit of any size (a fork's seed) arrives whole. Each page of new turns, the follow attaches it again from the newest page, and keeps building frames from the old view until the new one is attached. The drawer's first page is read once from `redoConversation`, which cannot change while its turns are undone. Navigation and turn starts commit to the state document, so only the state observer checks whether the conversation needs observing again (`observationKey`); a stream's commits are emitted as they come. After a navigation, frames wait until the new conversation's view and the drawer page are in, so a navigation's reply can arrive before its document; the client keeps its optimistic view until the document's turns change. `remaining` comes from the turns' indexes, so nothing counts entries: before the page, its first turn's index; after it, the index of `redoConversation`'s last turn minus the page's last. Older pages are read from storage on request. Each client keeps the pages it has seen (`chat-history.ts`), and drops them for the oldest sessions past four that nothing uses. Additional pages must still belong to the requested side of the current conversation when they arrive; a stale page cannot merge into a different conversation after navigation. Retain previously loaded history only while it continues that conversation. A single turn larger than the transport frame limit remains a limitation.

Reuse append-only history instead of rereading and rebuilding it on every stream update. The live-turn boundary must identify the user entry being answered, not merely the latest entry or input submission id. The projection lives in [document.ts](../../packages/agent-runtime/src/features/chat/lib/transcript/document.ts) and the paging policy in [history-pages.ts](../../packages/agent-runtime/src/features/chat/lib/transcript/history-pages.ts).

Keep server truth separate from pending client intent; apply optimism in one shared client projection. See [Web](web.md#state-management) for stores and UI integration.

## Admission, settlement, and engine capabilities

Sending resolves when the engine has placed the input, not when the run finishes. Work and any later failures belong to the session after that point. Settlement must catch runs completed while nothing watched them, including missing after-turn checkpoints after a restart. Do not depend only on observing a running-to-idle transition.

Queueing and steering are not exposed merely because the engine supports them. First define admission, withdrawal, and checkpoint semantics: a queued turn's before-checkpoint must describe the workspace when the engine places it, not when the user submitted it.

Similarly, background compaction needs a timeline design before enabling it. Keep settings adaptation at the pi-durable boundary (`chat/lib/engine-settings.ts`) rather than distributing provider-specific policy through features. Workspace coverage and navigation ordering live in [Checkpoint system](checkpoint-system.md).

## Failure and recovery

- **Command rejection:** preparation or admission failure rejects the command; remove its pending client intent without pretending work was accepted.
- **Run failure:** preserve produced output and surface the failure in the turn or a session notice. A returned send response does not mean later work succeeded.
- **User abort:** end the run through its normal settlement path, retaining what was produced.
- **Browser disconnect:** release that connection's holds only. Reestablish subscriptions and refresh stale query data on reconnect.
- **Server shutdown or crash:** close storage without converting work into user cancellation. On reopening, let the engine resume from committed state and decide replay safety; non-replay-safe tools must not be blindly rerun.
- **Archival:** mark the catalog record archived before cleanup so new session hosts are refused, including automatic retries from existing references after host release. This is not equivalent to closing storage for shutdown.
- **Extension reload:** replace future behavior in place; running calls finish on the code they took.

Notices report problems that did not reject a command. Distinguish session work failures from extension compatibility warnings, and retain enough context to attribute them correctly. Starting another run must not erase a notice raised during startup; switching routes must not discard an unseen session failure. Client presentation belongs in the web guide, not in the engine lifecycle.
