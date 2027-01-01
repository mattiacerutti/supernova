import type {Context} from "@earendil-works/chord/context";
import type {JsonValue} from "@earendil-works/chord/json";
import {clampThinkingLevel} from "@earendil-works/pi-ai";
import {AssistantEntry, configure, defineExtension, defineTool, type Extension, type ToolExecutionApi} from "@earendil-works/pi-durable";
import {CODEMODE_TOOL_NAME} from "@earendil-works/pi-durable/codemode";
import {arr, compile, obj, oneOf, opt, type Static, str, unknown} from "@earendil-works/pi-schema";
import {USER_ENTRY_KIND} from "@supernova/contracts/services/chat/schemas";
import {interruptedScript, keepSubagentLinks, subagentTarget} from "@supernova/engine/features/chat/tools/subagents/links";

const parameters = obj({
  prompt: str({pattern: "\\S", description: "Self-contained task. The subagent does not see your messages."}),
  label: opt(str({maxLength: 80, description: "Short display name"})),
  schema: opt(unknown({description: "JSON Schema for the answer. Without this, returns the final text unchanged."})),
  model: opt(str({description: "provider/modelId from agent_models; defaults to your model"})),
  thinkingLevel: opt(oneOf(["off", "minimal", "low", "medium", "high", "xhigh", "max"])),
  tools: opt(arr(str(), {description: "Only these tools, from your own set. Include codemode to use scripts and both codemode and agent to delegate. [] disables all tools."})),
});

type Request = Static<typeof parameters>;

async function child(args: Request, api: ToolExecutionApi, context: Context) {
  // Durable's foreground subagent example: a replay must find its child even if the available tools or models changed.
  const existing = await api.commit(async (tx) => (await tx.scanConversations({ownerTaskId: api.taskId}, 1)).items[0], context);
  if (existing) return existing.id;
  const parent = await api.agent(context);
  const tools = new Map([...parent.tools, ...parent.callable].map((tool) => [tool.name, tool]));
  const granted = args.tools
    ? [...new Set(args.tools)].map((name) => {
        const tool = tools.get(name);
        if (!tool) throw new Error(`Cannot delegate tool: ${name}`);
        return tool;
      })
    : [...tools.values()];
  const [provider, ...path] = args.model?.split("/") ?? [parent.model?.provider, parent.model?.modelId];
  const modelId = path.join("/");
  const model = provider && api.models.getModel(provider, modelId);
  if (!model || !(await api.models.checkAuth(model.provider, {signal: context.abortSignal}))) throw new Error(`Unavailable subagent model: ${args.model ?? "inherited model"}`);
  const thinkingLevel = clampThinkingLevel(model, args.thinkingLevel ?? parent.thinkingLevel);
  return api.commit(async (tx) => {
    const created = await tx.createConversation({
      ownership: {kind: "task", taskId: api.taskId},
    });
    await configure(tx, created.id, {tools: granted, model: {provider: model.provider, modelId: model.id}, thinkingLevel});
    return created.id;
  }, context);
}

function answerSchema(schema: unknown) {
  if (schema === undefined) return;
  if (typeof schema !== "boolean" && (typeof schema !== "object" || schema === null || Array.isArray(schema))) throw new Error("Expected a JSON Schema.");
  return compile(schema);
}

export function subagents(sessionId: string, codemode: Extension) {
  const script = codemode.tools?.find((tool) => tool.name === CODEMODE_TOOL_NAME);
  if (!script) throw new Error("Subagents require the code mode tool.");
  const models = defineTool({
    name: "agent_models",
    description: "List authenticated provider/modelId choices for subagents.",
    parameters: obj({}),
    callers: ["tools"],
    replay: "safe",
    structuredOutputSchema: arr(str()),
    async execute(_args, api, context) {
      const available = await api.models.getAvailable(undefined, {signal: context.abortSignal});
      return {structuredOutput: available.map((model) => `${model.provider}/${model.id}`)};
    },
  });
  const agent = defineTool({
    name: "agent",
    description: "Delegate a task to a fresh subagent in your working directory and await its answer. Parallel calls share files.",
    parameters,
    callers: ["tools"],
    replay: "safe",
    structuredOutputSchema: unknown(),
    subject: (_args, outcome) => subagentTarget(outcome?.details) ?? {},
    async execute(args, api, context) {
      const schema = answerSchema(args.schema);
      const conversationId = await child(args, api, context);
      const label = args.label?.trim() || args.prompt.trim().replace(/\s+/g, " ").slice(0, 60);
      const details = {sessionId, conversationId, label};
      await api.details(details, context);
      const conversation = await api.conversation(conversationId, context);
      if (!conversation) throw new Error("Subagent conversation is missing.");
      let prompt = schema ? `${args.prompt}\n\nReturn only JSON matching this schema: ${JSON.stringify(args.schema)}` : args.prompt;
      for (let attempt = 0; attempt < 3; attempt++) {
        const submission = await conversation.submit(
          {
            type: "input",
            requestId: `agent:${api.taskId}:${attempt}`,
            content: prompt,
            entry: {kind: USER_ENTRY_KIND, data: {turnIndex: attempt, contentParts: [{type: "text", text: prompt}]}},
          },
          context
        );
        const settled = await submission.wait(context);
        if (settled.status !== "done" || settled.type !== "input") throw new Error(`Subagent ${settled.status === "unanswered" ? settled.reason : settled.status}.`);
        const entry = await api.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
        const answer = entry?.model?.[0];
        if (answer?.role !== "assistant") throw new Error("Subagent did not answer.");
        const text = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
        if (!schema) return {structuredOutput: text, details};
        let error: string;
        try {
          const value: JsonValue = JSON.parse(text);
          const result = schema.validate(value);
          if (result.ok) return {structuredOutput: value, details};
          error = result.errors
            .slice(0, 3)
            .map((e) => `${e.path}: ${e.message}`)
            .join("; ");
        } catch {
          error = "Invalid JSON.";
        }
        prompt = `The answer did not match the requested schema. ${error} Return corrected JSON only.`;
      }
      throw new Error("Subagent did not return valid JSON matching the schema after three attempts.");
    },
  });
  return defineExtension({name: "subagents", tools: [agent, models], wraps: [keepSubagentLinks(script)], hooks: [interruptedScript]});
}
