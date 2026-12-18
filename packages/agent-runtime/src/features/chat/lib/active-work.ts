import type {Tx} from "@earendil-works/pi-durable";
import {LiveDoc} from "@earendil-works/pi-durable";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import {type SessionState, SessionStateDoc} from "@supernova/agent-runtime/features/chat/lib/storage/state";

export class SessionBusy extends Error {
  public constructor() {
    super("Session already has active work.");
  }
}

/** Check the same transaction that changes the conversation, before any command side effects. */
export async function idleSession(tx: Tx): Promise<SessionState> {
  const state = (await tx.doc(SessionStateDoc)) as unknown as SessionState;
  if (sessionActivityOf(await tx.doc(LiveDoc, state.conversation)) !== "idle") throw new SessionBusy();
  return state;
}
