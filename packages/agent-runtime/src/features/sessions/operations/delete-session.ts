import type {DeleteSessionPayload, DeleteSessionResult} from "@supernova/contracts/services/sessions/procedures";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {releaseSession} from "@supernova/agent-runtime/features/sessions/operations/release-session";
import {discardWorktree} from "@supernova/agent-runtime/features/sessions/lib/worktrees";

export async function deleteSession(input: DeleteSessionPayload, deps: OperationDeps, expectedUpdate?: string): Promise<DeleteSessionResult> {
  const {sessionId, archived, removeWorktree} = input;
  const sessions = deps.sessions();
  return sessions.exclusive(sessionId, async () => {
    const record = sessions.find(sessionId);
    if (!record || !!record.archivedAt !== archived || (archived && !record.disposition)) throw new Error("Chat not found or moved.");
    if (deps.status().busy(sessionId)) throw new Error("Stop the running chat before deleting it.");
    const thaw = archived ? undefined : await deps.hosts().freeze(sessionId);
    try {
      // A restart retries session data only, never a destructive Git operation on a possibly reused checkout.
      if (record.disposition !== "deleting") await sessions.markDeleting(sessionId, expectedUpdate);
      await releaseSession(sessionId, deps);
      const {worktree, projectPath} = record;
      await deps.checkpoints().deleteSession({projectRoot: worktree?.path ?? projectPath, sessionId});
      let warning: string | undefined;
      if (worktree && removeWorktree && record.disposition !== "deleting") {
        warning = sessions.sharedWorktree(record)
          ? "Worktree kept because another chat uses it."
          : await discardWorktree(projectPath, worktree, record.worktreeIdentity, deps.worktreesRoot());
      }
      await sessions.delete({sessionId});
      return warning ? {warning} : {};
    } finally {
      thaw?.();
    }
  });
}
