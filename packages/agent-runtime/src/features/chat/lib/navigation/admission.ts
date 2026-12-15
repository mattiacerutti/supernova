import type {Tx} from "@earendil-works/pi-durable";
import {idleSession} from "@supernova/agent-runtime/features/chat/lib/active-work";
import type {Navigation, NavigationTask} from "@supernova/agent-runtime/features/chat/lib/navigation/task";

export async function admitNavigation(tx: Tx, task: NavigationTask, input: Navigation) {
  const {conversation} = await idleSession(tx);
  // Stop must not interrupt a restore, and a new process must never replay it with old force consent.
  return tx.createTask(task, input, {ownership: {kind: "conversation"}, conversationId: conversation, background: true, abandonOnRestart: true});
}
