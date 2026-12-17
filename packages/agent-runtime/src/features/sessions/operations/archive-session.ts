import type {ArchiveSessionPayload, ArchiveSessionResult} from "@supernova/contracts/services/sessions/procedures";
import {ArchiveSessionError} from "@supernova/contracts/services/sessions/procedures";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {releaseSession} from "@supernova/agent-runtime/features/sessions/operations/release-session";

export async function archiveSession(input: ArchiveSessionPayload, deps: OperationDeps, expectedUpdate?: string): Promise<ArchiveSessionResult> {
  const {sessionId} = input;
  const sessions = deps.sessions();
  if (sessions.isChanging(sessionId)) throw new ArchiveSessionError({message: "Session is already being updated."});
  return sessions.exclusive(sessionId, async () => {
    const record = sessions.find(sessionId);
    if (!record) throw new ArchiveSessionError({message: "Session not found."});
    if (record.archivedAt) throw new ArchiveSessionError({message: "Session is already archived."});
    if (deps.status().busy(sessionId)) throw new ArchiveSessionError({message: "Stop the running chat before archiving it."});
    const thaw = await deps.hosts().freeze(sessionId);
    try {
      const result = await sessions.archive({projectPath: record.projectPath, sessionId}, expectedUpdate);
      await releaseSession(sessionId, deps);
      return result;
    } finally {
      thaw();
    }
  });
}
