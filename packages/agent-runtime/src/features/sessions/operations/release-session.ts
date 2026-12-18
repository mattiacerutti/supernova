import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";

export async function releaseSession(sessionId: string, deps: OperationDeps): Promise<void> {
  await deps.hosts().release(sessionId, {abort: true});
  deps.status().forget(sessionId);
}
