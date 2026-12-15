import type {Context} from "@earendil-works/chord/context";
import type {JsonRepresentation} from "@earendil-works/chord/json";
import type {ConversationId, EntryId, EntryRecord, Harness, NextTaskState, TaskRuntime} from "@earendil-works/pi-durable";
import {AgentDoc, configure, defineTask} from "@earendil-works/pi-durable";
import {CheckpointConflictError, CheckpointInheritedError, CheckpointUncapturedError} from "@supernova/contracts/services/chat/procedures";
import {NAVIGATION_TASK} from "@supernova/agent-runtime/features/chat/lib/active-work";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/lib/checkpoints/store";
import {getEntries, getLastEntryId, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {type CheckpointRef, type SessionState, type TurnPosition, turnPositions} from "@supernova/agent-runtime/features/chat/lib/storage/state";
import {sessionDraft} from "@supernova/agent-runtime/features/chat/lib/storage/writes";

export type Navigation = {kind: "undo"; force: boolean} | {kind: "redo"; force: boolean} | {kind: "revert"; turnId: string; force: boolean};

type Destination = {
  /** Holds every turn, shown and undone. */
  fullConversation: ConversationId;
  /** The entry the destination ends at; `null` before the first turn. */
  point: EntryId | null;
  /** A conversation that already ends at `point`. */
  existing?: ConversationId;
  /** Without `existing` and with `point` null: the first entry, whose agent a new conversation takes. */
  firstEntry?: EntryId;
};
type Phase = {phase: "plan"} | {phase: "restore"; destination: Destination; boundary: JsonRepresentation<CheckpointRef>; from?: JsonRepresentation<CheckpointRef>};
type Runtime = TaskRuntime<Navigation, Phase, null, object>;
type Target = {readonly shown: number} | {readonly refusal: string};

export type NavigationTask = ReturnType<typeof createNavigationTask>;

/** How many turns the destination shows. */
function target(input: Navigation, turns: readonly TurnPosition[], shown: number): Target {
  if (input.kind === "undo") return shown === 0 ? {refusal: "No checkpoint is available to undo."} : {shown: shown - 1};
  if (input.kind === "redo") return shown >= turns.length ? {refusal: "No checkpoint is available to redo."} : {shown: shown + 1};
  const index = turns.findIndex((turn) => turn.turnId === input.turnId);
  if (index < 0) return {refusal: "Checkpoint target was not found."};
  return {shown: index < shown ? index : index + 1};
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
  // A fork copies the history, not the workspace snapshots behind it.
  const restorable = (ref: JsonRepresentation<CheckpointRef> | undefined): ref is JsonRepresentation<CheckpointRef> => ref?.status === "captured" && ref.sessionId === sessionId;

  async function destinationFor(state: SessionState, entries: readonly EntryRecord[], point: EntryId | null, shownEnd: number | null, context: Context): Promise<Destination> {
    const fullConversation = state.redoConversation ?? state.conversation;
    const fullEnd = entries.at(-1)?.id ?? null;
    if (point === fullEnd) return {fullConversation, point, existing: fullConversation};
    if (point === shownEnd) return {fullConversation, point, existing: state.conversation};
    const known = state.forks[String(point)];
    // A fork can have grown past its original end after a send.
    if (known !== undefined && ((await getLastEntryId(harness, known, context)) ?? null) === point) return {fullConversation, point, existing: known};
    if (point === null && entries[0]) return {fullConversation, point, firstEntry: entries[0].id};
    return {fullConversation, point};
  }

  async function switchConversation(destination: Destination, boundary: CheckpointRef | undefined, runtime: Runtime, context: Context) {
    const {fullConversation, point, existing, firstEntry} = destination;
    // Before the first turn there's no entry to fork at. Use the agent as that turn began.
    const agent = firstEntry === undefined ? undefined : await runtime.snapshotAsOf(AgentDoc, fullConversation, firstEntry, context);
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
          conversation = (await tx.forkConversation(fullConversation, point, {ownership})).id;
        }
      }
      state.conversation = conversation;
      if (conversation === fullConversation) delete state.redoConversation;
      else {
        state.redoConversation = fullConversation;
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
        const fullConversation = state.redoConversation ?? state.conversation;
        const entries = await getEntries(harness, fullConversation, {}, context);
        const shownEnd = state.conversation === fullConversation ? (entries.at(-1)?.id ?? null) : ((await getLastEntryId(harness, state.conversation, context)) ?? null);
        const turns = turnPositions(entries, state.checkpoints);
        const shown = turns.filter((turn) => shownEnd !== null && Number(turn.turnId) <= shownEnd).length;

        const next = target(input, turns, shown);
        if ("refusal" in next) return runtime.commit(() => refused(next.refusal), context);
        // Back: the first hidden turn's before checkpoint. Forward: the last shown turn's after one.
        const boundary = next.shown < shown ? turns[next.shown]?.checkpoints?.before : turns[next.shown - 1]?.checkpoints?.after;
        const point = next.shown >= turns.length ? (entries.at(-1)?.id ?? null) : (turns[next.shown - 1]?.endId ?? null);
        const destination = await destinationFor(state, entries, point, shownEnd, context);

        if (boundary?.status !== "captured") return switchConversation(destination, boundary, runtime, context);
        if (boundary.sessionId !== sessionId) return runtime.commit(() => refused("This message came from the session this one was forked from.", "inherited"), context);

        // Older sessions can name the latest turn's before checkpoint as current when its after one was never captured.
        const missingAfter = shown === turns.length && !turns.at(-1)?.checkpoints?.after;
        const from = missingAfter ? undefined : state.workspaceCheckpoint;
        if (!input.force && !restorable(from)) {
          return runtime.commit(() => refused("The current checkpoint has no workspace snapshot. Restoring may discard uncaptured changes.", "uncaptured"), context);
        }
        await runtime.commit(async (tx) => {
          // If Git succeeds but the conversation switch never lands, no old checkpoint matches the workspace.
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
            fromCheckpointId: restorable(from) ? from.checkpointId : undefined,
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
        await switchConversation(destination, boundary, runtime, context);
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(() => ({status: "terminal", outcome: {status: "aborted"}}), context);
      if (task.state.checkpoint.phase === "restore") runtime.report(new Error("Workspace restoration was interrupted. Check your files before restoring again."));
    },
  });
}
