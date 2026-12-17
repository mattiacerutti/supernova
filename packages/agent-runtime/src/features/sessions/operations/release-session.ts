import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";

export async function releaseSession(sessionId: string, deps: OperationDeps, abort = false): Promise<void> {
  try {
    await deps.terminals().closeSession(sessionId);
  } finally {
    await deps.hosts().release(sessionId, {abort});
    deps.status().forget(sessionId);
  }
}

/** A failed creation has no history to recover and may have started work. */
export async function discardSession(input: {readonly sessionId: string; readonly projectRoot: string}, deps: OperationDeps): Promise<void> {
  await releaseSession(input.sessionId, deps, true);
  await deps.checkpoints().deleteSession(input);
}
