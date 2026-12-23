import type {OperationDeps} from "@supernova/engine/features/catalog/operations/deps";

export async function releaseSession(sessionId: string, deps: OperationDeps): Promise<void> {
  await deps.hosts().release(sessionId, {abort: true});
  deps.status().forget(sessionId);
}
