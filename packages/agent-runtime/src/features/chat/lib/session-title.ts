import type {AssistantMessage, Context, Models} from "@earendil-works/pi-ai";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {PiModel} from "@supernova/agent-runtime/features/providers/contract";

const sessionTitleSystemPrompt = `Generate a concise title for this coding session based on the user's first message.

Rules:
- Respond with only the title.
- Use 3 to 6 words.
- Do not wrap the title in quotes.
- Do not add punctuation at the end.
- Use the language of the user's message.`;

const sessionTitleMaxTokens = 256;

function titlePrompt(input: {contentParts: readonly UserMessageContentPart[]}): string {
  return input.contentParts
    .map((part) => {
      if (part.type === "text") return part.text;
      return part.name;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function sessionTitleContext(input: {contentParts: readonly UserMessageContentPart[]}): Context {
  return {
    messages: [{content: titlePrompt(input), role: "user", timestamp: Date.now()}],
    systemPrompt: sessionTitleSystemPrompt,
  };
}

function titleFromResponse(response: AssistantMessage): string {
  const title = response.content
    .filter((part): part is {type: "text"; text: string} => part.type === "text")
    .map((part) => part.text)
    .join("")
    .trim()
    .replace(/^['"]+|['"]+$/g, "")
    .replace(/[.!?]+$/g, "")
    .trim();

  if (title.length === 0) {
    throw new Error("Failed to generate session title.");
  }

  return title;
}

export async function generateSessionTitle(
  models: Pick<Models, "completeSimple">,
  input: {readonly contentParts: readonly UserMessageContentPart[]; readonly model: PiModel}
): Promise<string> {
  const response = await models.completeSimple(input.model, sessionTitleContext(input), {maxTokens: sessionTitleMaxTokens});
  return titleFromResponse(response);
}
