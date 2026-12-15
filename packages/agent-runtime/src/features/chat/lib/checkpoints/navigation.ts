import type {Context} from "@earendil-works/chord/context";
import type {JsonRepresentation} from "@earendil-works/chord/json";
import type {ConversationId, EntryId, Harness, NextTaskState, TaskRuntime} from "@earendil-works/pi-durable";
import {AgentDoc, configure, defineTask} from "@earendil-works/pi-durable";
import {CheckpointConflictError, CheckpointInheritedError, CheckpointUncapturedError} from "@supernova/contracts/services/chat/procedures";
import {getEntries, getLastEntryId, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {type CheckpointRef, type TurnPosition, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";

export const NAVIGATION_TASK = "supernova.navigate";
export type Navigation = {kind: "undo"; force: boolean} | {kind: "redo"; force: boolean} | {kind: "revert"; turnId: string; force: boolean};

type Destination = {
  full: ConversationId;
  point: EntryId | null;
  existing?: ConversationId;
  first?: EntryId;
};
type Phase = {phase: "plan"} | {phase: "restore"; destination: Destination; boundary: JsonRepresentation<CheckpointRef>; from?: JsonRepresentation<CheckpointRef>};
type Runtime = TaskRuntime<Navigation, Phase, null, object>;

function target(input: Navigation, turns: readonly TurnPosition[], active: number): number | string {
  if (input.kind === "undo") return active === 0 ? "No checkpoint is available to undo." : active - 1;
  if (input.kind === "redo") return active >= turns.length ? "No checkpoint is available to redo." : active + 1;
  const index = turns.findIndex((turn) => turn.turnId === input.turnId);
  return index < 0 ? "Checkpoint target was not found." : index < active ? index : index + 1;
}

function refused(message: string, detail: "conflict" | "inherited" | "uncaptured" | "failed" = "failed"): NextTaskState<Phase, null> {
  return {status: "terminal", outcome: {status: "failed", error: {message, detail}}};
}

/** A refusal crosses a task boundary as JSON. Restore its wire error only at the command boundary. */
export function navigationError(error: {message: string; detail?: unknown}): Error {
  const {message, detail} = error;
  if (detail === "conflict") return new CheckpointConflictError({message});
  if (detail === "inherited") return new CheckpointInheritedError({message});
  if (detail === "uncaptured") return new CheckpointUncapturedError({message});
  return new Error(message);
}

export function createNavigationTask(harness: Harness, sessionId: string, projectRoot: string, checkpoints: CheckpointStore) {
  async function show(destination: Destination, boundary: CheckpointRef | undefined, runtime: Runtime, context: Context) {
    const {full, point, existing, first} = destination;
    // Before the first turn there's no entry to fork at. Use the agent as that turn began.
    const agent = existing === undefined && point === null && first !== undefined ? await runtime.snapshotAsOf(AgentDoc, full, first, context) : undefined;
    await runtime.commit(async (tx) => {
      const state = await sessionDraft(tx);
      if (state.conversation !== runtime.conversationId) throw new Error("The conversation changed during navigation.");
      const ownership = {kind: "ownerless"} as const;
      let conversation = existing;
      if (conversation === undefined) {
        if (point === null) {
          conversation = (await tx.createConversation({ownership})).id;
          await configure(tx, conversation, {cwd: projectRoot, ...(agent?.model ? {model: agent.model, thinkingLevel: agent.thinkingLevel ?? "off"} : {})});
        } else {
          conversation = (await tx.forkConversation(full, point, {ownership})).id;
        }
      }
      state.conversation = conversation;
      if (conversation === full) delete state.redoConversation;
      else {
        state.redoConversation = full;
        state.forks[String(point)] = conversation;
      }
      if (boundary) state.workspaceCheckpoint = boundary;
      else delete state.workspaceCheckpoint;
      return {status: "terminal", outcome: {status: "completed", result: null}};
    }, context);
  }

  return defineTask<Navigation, Phase, null>({
    name: NAVIGATION_TASK,
    version: 1,
    initial: () => ({phase: "plan"}),
    phases: {
      plan: async ({input}, runtime, context) => {
        const state = await getState(harness, context);
        const full = state.redoConversation ?? state.conversation;
        const entries = await getEntries(harness, full, {}, context);
        const fullEnd = entries.at(-1)?.id ?? null;
        const end = state.conversation === full ? fullEnd : ((await getLastEntryId(harness, state.conversation, context)) ?? null);
        const turns = turnPositions(entries, state.checkpoints);
        const active = turns.filter((turn) => end !== null && Number(turn.turnId) <= end).length;
        const count = target(input, turns, active);
        if (typeof count === "string") return runtime.commit(() => refused(count), context);
        const boundary = count < active ? turns[count]?.checkpoints?.before : turns[count - 1]?.checkpoints?.after;
        const point = count >= turns.length ? fullEnd : (turns[count - 1]?.endId ?? null);
        const destination: Destination = {full, point};
        const known = state.forks[String(point)];
        if (point === fullEnd) destination.existing = full;
        else if (point === end) destination.existing = state.conversation;
        // A fork can have grown past its original end after a send.
        else if (known !== undefined && ((await getLastEntryId(harness, known, context)) ?? null) === point) destination.existing = known;
        else if (point === null && entries[0]) destination.first = entries[0].id;
        if (boundary?.status !== "captured") return show(destination, boundary, runtime, context);
        if (boundary.sessionId !== sessionId) return runtime.commit(() => refused("This message came from the session this one was forked from.", "inherited"), context);

        // Older sessions can name the before-tree as current when finalization was interrupted.
        const unfinished = active === turns.length && !turns.at(-1)?.checkpoints?.after;
        const from = unfinished ? undefined : state.workspaceCheckpoint;
        if (!input.force && (from?.status !== "captured" || from.sessionId !== sessionId)) {
          return runtime.commit(() => refused("The current checkpoint has no workspace snapshot. Restoring may discard uncaptured changes.", "uncaptured"), context);
        }
        await runtime.commit(async (tx) => {
          // If Git succeeds but the cursor commit never lands, no old baseline can be trusted.
          delete (await sessionDraft(tx)).workspaceCheckpoint;
          return {status: "running", checkpoint: {phase: "restore", destination, boundary, ...(from ? {from} : {})}};
        }, context);
      },
      restore: async ({input, state}, runtime, context) => {
        const {destination, boundary, from} = state.checkpoint;
        try {
          await checkpoints.restore({
            checkpointId: boundary.checkpointId,
            force: input.force,
            fromCheckpointId: from?.status === "captured" && from.sessionId === sessionId ? from.checkpointId : undefined,
            projectRoot,
            sessionId,
          });
        } catch (cause) {
          await runtime.commit(async (tx) => {
            if (from) (await sessionDraft(tx)).workspaceCheckpoint = from;
            return cause instanceof CheckpointConflictError ? refused(cause.message, "conflict") : refused("Failed to restore workspace checkpoint.");
          }, context);
          return;
        }
        await show(destination, boundary, runtime, context);
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(() => ({status: "terminal", outcome: {status: "aborted"}}), context);
      if (task.state.checkpoint.phase === "restore") runtime.report(new Error("Workspace restoration was interrupted. Check your files before restoring again."));
    },
  });
}
