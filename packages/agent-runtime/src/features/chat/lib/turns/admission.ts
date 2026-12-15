import type {Context} from "@earendil-works/chord/context";
import type {Api, Model} from "@earendil-works/pi-ai";
import type {CommitObservation, Harness, TaskId} from "@earendil-works/pi-durable";
import {SendCancelledError, type SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/active-work";
import {getLastTurnIn} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import type {TurnTask} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {type MessagePreparation, prepareMessage} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";

export async function startTurn(
  input: {
    readonly harness: Harness;
    readonly task: TurnTask;
    readonly preparation: MessagePreparation;
    readonly onPlaced: (model: Model<Api>) => void;
  },
  payload: SendMessagePayload,
  context: Context
): Promise<void> {
  const {harness, task, preparation, onPlaced} = input;
  let taskId: TaskId | undefined;
  let observer: CommitObservation | undefined;
  try {
    const start = await harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      const previous = userEntryData(await getLastTurnIn(tx, conversation));
      return {conversation, turnIndex: (previous?.turnIndex ?? -1) + 1};
    }, context);
    const {model, message} = await prepareMessage(preparation, payload, start.turnIndex, context);

    // Only the send acknowledgement waits in memory. Attach before creating the task so even an immediate placement is seen.
    const placed = new Promise<void>((resolve, reject) => {
      observer = harness.observeCommits({
        advance: ({changes}) => {
          if (taskId === undefined) return;
          for (const change of changes) {
            if (change.type === "submission" && change.value.notify?.taskId === taskId && change.value.status === "placed") resolve();
            if (change.type === "task" && change.value.id === taskId && change.value.state.status === "terminal") {
              const {outcome} = change.value.state;
              reject(outcome.status === "aborted" ? new SendCancelledError() : new Error(outcome.error?.message ?? "The message was not placed."));
            }
          }
        },
        end: (end) => reject(end.kind === "failed" ? end.error : new Error("Session closed before placement.")),
      });
    });
    const created = harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      if (start.conversation !== conversation) throw new Error("The conversation changed before the message was placed.");
      context.abortSignal?.throwIfAborted();
      taskId = await tx.createTask(task, {...message, capture: payload.captureCheckpoints ?? true}, {ownership: {kind: "conversation"}, conversationId: conversation});
    }, context);
    await Promise.all([created, placed]);
    onPlaced(model);
  } catch (error) {
    if (context.abortSignal?.aborted) throw new SendCancelledError();
    throw error;
  } finally {
    observer?.detach();
  }
}
