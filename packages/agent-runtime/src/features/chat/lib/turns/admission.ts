import type {Context} from "@earendil-works/chord/context";
import {configure, type Harness} from "@earendil-works/pi-durable";
import {SendCancelledError, type SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/active-work";
import {getConversation, getLastTurnIn} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {dropRedo} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import {type MessagePreparation, prepareMessage} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";

export async function startTurn(harness: Harness, deps: MessagePreparation, input: SendMessagePayload, context: Context) {
  try {
    const start = await harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      const previous = userEntryData(await getLastTurnIn(tx, conversation));
      return {conversation, turnIndex: (previous?.turnIndex ?? -1) + 1};
    }, context);
    const {model, agent, content, data} = await prepareMessage(deps, input, start.turnIndex, context);
    const conversation = await getConversation(harness, start.conversation, context);
    await conversation.commit(async (tx) => {
      const state = await idleSession(tx);
      if (state.conversation !== conversation.id) throw new Error("The conversation changed before the message was placed.");
      await dropRedo(tx, state);
      await configure(tx, conversation.id, agent);
      context.abortSignal?.throwIfAborted();
      await conversation.admit(tx, {type: "input", content, entry: {kind: USER_ENTRY_KIND, data}, whenBusy: "reject"});
    }, context);
    return model;
  } catch (error) {
    if (context.abortSignal?.aborted) throw new SendCancelledError();
    throw error;
  }
}
