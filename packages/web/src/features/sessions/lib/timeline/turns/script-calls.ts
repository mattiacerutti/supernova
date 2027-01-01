import type {LiveState, ToolResultMessage} from "@supernova/contracts/services/chat/schemas";
import type {ScriptCall} from "@/features/sessions/types/session-turn";

export function liveScriptCalls(live: LiveState): Map<string, ScriptCall[]> {
  const groups = new Map<string, ScriptCall[]>();
  const parents = new Map(live.tools?.map((slot) => [slot.taskId, slot.details]));
  for (const slot of live.nestedTools ?? []) {
    const calls = groups.get(slot.parentCallId) ?? [];
    const {summary} = slot;
    // Durable clears a settled subagent's details while its script may still be running.
    const parent = parents.get(slot.parentTaskId);
    const links = record(parent) ? parent.links : undefined;
    const target = slot.details ?? (record(links) ? links[slot.taskId] : undefined);
    calls.push({
      callId: slot.callId,
      name: slot.name,
      arguments: slot.arguments,
      status: summary?.isError ? "error" : slot.status === "done" ? "completed" : "pending",
      output: summary?.error ?? slot.output,
      result: undefined,
      ...(slot.name === "agent" && record(target) ? {subject: target} : {}),
    });
    groups.set(slot.parentCallId, calls);
  }
  return groups;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep the original argument preview for expansion. The subject describes the call after hooks ran. */
function argumentsOf(preview: string): Pick<ScriptCall, "arguments" | "preview"> {
  try {
    const args: unknown = JSON.parse(preview);
    if (record(args)) return {arguments: args};
  } catch {
    // Long edits and commands end in an ellipsis.
  }
  return {arguments: undefined, preview};
}

// The live turn is rebuilt on every partial. Parse each committed script's previews only once.
const settledCalls = new WeakMap<ToolResultMessage, readonly ScriptCall[]>();

export function scriptCalls(message: ToolResultMessage): readonly ScriptCall[] | undefined {
  const {details} = message;
  if (message.toolName !== "codemode" || !record(details) || !Array.isArray(details.calls)) return undefined;
  const known = settledCalls.get(message);
  if (known) return known;
  const calls: ScriptCall[] = [];
  for (const call of details.calls) {
    if (!record(call) || typeof call.name !== "string" || typeof call.id !== "number" || typeof call.args !== "string") continue;
    calls.push({
      callId: `${message.toolCallId}/c${call.id}`,
      name: call.name,
      ...argumentsOf(call.args),
      ...(record(call.subject) ? {subject: call.subject} : {}),
      status: call.status === "ok" ? "completed" : call.status === "error" ? "error" : "cancelled",
      output: typeof call.error === "string" ? call.error : undefined,
      result: undefined,
    });
  }
  settledCalls.set(message, calls);
  return calls;
}
