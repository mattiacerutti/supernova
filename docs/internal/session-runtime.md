# Session runtime

A successful send means the message was placed. The run can still fail. Published output from Pi Durable is already committed, including the active run. Reopening must recover from that state even if the browser missed every intermediate update.

## Ownership and storage

| State                                         | Authority                            | Lifetime       |
| --------------------------------------------- | ------------------------------------ | -------------- |
| Transcript, runs, tasks                       | Pi Durable in the session store      | Persisted      |
| Main conversation and redo history            | Supernova document alongside Durable | Persisted      |
| Project, title, pin, worktree, archive status | Catalog in the server store          | Persisted      |
| Main conversation ID for discovery            | Catalog projection of session state  | Persisted      |
| Published views, activity and notices         | Server runtime                       | Process        |
| Loaded pages and pending client intent        | Client                               | Client process |

Each session has an in-process host, a store, and a single writer. Different sessions can run concurrently without sharing a commit sequence or storage failure. Idle sessions stay open. Releasing the last browser reference cannot cancel work. A test inspecting what was committed uses a separate read-only connection.

Use the catalog for lookup, project listings, and search. Opening session stores to answer those queries would make sidebar cost depend on conversation history. A session host gets its record at startup. The saved session state, not the catalog, decides which conversation is main. Report changes to the catalog and repair a missed report on reopen. The catalog upgrade backfills this field from each session's saved document without starting its harness.

The catalog's live query refreshes before a write resolves. It includes archived rows, so measure write cost as the catalog grows. Keep listing and search independent of the number of open transcripts.

## Admission and settlement

A session can be busy before Durable has a run and after the answer looks finished. Navigation and manual compaction require an idle conversation. Reject a competing send.

- **Preparation.** Prepare the message outside Durable. The process must guard this interval because Durable has no input yet. Otherwise Redo could change the conversation while a send is resolving a skill.
- **Commit.** Check active work in the transaction that admits a message, starts manual compaction, or switches conversations. Recheck the target after any work outside the transaction. Apply model changes and discard redo only as part of successful placement. A rejected send must preserve both.
- **Settlement.** An answer can be visible while Pi is finishing `afterRun` tasks. Use harness activity to decide whether another command can proceed. Begin observing settlement before resuming the harness so failures in recovered work reach the user without a waiting caller.

Accepted creation, forks, and archives belong to the server. They survive the initiating browser's cancellation. Creation with a first message waits for placement. Open the main conversation named by the catalog. Bind issued commands to their original session and conversation even if the user changes routes or another client navigates.

Hold preparation and post-run work open separately when testing exclusion. A test that waits for the model to start misses the first window. A test that waits for the whole run to settle misses the second.

Before exposing busy-session inputs such as queueing or steering, define admission, withdrawal, and turn boundaries. Background compaction also needs a timeline design. Translate Supernova settings when configuring the Durable harness.

## Failure and recovery

### Where Stop takes effect

| When Stop arrives                                              | Required outcome                                                                                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The client is waiting for a live chat for a send or compaction | Cancel only that local wait. Prevent the command from being dispatched later.                                                                                          |
| A command was dispatched                                       | Keep its reply. Ask the server to stop so the client can distinguish rejection from accepted work.                                                                     |
| The server is creating a session with its first message        | Cancel setup and roll back what was acquired. Let an in-flight worktree creation finish so its result can be removed. Hand Stop to the chat at dispatch without a gap. |
| The message was placed                                         | Abort through normal settlement and retain produced output.                                                                                                            |
| The session host has already closed                            | Never open a host to deliver a late Stop.                                                                                                                              |

A deliberate Stop before placement restores the draft silently. For any rejected send, return unplaced content ahead of edits made since submission. Show other command failures in a toast and keep them out of the transcript.

### Other interruptions

- **Run failure.** Preserve produced output and surface the error in the turn or a session notice. Keep startup failures across a new run and unseen notices across route changes. Distinguish session failures from extension compatibility warnings.
- **Browser disconnect.** Release only that connection's holds. Reconnect from a fresh snapshot and refresh stale requests. Clients may miss transitions. A slow client can resynchronize without the server retaining unbounded output.
- **Server shutdown or crash.** Never translate shutdown into user cancellation. Close storage in order on shutdown. On reopening, let Durable resume committed state and decide replay safety. Never blindly replay tools with side effects.
- **Archive.** Mark the catalog record archived before cleanup. Refuse new hosts, including retries from existing references after release. Close shells before removing a worktree they use. Keep the archived record and history.
- **Extension reload.** Replace future behavior in place. In-flight calls finish on the code they started with.

## Observation and publication

A tab needs three views with different costs. The catalog exposes listings and statuses together so a tab can follow either without holding every conversation. Keep the worker's authority to report status separate from the browser's ability to read it.

