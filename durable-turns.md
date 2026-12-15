# Durable turns and workspace checkpoints

**Branch handoff — exclude this file from `main`.** Phase 1: `070a4e288`. Phase 2: `eff1e023`. The [session runtime](docs/internal/session-runtime.md) and [checkpoint system](docs/internal/checkpoint-system.md) guides own the current guarantees.

## Phase 1 — One foreground task per user turn (complete)

[SessionFile](packages/agent-runtime/src/features/chat/natives/session-file.ts) installs `supernova.turn` before resuming the harness. The [turn task](packages/agent-runtime/src/features/chat/lib/turns/task.ts) owns both workspace checkpoints. Pi still owns generation and tools. Idle is now a result of finishing the turn, never a trigger for capture.

```text
supernova.turn   capture before → admit and sleep ──────────────→ finalize → capture after → end
pi.generation                         └─ model → tools → model → settle
```

### What Phase 2 inherited from Phase 1

- **Preparation stays outside Durable.** No raw pending-message document, preparation phase or server-side replay of unprepared messages.
- **Reservation is not placement.** [Admission](packages/agent-runtime/src/features/chat/lib/turns/admission.ts) checks for active work and creates the task in one transaction. Busy sends are rejected. The version 1 task input holds the prepared message. Send acknowledges placement, not reservation or completion.
- **Placement is atomic.** After Git capture, `conversation.admit`, the before-checkpoint association, [redo invalidation](packages/agent-runtime/src/features/chat/lib/storage/writes.ts), clearing the old workspace baseline and sleeping on `SubmissionSettled` commit together. Stop before placement preserves redo.
- **Settlement is not completion.** Generation and the turn are conversation-owned siblings. Settlement can precede `afterRun`, and Stop can mark both tasks before the signal arrives. The turn joins the current generation until the run ends, including on abort, then checkpoints partial work. Waiting for conversation idle here would deadlock. The task reads its own settlement to report unexpected failures.
- **Capture can replay; restore cannot.** Git runs outside the transaction. Stable checkpoint IDs let retries verify and reuse published snapshots. The after-checkpoint, workspace baseline and task completion commit together. Missing coverage stays uncovered; reopening never backfills old turns from today's files.
- **Busy and cancellable differ.** [Transcript](packages/agent-runtime/src/features/chat/natives/transcript.ts) combines the task graph and `pi.live` without a persisted busy flag. Chord batches publication. The UI keeps Stop available through before-capture and generation, then hides it while `finalizing`. Navigation waits for idle.

Keep both snapshots: if the agent writes `2` and the user edits it to `3` before the next turn, redo must restore `2` and undoing the next turn must restore `3`.

**Verified:** [server integration tests](packages/agent-runtime/tests/integration/features/chat/natives/chat/turns.test.ts) cover cancellation, failures, delayed `afterRun` and restart between Git publication and the database commit. Check phase ordering at the [Chord client](packages/agent-runtime/tests/integration/features/chat/natives/chat/send-message.test.ts), not in raw observer callbacks. [Browser tests](packages/web/tests/e2e/specs/checkpoints.spec.ts) cover Stop, undo, redo, revert and reload.

## Phase 2 — Replace `Chat.commandRunning` with transactional admission

Turns, navigation and manual compaction are mutually exclusive per session. Each command [checks for conflicting work](packages/agent-runtime/src/features/chat/lib/commands/admission.ts) and creates its task in **one Durable commit**. A busy command is rejected before changing the model, dropping redo or touching files. No persisted lock or second scheduler.

### Manual compaction — admit Pi's task directly

Keep `/compact` foreground and cancellable. If requested after turn A, its summary must land before turn B starts, so undoing B keeps the summary. Compaction never creates a navigation boundary.

`conversation.compact()` opens its own transaction. Until Pi exposes transactional admission, isolate the manual path from [pi-durable 1.9.1's `createCompaction`](https://github.com/earendil-works/pi/blob/85d8aa1104042064da11f68c1f77cbd931dbb769/packages/durable/src/harness/compaction.ts#L257-L270) in one function using public exports. In the admission commit, configure the selected model, invalidate redo, create the conversation-owned `CompactionTask` with reason `manual`, and register its status in `LiveDoc.compactions` (`taskId`, `trigger: "manual"`, `blocking: false`, `attempt: 1`). Pi's `blocking` means a generation owns and waits for the task. Supernova enforces exclusivity separately.

Leave summarization, retries, cancellation and placement to Pi. Wait for the task and any resulting write submission. Verify that successful manual summaries land before admission reopens, including after restart. A completed task alone does not prove placement. On Pi upgrades, check [pi#13169](https://github.com/earendil-works/pi/pull/13169/changes). Once `conversation.admitCompaction(tx)` is available, use it instead of the compatibility function.

### Navigation — never replay a restore

[The `supernova.navigate` task](packages/agent-runtime/src/features/chat/lib/checkpoints/navigation.ts) handles undo, redo and revert. `background: true` protects it from ordinary Stop, so explicitly count it in admission and drain it before archive cleanup. `abandonOnRestart: true` prevents a previous process's restore from running again. Neither makes Git transactional. On uncertain interruption, leave the conversation position unchanged, invalidate the uncertain workspace baseline and report the interruption. Never reuse old force consent. Preserve typed restore refusals and commit the conversation switch only after verification.

### Phase 2 handoff

- `withCancel()` covers preparation and the handoff. Stop before placement restores the draft silently. A rejected send restores it with a toast, preserving later edits. Session creation can be cancelled even before the chat host exists.
- Automatic retries after a disconnect are separate future work. Phase 2 doesn't change the catalog or replay client commands. Durable still resumes reserved turns.
- [Command integration tests](packages/agent-runtime/tests/integration/features/chat/natives/chat/commands.test.ts) exercise competing admissions, interruption after Git, archive and compaction recovery. [Compaction browser tests](packages/web/tests/e2e/specs/compaction.spec.ts) cover placement, cancellation and failure.

**Automatic background compaction is separate future work.** It may overlap generation. Show the marker where the summary lands, not where summarization started. Keep navigation turn-based.

**Queued messages are separate future work.** Queue whole Supernova turns, not raw Pi follow-ups. The next before-capture must wait for the previous after-checkpoint. Phase 1 must work without a queue.
