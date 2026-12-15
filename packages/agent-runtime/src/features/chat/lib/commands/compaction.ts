import type {Tx} from "@earendil-works/pi-durable";
import {CompactionTask, configure, LiveDoc} from "@earendil-works/pi-durable";
import type {Models} from "@earendil-works/pi-ai";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/commands/admission";
import {dropRedo} from "@supernova/agent-runtime/features/chat/lib/storage/writes";
import {agentFor, selectedModel} from "@supernova/agent-runtime/features/chat/lib/user-message/prepare";

export async function admitCompaction(tx: Tx, models: Models, reference: ModelReference) {
  const state = await idleSession(tx);
  const conversationId = state.conversation;
  const model = selectedModel(models, reference);
  await dropRedo(tx, state);
  await configure(tx, conversationId, agentFor(model, reference.thinkingLevel));

  // Manual path of pi-durable 1.9.1 createCompaction: `blocking` means generation-owned, not exclusive.
  // TODO(pi-durable): replace with conversation.admitCompaction(tx) once https://github.com/earendil-works/pi/pull/13169 ships.
  const taskId = await tx.createTask(CompactionTask, {reason: "manual"}, {ownership: {kind: "conversation"}, conversationId});
  const live = await tx.doc(LiveDoc, conversationId);
  live.compactions ??= [];
  live.compactions.push({taskId, trigger: "manual", blocking: false, attempt: 1});
  return taskId;
}
