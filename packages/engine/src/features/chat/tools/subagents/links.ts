import type {Context} from "@earendil-works/chord/context";
import type {JsonValue} from "@earendil-works/chord/json";
import type {JsonObject, NestedCallOptions, NestedToolCall, NestedToolExecutionResult, ToolRegistration} from "@earendil-works/pi-durable";
import {hook, LiveDoc, NestedCallDoc, ToolTask, wrapTool} from "@earendil-works/pi-durable";
import {CODEMODE_TOOL_NAME, type CodemodeNestedCall} from "@earendil-works/pi-durable/codemode";

export function subagentTarget(details: JsonValue | undefined) {
  if (!details || typeof details !== "object" || Array.isArray(details)) return;
  const {sessionId, conversationId, label} = details;
  if (typeof sessionId === "string" && typeof conversationId === "number" && typeof label === "string") return {sessionId, conversationId, label};
}

/** Workaround for Durable 1.12: a finished slot loses details before the script ends, and failed calls get no outcome in subject().
 * Remove when code mode retains nested targets in live summaries and all result rows. */
export function keepSubagentLinks(codemode: ToolRegistration) {
  return wrapTool(codemode, (base) => ({
    ...base,
    execute(args, api, context) {
      const links: JsonObject = {};
      function executeTool(name: string, input: JsonObject, ctx: Context, options?: NestedCallOptions & {wait?: true}): Promise<NestedToolExecutionResult>;
      function executeTool(name: string, input: JsonObject, ctx: Context, options: NestedCallOptions & {wait: false}): Promise<NestedToolCall>;
      async function executeTool(name: string, input: JsonObject, ctx: Context, options?: NestedCallOptions & {wait?: boolean}) {
        if (options?.wait !== false) return api.executeTool(name, input, ctx, {...options, wait: true});
        const call = await api.executeTool(name, input, ctx, {...options, wait: false});
        if (name !== "agent") return call;
        return {
          taskId: call.taskId,
          async result(wait: Context) {
            const result = await call.result(wait);
            const subject = subagentTarget(result.details);
            if (!subject) return result;
            links[call.taskId] = subject;
            // A progress commit must not delay delivery or change the script's result if the script already ended.
            void api.details({links}, wait).catch(() => undefined);
            return {...result, subject};
          },
        };
      }
      return base.execute(args, {...api, executeTool}, context);
    },
  }));
}

/** Workaround for Durable 1.12: abort skips code mode's result builder. Its task-scoped results retire immediately after this hook. */
export const interruptedScript = hook(ToolTask, {
  async afterTool(call, result, api, context) {
    if (call.name !== CODEMODE_TOOL_NAME || !result.isError || !result.diagnostics?.some((d) => d.code === "aborted")) return;
    const live = await api.snapshot(LiveDoc, api.conversationId, context);
    const slots = live?.nestedTools?.filter((s) => s.parentTaskId === api.taskId);
    if (!slots?.some((s) => s.name === "agent")) return;
    const calls: CodemodeNestedCall[] = [];
    for (const slot of slots) {
      // Code mode keys each VM call as c<id> within this script task, never globally by model call ID.
      const key = slot.callId.slice(slot.parentCallId.length + 1);
      if (!/^c\d+$/.test(key)) continue;
      const nested = slot.name === "agent" ? await api.snapshot(NestedCallDoc, api.taskId, key, context) : undefined;
      const subject = nested?.taskId === slot.taskId ? subagentTarget(nested.result?.details ?? slot.details) : undefined;
      const args = JSON.stringify(slot.arguments);
      const error = slot.summary?.error;
      calls.push({
        id: Number(key.slice(1)),
        name: slot.name,
        args: args.length > 200 ? `${args.slice(0, 199)}…` : args,
        status: !slot.summary || nested?.result?.diagnostics.some((d) => d.code === "aborted") ? "cancelled" : slot.summary.isError ? "error" : "ok",
        ...(subject ? {subject} : {}),
        ...(error ? {error} : {}),
      });
    }
    return {...result, details: {calls}};
  },
});
