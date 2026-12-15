import type {Context} from "@earendil-works/chord/context";
import type {EntryId, SubmissionId, TaskRuntime} from "@earendil-works/pi-durable";
import {configure, defineTask, LiveDoc, SubmissionSettled} from "@earendil-works/pi-durable";
import {USER_ENTRY_KIND} from "@supernova/contracts/services/chat/schemas";
import {TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/active-work";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/lib/checkpoints/store";
import type {CheckpointRef} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {dropRedo, sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import type {PreparedMessage} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";

type TurnInput = PreparedMessage & {capture: boolean};
type TurnPhase = {phase: "before"} | {phase: "after"; entry: EntryId; submissionId: SubmissionId};
type TurnRuntime = TaskRuntime<TurnInput, TurnPhase, null, object>;
type TurnEnd = {readonly status: "completed"} | {readonly status: "aborted"};

export type TurnTask = ReturnType<typeof createTurnTask>;

export function createTurnTask(sessionId: string, projectRoot: string, checkpoints: CheckpointStore) {
  async function capture(taskId: number, side: "before" | "after", enabled: boolean): Promise<CheckpointRef> {
    // Task IDs are session-wide and survive retries, including a new invocation to handle Stop.
    const checkpointId = `turn-${taskId}-${side}`;
    if (!enabled) return {sessionId, checkpointId, status: "disabled"};
    try {
      await checkpoints.capture({sessionId, checkpointId, projectRoot});
      return {sessionId, checkpointId, status: "captured"};
    } catch {
      return {sessionId, checkpointId, status: "failed"};
    }
  }

  async function waitForRunEnd(runtime: TurnRuntime, context: Context): Promise<void> {
    // Generation is a sibling. Stop can reach us first, a settled answer can still have afterRun work, and a tool round
    // can hand the run to another generation task.
    let run = (await runtime.snapshot(LiveDoc, runtime.conversationId, context))?.run;
    while (run) {
      await runtime.waitForTask(run.taskId, context);
      run = (await runtime.snapshot(LiveDoc, runtime.conversationId, context))?.run;
    }
  }

  async function end(phase: TurnPhase, input: TurnInput, runtime: TurnRuntime, context: Context, outcome: TurnEnd) {
    if (phase.phase === "before") return runtime.commit(() => ({status: "terminal", outcome: {status: "aborted"}}), context);

    await waitForRunEnd(runtime, context);
    // Stop can mark the task before Durable delivers the settlement signal.
    const signal = await runtime.readSignal(SubmissionSettled, "answered", context);
    const after = await capture(runtime.taskId, "after", input.capture);
    await runtime.commit(async (tx) => {
      const state = await sessionDraft(tx);
      const record = state.checkpoints[String(phase.entry)];
      if (!record || state.conversation !== runtime.conversationId) throw new Error("The turn no longer belongs to the shown conversation.");
      state.checkpoints[String(phase.entry)] = {...record, after};
      state.workspaceCheckpoint = after;
      return {status: "terminal", outcome: outcome.status === "aborted" ? outcome : {status: "completed", result: null}};
    }, context);

    // Report only after the commit wins, so replaying capture doesn't repeat the notice.
    if (signal?.kind !== "value" || signal.value.id !== phase.submissionId || signal.value.status !== "unanswered") return;
    const {reason, detail} = signal.value;
    if (reason !== "aborted" && reason !== "model_error") {
      runtime.report(new Error(typeof detail === "string" ? detail : `The message was not answered (${reason}).`));
    }
  }

  return defineTask<TurnInput, TurnPhase, null>({
    name: TURN_TASK,
    version: 1,
    initial: () => ({phase: "before"}),
    phases: {
      before: async (task, runtime, context) => {
        const conversation = await runtime.conversation(runtime.conversationId, context);
        if (!conversation) throw new Error("The conversation no longer exists.");
        const {agent, content, data, capture: enabled} = task.input;
        const before = await capture(runtime.taskId, "before", enabled);
        await runtime.commit(async (tx) => {
          const state = await sessionDraft(tx);
          if (state.conversation !== runtime.conversationId) throw new Error("The conversation changed before the message was placed.");
          await dropRedo(tx, state);
          await configure(tx, state.conversation, agent);
          const submissionId = await conversation.admit(tx, {
            type: "input",
            content,
            entry: {kind: USER_ENTRY_KIND, data},
            whenBusy: "reject",
            notify: {taskId: runtime.taskId, key: "answered"},
          });
          // Admission wrote tables, so read the placement from the live document, not the submission table.
          const {run} = await tx.doc(LiveDoc, state.conversation);
          if (run?.first === undefined || run.inputs.length !== 1 || run.inputs[0] !== submissionId) throw new Error("The message was not placed.");
          state.checkpoints[String(run.first)] = {capture: enabled, before};
          // The agent is about to change files, so no checkpoint matches the workspace until the after one.
          delete state.workspaceCheckpoint;
          return {status: "sleeping", signals: [SubmissionSettled.key("answered")], checkpoint: {phase: "after", entry: run.first, submissionId}};
        }, context);
      },
      after: (task, runtime, context) => end(task.state.checkpoint, task.input, runtime, context, {status: "completed"}),
    },
    abort: (task, runtime, context) => end(task.state.checkpoint, task.input, runtime, context, {status: "aborted"}),
  });
}
