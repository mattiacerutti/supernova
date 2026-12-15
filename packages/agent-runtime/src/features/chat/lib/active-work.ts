import type {Tx} from "@earendil-works/pi-durable";
import {LiveDoc} from "@earendil-works/pi-durable";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import type {SessionState} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";

export const TURN_TASK = "supernova.turn";
export const NAVIGATION_TASK = "supernova.navigate";

export class SessionBusy extends Error {
  public constructor() {
    super("Session already has active work.");
  }
}

export async function activeTask(tx: Tx, kind: typeof NAVIGATION_TASK | typeof TURN_TASK) {
  // Admission is exclusive across forks, so only the newest of each kind can still be live.
  const [last] = (await tx.scanTasks({kind, order: "descending"}, 1)).items;
  return last?.state.status === "terminal" ? undefined : last?.id;
}

/** Read on the same transaction that creates the work, before any command side effects. */
export async function idleSession(tx: Tx): Promise<SessionState> {
  const state = await sessionDraft(tx);
  if ((await activeTask(tx, TURN_TASK)) || (await activeTask(tx, NAVIGATION_TASK)) || sessionActivityOf(await tx.doc(LiveDoc, state.conversation), undefined) !== "idle") {
    throw new SessionBusy();
  }
  return state;
}
