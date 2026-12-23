import type {Tx} from "@earendil-works/pi-durable";
import {getLastTurnIn} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import type {SessionState} from "@supernova/agent-runtime/features/chat/persistence/state";

/** Continuing from within inherited history also shortens the copied prefix. */
export async function dropRedo(tx: Tx, state: SessionState): Promise<void> {
  if (state.redoConversation === undefined) return;
  if (state.lastCopiedTurnId !== undefined) {
    const last = await getLastTurnIn(tx, state.conversation);
    if (!last) delete state.lastCopiedTurnId;
    else state.lastCopiedTurnId = Math.min(state.lastCopiedTurnId, last.id);
  }
  delete state.redoConversation;
}
