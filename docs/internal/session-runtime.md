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

Start with [Chat](../../packages/agent-runtime/src/features/chat/natives/chat.ts) for product coordination and [SessionFile](../../packages/agent-runtime/src/features/chat/natives/session-file.ts) for the engine boundary: it installs the turn and navigation tasks and owns writes to the harness. Its [Transcript](../../packages/agent-runtime/src/features/chat/natives/transcript.ts) reads what the timeline shows. [SessionHosts](../../packages/agent-runtime/src/hosts/session.ts) opens `sessions/<id>/store.sqlite` before the session host starts and closes it after the host stops. `ChatState` opens `Chat` over that store. The host gets its catalog record once, at startup. [Sessions](../../packages/agent-runtime/src/features/sessions/natives/sessions.ts) holds the catalog and the session folders, nothing open.

| State                                 | Owner                                | Lifetime       |
| ------------------------------------- | ------------------------------------ | -------------- |
| Transcript, runs, tasks               | Durable, in the session's store      | Durable        |
| Turn checkpoints and navigation       | Supernova document beside it         | Durable        |
| Project/session metadata              | Catalog table, in the server's store | Durable        |
| Published document, activity, notices | Server runtime                       | Server process |
| Loaded history and optimistic intent  | Client `ChatHistory`, optimism       | Client process |

