import type {ImageContent} from "@earendil-works/pi-ai";
import type {SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {Resources} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
import {imageContentFromParts} from "@supernova/agent-runtime/features/chat/lib/user-message/content-parts";
import {buildPrompt} from "@supernova/agent-runtime/features/chat/lib/user-message/message-text";

export interface SendMessageContext {
  readonly contentParts: readonly UserMessageContentPart[];
  readonly images: readonly ImageContent[];
  readonly prompt: string;
}

export async function prepareSendMessageContext(input: SendMessagePayload, options: {projectPath: string; resources: Resources}): Promise<SendMessageContext> {
  // Strip base64 content: images are restored from the user message for display, other attachments are inlined.
  const contentParts = input.contentParts.map((part) => (part.type === "attachment" ? {...part, contentBase64: undefined} : part));

  const prompt = await buildPrompt({contentParts: input.contentParts, projectPath: options.projectPath, resources: options.resources});

  return {contentParts, images: imageContentFromParts(input.contentParts), prompt};
}
