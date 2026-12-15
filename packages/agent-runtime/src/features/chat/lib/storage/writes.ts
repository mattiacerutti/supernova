import type {Tx} from "@earendil-works/pi-durable";
import {type SessionState, SessionStateDoc} from "@supernova/agent-runtime/features/chat/lib/storage/state";

export async function sessionDraft(tx: Tx): Promise<SessionState> {
  return (await tx.doc(SessionStateDoc)) as unknown as SessionState;
}

/** Sending or compacting on the shown branch makes the undone turns unreachable. */
export async function dropRedo(tx: Tx, state: SessionState): Promise<void> {
  if (state.redoConversation === undefined) return;
  const end = await tx.latestEntryId(state.conversation);
  for (const turnId of Object.keys(state.checkpoints)) if (end === undefined || Number(turnId) > end) delete state.checkpoints[turnId];
  delete state.redoConversation;
}
