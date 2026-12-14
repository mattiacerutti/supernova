import type {Context} from "@earendil-works/chord/context";
import {copyJson} from "@earendil-works/chord/json";
import type {CommitObservation, ConversationId, EntryRecord, Harness, TaskId, Tx, UserInput} from "@earendil-works/pi-durable";
import {LiveDoc} from "@earendil-works/pi-durable";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import {SessionStateDoc} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import type {createTurnTask, TurnInput} from "@supernova/agent-runtime/features/chat/lib/turns/task";
import {TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/turns/task";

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

export async function hasActiveWork(tx: Tx): Promise<boolean> {
  // Single-turn admission means only the newest turn can still be live, even across navigation forks.
  const [last] = (await tx.scanTasks({kind: TURN_TASK, order: "descending"}, 1)).items;
  if (last && last.state.status !== "terminal") return true;
  const {conversation} = await tx.doc(SessionStateDoc);
  return sessionActivityOf(await tx.doc(LiveDoc, conversation)) !== "idle";
}

export async function startTurn(
  harness: Harness,
  task: ReturnType<typeof createTurnTask>,
  input: {content: UserInput; contentParts: readonly UserMessageContentPart[]; captureCheckpoint: boolean; agent: TurnInput["agent"]},
  context: Context
): Promise<void> {
  let taskId: TaskId<null> | undefined;
  let observer: CommitObservation | undefined;
  // Only the send acknowledgement waits in memory. Attach before reservation so even an immediate placement is seen.
  const placed = new Promise<void>((resolve, reject) => {
    observer = harness.observeCommits({
      advance: ({changes}) => {
        if (taskId === undefined) return;
        for (const change of changes) {
          if (change.type === "submission" && change.value.notify?.taskId === taskId && change.value.status === "placed") resolve();
          if (change.type === "task" && change.value.id === taskId && change.value.state.status === "terminal") {
            const {outcome} = change.value.state;
            reject(new Error(outcome.status === "aborted" ? "Session was cancelled." : (outcome.error?.message ?? "The message was not placed.")));
          }
        }
      },
      end: (end) => reject(end.kind === "failed" ? end.error : new Error("Session closed before placement.")),
    });
  });
  try {
    const reserve = harness.commit(async (tx) => {
      if (await hasActiveWork(tx)) throw new Error("Session already has active work.");
      const {conversation} = await tx.doc(SessionStateDoc);
      const previous = userEntryData(await lastTurn(tx, conversation));
      const data = copyJson({contentParts: input.contentParts, turnIndex: (previous?.turnIndex ?? -1) + 1}, {omitUndefinedProperties: true}) as TurnInput["data"];
      const message: TurnInput = {content: input.content, data, agent: input.agent, capture: input.captureCheckpoint};
      taskId = await tx.createTask(task, message, {ownership: {kind: "conversation"}, conversationId: conversation});
    }, context);
    await Promise.all([reserve, placed]);
  } finally {
    observer?.detach();
  }
}
