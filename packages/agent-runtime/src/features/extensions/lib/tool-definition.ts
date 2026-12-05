import type {ImageContent, Model, TextContent} from "@earendil-works/pi-ai";
import type {AgentToolResult, ExtensionToolContext, ToolDefinition} from "@earendil-works/pi-coding-agent";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/contract";
import type {JsonValue} from "@earendil-works/chord/json";
import type {TSchema} from "typebox";
import type {ToolExecutionApi} from "@earendil-works/pi-durable";
import type {PromptedTool} from "@supernova/agent-runtime/features/chat/contract";
import {extensionContext} from "@supernova/agent-runtime/features/extensions/lib/context";

async function toolContext(api: ToolExecutionApi, modelRuntime: ModelRuntime, signal: AbortSignal | undefined): Promise<ExtensionToolContext> {
  const agent = await api.agent({abortSignal: signal} as never);
  const model = agent.model ? (modelRuntime.getModel(agent.model.provider, agent.model.modelId) as Model<never> | undefined) : undefined;
  const ctx = extensionContext({cwd: api.env?.cwd ?? agent.cwd ?? process.cwd(), model, modelRuntime, signal, thinkingLevel: agent.thinkingLevel});
  // A spread would read members that throw where the engine has no equivalent.
  return Object.assign(ctx, {
    tools: [],
    executeTool: () => {
      throw new Error("ctx.executeTool is not available in Supernova.");
    },
  }) as ExtensionToolContext;
}

function toJson(value: unknown): JsonValue | undefined {
  const json = JSON.stringify(value);
  return json === undefined ? undefined : (JSON.parse(json) as JsonValue);
}

export function fromToolDefinition(definition: ToolDefinition<TSchema, unknown>, modelRuntime: ModelRuntime): PromptedTool {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    prompt: {snippet: definition.promptSnippet, guidelines: definition.promptGuidelines ?? []},
    ...(definition.executionMode ? {executionMode: definition.executionMode} : {}),
    ...(definition.prepareArguments ? {prepareArguments: definition.prepareArguments} : {}),
    async execute(args, api, context) {
      const signal = context.abortSignal;
      let streamed = "";
      const result: AgentToolResult<unknown> = await definition.execute(
        api.callId,
        args,
        signal,
        (partial) => {
          const text = partial.content
            .filter((part): part is TextContent => part.type === "text")
            .map((part) => part.text)
            .join("");
          if (text.startsWith(streamed)) api.output(text.slice(streamed.length));
          streamed = text;
        },
        await toolContext(api, modelRuntime, signal)
      );
      const details = toJson(result.details);
      return {
        output: result.content as (TextContent | ImageContent)[],
        ...(details === undefined ? {} : {details}),
        ...(result.isError ? {isError: true} : {}),
        ...(result.usage ? {usage: result.usage} : {}),
        ...(result.terminate ? {control: {terminate: true}} : {}),
      };
    },
  };
}
