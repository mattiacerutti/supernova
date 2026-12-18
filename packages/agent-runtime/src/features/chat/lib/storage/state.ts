import type {ConversationId, EntryRecord, JsonObject, Tx} from "@earendil-works/pi-durable";
import {defineDoc, ROOT_CONVERSATION_ID} from "@earendil-works/pi-durable";
import {USER_ENTRY_KIND} from "@supernova/contracts/services/chat/schemas";

export type SessionState = {
  conversation: ConversationId;
  /** The full history while `conversation` shows a prefix of it. */
  redoConversation?: ConversationId;
  /** Reusable conversations by the entry they end at (`"null"`: none). */
  forks: Record<string, ConversationId>;
  /** The divider in a fork can lie before the loaded page. */
  lastCopiedTurnId?: number;
};

export const SessionStateDoc = defineDoc<SessionState & JsonObject>({
  kind: "supernova.session",
  version: 3,
  scope: "session",
  initial: () => ({conversation: ROOT_CONVERSATION_ID, forks: {}}),
  checkpointWhen: (_value, _ops, {deltasSinceBase}) => deltasSinceBase >= 64,
});

/** Only the opening transaction needs the session id: v2 inferred copied turns from snapshot ownership. */
export async function initializeSession(tx: Tx, sessionId: string): Promise<void> {
  const doc = defineDoc<SessionState & JsonObject>({
    ...SessionStateDoc.definition,
    migrate(value, version) {
      if (version !== 2) throw new Error(`Unsupported session version ${version}.`);
      const {conversation, redoConversation, forks, checkpoints} = value as SessionState & {checkpoints: Record<string, {before: {sessionId: string}}>};
      const next: SessionState = {conversation, forks};
      if (redoConversation !== undefined) next.redoConversation = redoConversation;
      for (const [id, record] of Object.entries(checkpoints)) {
        if (record.before.sessionId !== sessionId) next.lastCopiedTurnId = Math.max(next.lastCopiedTurnId ?? 0, Number(id));
      }
      return next;
    },
  });
  await tx.doc(doc);
}

export interface TurnPosition {
  readonly turnId: string;
  readonly endId: number;
}

export function turnPositions(history: readonly EntryRecord[]): TurnPosition[] {
  const positions: TurnPosition[] = [];
  for (const [index, entry] of history.entries()) {
    if (entry.kind !== USER_ENTRY_KIND) continue;
    const previousId = history[index - 1]?.id;
    const last = positions.at(-1);
    if (last && previousId !== undefined) positions[positions.length - 1] = {...last, endId: previousId};
    positions.push({turnId: String(entry.id), endId: history.at(-1)?.id ?? entry.id});
  }
  return positions;
}
