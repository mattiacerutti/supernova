import type {Context} from "@earendil-works/chord/context";
import {configure, type ConversationId, type Extension, type Harness} from "@earendil-works/pi-durable";
import {SendCancelledError, type SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import {getValidatedSession} from "@supernova/engine/features/chat/lib/active-work";
import {getConversation, getLastTurnIn} from "@supernova/engine/features/chat/lib/storage/reads";
import {dropRedo} from "@supernova/engine/features/chat/lib/storage/writes";
import {type MessagePreparation, prepareMessage} from "@supernova/engine/features/chat/lib/user-message/prepare";

export interface TurnSetup extends MessagePreparation {
  readonly codemode: readonly Extension[];
  readonly settings: () => {readonly imageAutoResize: boolean; readonly codemode: boolean};
}

export async function startTurn(harness: Harness, target: ConversationId, deps: TurnSetup, input: SendMessagePayload, context: Context) {
  try {
    const turnIndex = await harness.commit(async (tx) => {
      const {conversation} = await getValidatedSession(tx, target);
      const previous = userEntryData(await getLastTurnIn(tx, conversation));
      return (previous?.turnIndex ?? -1) + 1;
    }, context);
    const {model, agent, content, data} = await prepareMessage(deps, input, turnIndex, context);
    const conversation = await getConversation(harness, target, context);
    await conversation.commit(async (tx) => {
      const state = await getValidatedSession(tx, target);
      await dropRedo(tx, state);
      // Select for this turn rather than uninstalling the extension a recovered call may still need.
      await configure(tx, conversation.id, {...agent, extensions: deps.settings().codemode ? null : {remove: deps.codemode}});
      context.abortSignal?.throwIfAborted();
      await conversation.admit(tx, {type: "input", content, entry: {kind: USER_ENTRY_KIND, data}, whenBusy: "reject"});
    }, context);
    return model;
  } catch (error) {
    if (context.abortSignal?.aborted) throw new SendCancelledError();
    throw error;
  }
}
