# Chat lifecycle and automatic cleanup

## Context

Supernova calls a chat a session internally. The server owns the session catalog, conversation stores, checkpoints, terminals and Git worktrees. Browser and desktop clients share that server. A session can use the original project or a Supernova-created worktree. Forks can share the same worktree.

## Problem

Archive is currently the only way to remove a chat from the sidebar. It sets `archivedAt` and keeps the conversation, but also stops execution, closes terminals, deletes checkpoints and can force-remove the worktree and branch. Users cannot browse or restore archived chats, permanently delete a chat, or set a retention policy. Removing a shared worktree can also break another chat.

## Solution

Separate hiding a chat from permanently deleting it. Offer **Archive** and **Delete** in the chat menu. Disable both while the agent is running, enforce that on the server, and skip running chats during automatic cleanup. Both operations stop all associated terminals. Terminal activity neither resets inactivity nor blocks cleanup.

### Legacy archives

Treat chats archived before the upgrade as deleted, not as restorable archives. The proposed one-time migration removes their catalog entries, session stores and session-owned checkpoints. Never remove worktrees, Git branches or the original migration backup. Confirm the exception to the [upgrade guarantee](../docs/internal/session-runtime.md#persistence-changes) before enabling automatic deletion on upgrade.

Record the exact legacy set before the new archive flow is available. Retries must neither import deleted sessions from the old layout nor delete chats archived after the upgrade. Test interrupted migrations, an entirely archived catalog, and a second startup with newly archived chats.

### Manual actions

- **Archive:** Set `archivedAt` and hide the chat from the sidebar and regular search. Preserve the conversation, checkpoints, pin state, worktree and branch. Offer Undo. If terminals are open, warn before stopping them. Undo cannot restart them.
- **Browse:** Add **Settings → Chats** with a paginated archive across all projects, newest archived first. Support title search, project filtering, read-only viewing, Restore and Delete.
- **Restore:** Clear `archivedAt`, refresh `updatedAt` and return the chat to its original project with its pin state intact. Do not change workspace files.
- **Delete:** Confirm permanent removal of the conversation, session files, checkpoints and catalog entry. Clear stale client state. Never delete the original project or another session's data.

### Worktrees

Offer one checkbox, **Also delete worktree**. It removes both the worktree and its local branch, even with uncommitted changes, untracked or ignored files, or unpushed commits. State that risk beside the option. Apply the same rule to automatic deletion when explicitly enabled.

Verify ownership and repository identity before removal. Never remove the main checkout or a worktree another session still references, including archived chats. If removal is unsafe or fails, still delete the chat and report what was retained. Distinguish partial failures, such as a removed worktree but a retained branch.

### Settings and automatic cleanup

Expose these settings in **Settings → Chats**. Persist the four cleanup settings together in the server's Chord store, shared by every client. Neither global nor project `settings.json` can enable cleanup. All automation is off by default. `null` means Never. The client preference stays local and only preselects the manual checkbox; users can override it per deletion.

| Owner  | Setting                   | Default      | Meaning                                                                                                          |
| ------ | ------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| Server | `autoArchiveAfterDays`    | `null`       | Archive unpinned, unarchived chats after N days since `updatedAt`.                                               |
| Server | `autoDeleteAfterDays`     | `null`       | Permanently delete eligible chats after N days.                                                                  |
| Server | `autoDeleteFrom`          | `"archived"` | `"archived"` uses `archivedAt` regardless of pinning. `"unarchived"` uses `updatedAt` and excludes pinned chats. |
| Server | `autoDeleteWorktrees`     | `false`      | Also remove eligible worktrees and branches during automatic deletion.                                           |
| Client | `deleteWorktreeByDefault` | `false`      | Preselect worktree removal for manual deletion.                                                                  |

Archival and deletion are independent. For example, archiving after 30 inactive days and deleting after 90 archived days gives a chat 120 days in total. Direct deletion requires no archival.

### Settings UI

Reuse `SettingsGroup`, `SettingsRow`, `Switch`, `Dialog` and `SearchField`. Follow the font size picker's `Button`, `Menu` and `MenuItem` pattern for dropdowns, with a checkmark beside the current choice.

Use the same presets for **Archive inactive chats** and **Delete chats automatically**: Never (default), 1 day, 3 days, 7 days, 14 days, 30 days, 60 days, 90 days, 180 days and 1 year (365 days). No custom input. Show **Delete from** and **Delete associated worktrees** only when automatic deletion is enabled.

Each selection or toggle takes effect on its own. There is no **Apply changes** button. Disabling a policy takes effect immediately. Enabling or changing a policy opens the impact preview directly from the control. For automatic deletion, require a second explicit confirmation of permanent loss. Canceling either dialog leaves the saved policy unchanged and restores the control's previous value.

Save and run the confirmed policy immediately, then periodically on the server without an open client. Keep copy short: show relevant counts, explain which clock applies, and call out terminal shutdown and worktree loss only when applicable.

### Implementation phases

1. **Archive and restore.** Separate runtime release from checkpoint deletion in `packages/agent-runtime/src/features/sessions/operations/release-session.ts`. Extend the session contracts and catalog queries. Build the archive browser, read-only history and restore flow without starting execution when viewing an archive.
2. **Manual deletion.** Add permanent deletion from the sidebar and archive, including the local checkbox preference and worktree safeguards. Prevent races with new work and make interrupted deletion retryable.
3. **Server-owned cleanup policy.** Give clients typed, owner-only access to the persisted policy. Validate the policy on the server and reject stale edits. Tie confirmation to the policy previewed, so a concurrent change cannot cause a different policy to be applied. Keep `settings.json` read-only from the app.
4. **Automatic cleanup.** Use the same eligibility rules for preview and execution. Wire the settings UI and confirmations to the server. Reuse the manual operations, recheck eligibility before acting, process bounded batches and report failures.

Test each phase as it lands. Cover user flows in web E2E tests and verify data preservation, concurrent activity, partial failures and restart recovery through the real server host.
