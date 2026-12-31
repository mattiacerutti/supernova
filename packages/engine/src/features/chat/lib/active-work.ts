import type {ConversationId, Tx} from "@earendil-works/pi-durable";
import {LiveDoc} from "@earendil-works/pi-durable";
import {sessionActivityOf} from "@supernova/contracts/services/catalog/procedures";
import {type SessionState, SessionStateDoc} from "@supernova/engine/features/chat/persistence/state";

export class StaleConversation extends Error {
  public constructor() {
    super("This conversation is no longer main.");
  }
}

export class SessionBusy extends Error {
  public constructor() {
    super("Session already has active work.");
  }
}

/** Check the same transaction that changes the conversation, before any command side effects. */
export async function getValidatedSession(tx: Tx, target: ConversationId): Promise<SessionState> {
  const state = (await tx.doc(SessionStateDoc)) as unknown as SessionState;
  if (state.conversation !== target) throw new StaleConversation();
  if (sessionActivityOf(await tx.doc(LiveDoc, state.conversation)) !== "idle") throw new SessionBusy();
  return state;
}