- **Catalog.** Each tab follows a window for each visible project and the record of its open session, even outside those windows. Keep tabs independent. Refresh windows and the open record after catalog writes.
- **Status.** Session hosts report activity, notices, entry commits, and generated titles to the server. Verify both session identity and start generation. A late report from an old host must never update its replacement.
- **Conversation.** A chat reference always addresses one conversation. Share its Durable observation across readers and release it with the last one. Session activity and recovery continue without any readers. Build from the current Durable view on commit. Reuse append-only history across updates. Context usage can settle after the commit. A delayed notification must never move conversation state backwards.

Catalog time follows the latest reported entry commit or settlement. Streaming partials do not change it. A crash before a report arrives can leave the catalog behind. For sidebar windows, merge running rows at their durable user entry time with indexed idle rows **before** limiting results. Search and visit markers use catalog time directly.

Use [Chord replication](engine.md#state-clients-follow) and the [shared client projection](web.md#state). Keep the optimistic message visible until its accepted replacement appears. Never pair newer final entries with older live partials or display incomplete tool arguments as a finished invocation.

## History and presentation

A turn starts with the user's `supernova.user` entry. Commit its content and turn index together with the input. Pi-generated user entries, including extension continuations, and compactions belong to the preceding turn. Identify the live turn by the user entry being answered. The latest entry or a submission ID can describe something else.

Undo, redo, and revert change the main conversation, not the workspace. The browser follows the new address without remounting the timeline or composer. Existing references stay on their original conversation. Reject stale sends, compactions, and navigation in the write transaction. The current conversation ends at the undo point and supplies the agent state for the visible turns. Preserve the undone side separately. Copied turns follow the same boundaries.

Commit a navigation fork and the change of main conversation together. If history was read outside the transaction, verify both branches and their endpoints before applying the move. A previously visited fork may have grown since the last visit. Keep the client's optimistic position until the new chat arrives, even if the reply arrives first.

### Subagents

A code-mode `agent` call owns one foreground conversation. On replay, look up the child by task before resolving current defaults and reuse a request ID per attempt. Only the main conversation accepts user messages and navigation. Viewing or closing a child tab never owns its execution. Stopping a child rejects its call; stopping the parent also aborts its outstanding children.

A subagent link names its session and conversation, never a label. A fork copies the containing script but has no right to open the original child. Durable 1.12 clears nested details on settlement; the [code-mode workaround](../../packages/engine/src/features/chat/tools/subagents/links.ts) publishes completed targets while the script runs and recovers interrupted calls before task documents retire. If a call ends before publishing its target, the UI leaves it unlinked.

### Paging

- Bound replicated history around the undo point through repeated navigation. Keep whole turns on each side. The nearest page contains the newest visible turns or the earliest undone turns. Derive positions from turn indexes.
- Observe each commit in full, even a large fork, before projecting pages. Fetch older history from storage on demand. A single turn larger than the transport frame limit remains a known limitation.
- Keep loaded history only while it continues the current conversation. Merge a late page only if it still belongs to the requested side after navigation.

## Persistence changes

Upgrade in place. Never require deletion of session data. Refuse unsupported newer formats. Downgrades are unsupported.

- Names of persisted owners, tables, and documents are part of the disk format. A rename needs a migration. The persisted names test includes `supernova.data.conversations`, the owner of Durable records even though no object serves it.
- Evolve tables with `evolveTable`. Leave applied definitions intact. Version persisted Supernova documents and use pure migrations returning complete current values. When entries also need rewriting, bump the version without a document `migrate` and rewrite the entries in a dedicated migration.
- [The startup runner](../../packages/engine/src/migrations/run.ts) runs pending migrations in order under the [data root lock](architecture.md#data-root), before starting hosts. It reads completion markers once and records each successful migration separately. Keep cleanup of retired data separate from layout changes.

### The move to stores

Startup checks the selected root for `userdata/agent/`. Use an isolated root for development and temporary old-format fixtures for tests. A dry run builds and verifies the conversion in temporary storage without changing the source.

- **Keep the backup.** Leave original sessions in place. Read copies with SQL alone so current libraries cannot upgrade the originals. Preserve configuration edited since an interrupted migration. Move the installed `npm/` packages. Leave worktrees in place because Git records their paths. Independent cleanup removes retired workspace snapshots from both layouts.
- **Verify before publishing.** Read migrated tables back on a separate host. Build each session in `sessions/.<id>.migrating/`, verify the converted Durable records, then rename it into place. Rewrite version 1 turns into `supernova.user` entries during conversion. Replay later records unchanged. Chord and Durable migrate existing stores transactionally on first open.
- **Resume safely.** Skip completed parts on retry. Log individual failures and retry them on the next start without blocking other sessions. Record completion in `supernova.data.migrations` only after all sessions succeed, then skip the scan on later starts.
