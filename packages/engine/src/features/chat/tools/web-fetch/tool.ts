import {defineExtension, defineTool} from "@earendil-works/pi-durable";
import {Type} from "typebox";
import type {PromptedTool, SessionExtension} from "@supernova/engine/features/chat/tools/prompted-tool";
import {fetchWebContent} from "@supernova/engine/features/chat/tools/web-fetch/fetch";
import type {FetchWebContentResult} from "@supernova/engine/features/chat/tools/web-fetch/fetch";

const parameters = Type.Object({
  format: Type.Optional(
    Type.Union([Type.Literal("markdown"), Type.Literal("text"), Type.Literal("html")], {
      default: "markdown",
      description: "The format to return the content in. Defaults to markdown.",
    })
  ),
  timeout: Type.Optional(
    Type.Number({
      description: "Optional timeout in seconds. Must be greater than 0 and no more than 120.",
      maximum: 120,
      minimum: 1,
    })
  ),
  url: Type.String({description: "The HTTP or HTTPS URL to fetch content from."}),
});

export const webFetchTool: PromptedTool = {
  ...defineTool<typeof parameters, FetchWebContentResult & Record<string, string>>({
    name: "web_fetch",
    description: "Fetch content from an HTTP or HTTPS URL and return it as text, markdown, or HTML. Markdown is the default.",
    parameters,
    executionMode: "parallel",
    subject: ({url}) => ({url}),
    async execute(args, _api, context) {
      const result = await fetchWebContent({format: args.format, signal: context.abortSignal, timeoutSeconds: args.timeout, url: args.url});
      return {output: [{text: result.output, type: "text"}], details: {...result}};
    },
  }),
  prompt: {
    snippet: "web_fetch: fetch textual HTTP/HTTPS URL content as markdown, text, or HTML",
    guidelines: ["Use web_fetch when the user provides a URL or asks you to inspect web content. Prefer more targeted tools when available."],
  },
};

export const SupernovaTools: SessionExtension = defineExtension({name: "supernova.tools", tools: [webFetchTool]});
