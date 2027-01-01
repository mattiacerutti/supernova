import type {ConversationId, Tx} from "@earendil-works/pi-durable";
import {CompactionTask, configure, LiveDoc} from "@earendil-works/pi-durable";
import type {Models} from "@earendil-works/pi-ai";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {getValidatedSession} from "@supernova/engine/features/chat/lib/active-work";
import {agentFor, selectedModel} from "@supernova/engine/features/chat/lib/model-selection";
import {dropRedo} from "@supernova/engine/features/chat/lib/storage/writes";

export async function admitCompaction(tx: Tx, conversationId: ConversationId, models: Models, reference: ModelReference) {
  const state = await getValidatedSession(tx, conversationId);
  const model = selectedModel(models, reference);
  await dropRedo(tx, state);
  await configure(tx, conversationId, agentFor(model, reference.thinkingLevel));

  // Manual path of pi-durable 1.12.0 createCompaction: `blocking` means generation-owned, not exclusive.
  // TODO(pi-durable): replace with conversation.admitCompaction(tx) once https://github.com/earendil-works/pi/pull/13169 ships.
  const taskId = await tx.createTask(CompactionTask, {reason: "manual"}, {ownership: {kind: "conversation"}, conversationId});
  const live = await tx.doc(LiveDoc, conversationId);
  live.compactions ??= [];
  live.compactions.push({taskId, trigger: "manual", blocking: false, attempt: 1});
  return taskId;
}
