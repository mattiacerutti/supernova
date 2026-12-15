import type {Context} from "@earendil-works/chord/context";
import type {CommitObservation, ConversationId, EntryRecord, Harness, TaskId, Tx} from "@earendil-works/pi-durable";
import {SendCancelledError, type SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/commands/admission";
import type {createTurnTask} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {type MessagePreparation, prepareMessage} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";

async function lastTurn(tx: Tx, conversationId: ConversationId): Promise<EntryRecord | undefined> {
  let cursor;
  do {
    const page = await tx.scanEntries({conversationId, order: "descending"}, 256, cursor);
    const entry = page.items.find((item) => item.kind === USER_ENTRY_KIND);
    if (entry) return entry;
    cursor = page.next;
  } while (cursor !== undefined);
  return undefined;
}

export async function startTurn(harness: Harness, task: ReturnType<typeof createTurnTask>, deps: MessagePreparation, input: SendMessagePayload, context: Context): Promise<void> {
  let taskId: TaskId | undefined;
  let observer: CommitObservation | undefined;
  try {
    const start = await harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      const previous = userEntryData(await lastTurn(tx, conversation));
      return {conversation, turnIndex: (previous?.turnIndex ?? -1) + 1};
    }, context);
    const {model, message} = await prepareMessage(deps, input, start.turnIndex, context);

    // Only the send acknowledgement waits in memory. Attach before reservation so even an immediate placement is seen.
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
    const reserve = harness.commit(async (tx) => {
      const {conversation} = await idleSession(tx);
      if (start.conversation !== conversation) throw new Error("The conversation changed before admission.");
      context.abortSignal?.throwIfAborted();
      taskId = await tx.createTask(task, {...message, capture: input.captureCheckpoints ?? true}, {ownership: {kind: "conversation"}, conversationId: conversation});
    }, context);
    await Promise.all([reserve, placed]);
    deps.onPlaced?.(model, input.contentParts);
  } catch (error) {
    if (context.abortSignal?.aborted) throw new SendCancelledError();
    throw error;
  } finally {
    observer?.detach();
  }
}
