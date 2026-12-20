import type {Context} from "@earendil-works/chord/context";
import {awaitWithContext} from "@earendil-works/chord/context";
import {copyJson} from "@earendil-works/chord/json";
import type {ImageContent, Models} from "@earendil-works/pi-ai";
import type {UserInput} from "@earendil-works/pi-durable";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import type {OutgoingMessage, UserMessageAttachmentPart, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {Prompt} from "@supernova/engine/features/workspace/contract";
import {authorizedModel} from "@supernova/engine/features/chat/lib/model-selection";
import {prepareImages} from "@supernova/engine/features/chat/lib/user-message/images";
import {messageText} from "@supernova/engine/features/chat/lib/user-message/text";

export interface MessagePreparation {
  readonly prompt: Prompt;
  readonly models: Models;
  readonly images: ImageProcessor | undefined;
  readonly settings: () => {readonly imageAutoResize: boolean};
}

function imagesOf(contentParts: readonly UserMessageContentPart[]): ImageContent[] {
  return contentParts
    .filter((part): part is UserMessageAttachmentPart => part.type === "attachment" && part.kind === "image" && Boolean(part.contentBase64))
    .map((part) => ({data: part.contentBase64 ?? "", mimeType: part.mime, type: "image"}));
}

export async function prepareMessage(deps: MessagePreparation, input: OutgoingMessage, context: Context) {
  const model = await authorizedModel(deps.models, input.modelReference, context);
  if (!model.input.includes("image") && input.contentParts.some((part) => part.type === "attachment" && part.kind === "image")) throw new Error("This model cannot accept images.");

  const prompt = await awaitWithContext(messageText(input.contentParts, deps.prompt), context);
  // Images are shown from the entry's content, other attachments are in the text.
  const contentParts = input.contentParts.map((part) => (part.type === "attachment" ? {...part, contentBase64: undefined} : part));
  const {images, hints} = await awaitWithContext(
    prepareImages(imagesOf(input.contentParts), {
      autoResize: deps.settings().imageAutoResize,
      model: model as never,
      processor: deps.images,
    }),
    context
  );

  const text = hints.length > 0 ? `${prompt}\n\n${hints.join("\n")}` : prompt;
  const content: UserInput = images.length > 0 ? [{type: "text", text}, ...images] : text;

  return {model, content, data: {contentParts: copyJson(contentParts, {omitUndefinedProperties: true})}};
}