Each session has its own store. This isolates storage failures and commit contention and allows idle sessions to close. One host writes a store; a reader outside it (a test's check of what was committed) opens a second, read-only connection. The catalog is a separate table because Durable cannot list sessions by project: lookup, listings and search must not open every session.

Each catalog write is one transaction that re-runs a live query over every row, so the sidebar's view is current before the write resolves, and lookups, project windows, and search run in memory. The cost and its revisit point are noted on `CATALOG_WINDOW` in [catalog.ts](../../packages/agent-runtime/src/features/sessions/lib/catalog.ts).

### Persistence changes

These stores are user data across releases. Migrate in place; never require deletion of session data to upgrade.

- Change a table with `evolveTable`, never by editing an applied definition. Owner names (`supernova.data.*`) are fixed once written.
- Version changes to the persisted Supernova document. Its migration must be pure and return a complete current value. A change that also needs the entries rewritten bumps the version without a `migrate` and rewrites the entries in a migration (`migrations/`): version 2 made each turn's user entry a `supernova.user` entry, which files from before stores take during the move below (`migrations/user-data/turn-entries.ts`).
- Refuse unsupported newer formats rather than guessing; downgrades are not supported.

### The move to stores

[`migrations/user-data/`](../../packages/agent-runtime/src/migrations/user-data) moves a root from the layout before stores (`<root>/userdata/agent/`) at first start, under the root lock and before any host, following p2's procedure (`.context/pi/apps/p2/scripts/migrate-*.ts`). Its guarantees:

- **The old folder is the backup.** The migration only reads it, except for renaming `checkpoints/` and `npm/`, which are too large to copy and hold no paths into the data folder. Worktrees stay where they are, since their paths are recorded in users' repositories and checkpoints.
- **Everything written is verified before it counts.** Tables are read back on a separate host and compared; each session is built in `sessions/.<id>.migrating/`, every Durable record read back and compared, and only then renamed into place.
- **A crash redoes only the part it was in.** Each part is skipped by what it wrote. A session that fails is logged and retried at the next start; the others are unaffected. Completion is recorded in `supernova.data.migrations`, and later starts skip the scan.
- A dry run builds and verifies everything in a temporary folder and changes nothing. Only production roots are migrated; a development root starts empty.
- **No library opens an old session file.** The conversion reads it with SQL alone (`old-session.ts`), so the file stays in the schema its release wrote, and a pi-durable upgrade cannot change what the conversion reads. A version 1 session's turns are rewritten while its records go into the new store (`turn-entries.ts`); a later one is replayed record for record (`durable.ts`). Stores written before a pi-durable upgrade are migrated in place by pi-durable and Chord at their first open, in a transaction.

## Observation and publication

A browser tab holds three kinds of object:

- `SessionsService {clientId}`: the tab's sessions. Its `view` holds a window per sidebar project the tab shows, and the record of the session the tab has open (`open`), whether or not a window has it. Its methods are the operations on any session (create, fork, rename, pin, archive) and a one-shot, paged title search. The view re-reads its windows and its open record after each catalog write.
- `SessionStatusService {}`: what every live session is doing, and its notices. Session hosts report into it, as their worker principal: activity, notices, entry commits, and a generated title. The catalog records the latest reported entry commit or settlement, not streaming partials; a crash before the report lands can leave it behind. For sidebar windows only, a running chat sorts at its durable user entry's time. Merge running rows at that time with the indexed idle rows before limiting the window; search and visit markers use the catalog time directly. It is the one channel a session host tells the server about its session.
- `ChatService {sessionId}`, served by the session's own host: its conversation and commands.

A route change must never redirect an already-issued command to another session.

The catalog is the one source of a session's record: title, pin, project, worktree. A rename or pin is a catalog write, which the tab's view follows. `create` waits for placement of the first message, if given. Read the conversation from `ChatService`, not the reply.

Status must be available without following every full transcript. A subscription observes feature-owned state; releasing it does not stop work. A later hold begins from the current document. Follow [Agent runtime](agent-runtime.md#state-clients-follow) for state ownership and [Contracts](contracts.md#errors) for wire failures.

Chord owns snapshot/delta synchronization. Reconnect from a new authoritative snapshot rather than maintaining hand-written replay counters. A slow client can be disconnected and resynchronize; do not retain unbounded output for it or assume clients saw every intermediate transition.

`ChatState` follows Durable instead of rebuilding on demand: one `self.follow` over the state document, the live task graph and the view of the current conversation, and a synchronous derive over it builds the document for each commit. Durable's view carries the entries, so the derive needs no read for them; the one routine reads the context usage. Context usage therefore settles a moment after the commit that changed it.

Publication must preserve coherence:

- Build from the current engine view, so delayed notifications cannot move state backwards.
- A turn is its user entry: a `supernova.user` entry holding what the user wrote and the turn's index, placed by the engine with the input, so no revision shows a message without what it needs. Pi's own user entries, such as an extension's continuation, belong to the turn before them.
- Make the accepted message visible before its optimistic placeholder disappears. A successful send response must not briefly erase the user's message.
- Never combine newer final transcript entries with older live partials. Partial tool arguments may be incomplete; do not present them as a finished invocation.

## History and presentation

The document combines the history before and after the undo point, the agent state, and live state. The current conversation ends at the undo point, so Durable's view carries its agent state; the undone turns are on `redoConversation`. Workspace checkpoint records stay server-side.

Keep the replicated history bounded around the undo point, preserving whole turns. Repeated undo/revert must not grow it without bound.

The server holds no copy of the conversation: it follows Durable's view of the current conversation from the newest page, never letting Durable trim it, so a commit of any size (a fork's seed) arrives whole. Older pages are read from storage on request. A navigation's reply can arrive before its document, so the client keeps its optimistic view until the document's turns change. Rules a change here must keep:

- Count nothing: page positions come from turn indexes.
- A page that arrives after a navigation must still belong to the requested side of the current conversation; a stale page never merges into a different conversation. Keep loaded history only while it continues that conversation.
- A single turn larger than the transport frame limit is a known limitation.

Reuse append-only history instead of rereading and rebuilding it on every stream update. The live-turn boundary must identify the user entry being answered, not merely the latest entry or input submission id. The projection lives in [document.ts](../../packages/agent-runtime/src/features/chat/lib/transcript/document.ts) and the paging policy in [history-pages.ts](../../packages/agent-runtime/src/features/chat/lib/transcript/history-pages.ts).

Keep server truth separate from pending client intent; apply optimism in one shared client projection. See [Web](web.md#state) for stores and UI integration.

## Admission, settlement, and engine capabilities

Turns, navigation and manual compaction exclude one another across forks. [Check for active work](../../packages/agent-runtime/src/features/chat/lib/active-work.ts) in the transaction that creates the task, before changing the model or dropping redo. Observed activity is not an admission check.

[Prepare the message](../../packages/agent-runtime/src/features/chat/lib/user-message/prepare.ts) outside Durable. Block competing commands during preparation and check again before creating the turn task. Stop cancels preparation; disconnect does not. Persist only the prepared input so recovery never rereads skills or resizes images. Sending resolves at placement, not when the task is created or the turn completes.

Install the [turn task](../../packages/agent-runtime/src/features/chat/lib/turns/task.ts) and [navigation task](../../packages/agent-runtime/src/features/chat/lib/navigation/task.ts) before resuming the harness. The turn sleeps on its submission's settlement, including unanswered outcomes. Settlement can precede `afterRun` work. Generation is a sibling and can hand off to a new task, so join the current generation until the run ends. Never wait for conversation idle from inside the turn: it would wait for itself.

Derive busy state from the live task graph and `pi.live`, not a persisted flag. No run does not mean idle: the turn can still be capturing either checkpoint, which `ChatDocument.capturing` names. Activity observers report progress only; the task completes even when nobody watches.

[Manual compaction](../../packages/agent-runtime/src/features/chat/lib/compaction/admission.ts) must place its summary before the next turn so undoing that turn keeps the summary. Wait for the write submission as well as the task.

Queueing and steering are not exposed merely because the engine supports them. First define admission, withdrawal, and checkpoint semantics: a queued turn's before-checkpoint must describe the workspace when the engine places it, not when the user submitted it.

Similarly, background compaction needs a timeline design before enabling it. Keep settings adaptation at the pi-durable boundary (`chat/lib/engine-settings.ts`) rather than distributing provider-specific policy through features. Workspace coverage and navigation ordering live in [Checkpoint system](checkpoint-system.md).

## Failure and recovery

- **Command rejection:** return an unplaced message to the composer ahead of later edits. Report the failure in a toast, not the transcript. A deliberate Stop before placement restores the draft silently.
- **Run failure:** preserve produced output and surface the failure in the turn or a session notice. A returned send response does not mean later work succeeded.
- **User abort:** before placement, cancel without changing history or redo. After placement, drain generation and tools and checkpoint partial work. Hide Stop during the after checkpoint; a late abort must still finish it.
- **Browser disconnect:** release that connection's holds only. Reestablish subscriptions and refresh stale query data on reconnect.
- **Server shutdown or crash:** close storage without converting work into user cancellation. On reopening, let the engine resume from committed state and decide replay safety; non-replay-safe tools must not be blindly rerun.
- **Archival:** mark the catalog record archived before cleanup so new session hosts are refused, including automatic retries from existing references after host release. This is not equivalent to closing storage for shutdown.
- **Extension reload:** replace future behavior in place; running calls finish on the code they took.

Notices report problems that did not reject a command. Distinguish session work failures from extension compatibility warnings, and retain enough context to attribute them correctly. Starting another run must not erase a notice raised during startup; switching routes must not discard an unseen session failure. Client presentation belongs in the web guide, not in the engine lifecycle.
