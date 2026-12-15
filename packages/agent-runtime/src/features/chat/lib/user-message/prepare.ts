import type {Context} from "@earendil-works/chord/context";
import {awaitWithContext} from "@earendil-works/chord/context";
import {copyJson, type JsonRepresentation} from "@earendil-works/chord/json";
import type {Api, ImageContent, Model, Models, ModelThinkingLevel} from "@earendil-works/pi-ai";
import type {AgentChange, UserInput} from "@earendil-works/pi-durable";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import type {SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {UserEntryData, UserMessageAttachmentPart, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import type {Resources} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
import {prepareImages} from "@supernova/agent-runtime/features/chat/lib/user-message/images";
import {messageText} from "@supernova/agent-runtime/features/chat/lib/user-message/text";

export interface MessagePreparation {
  readonly cwd: string;
  readonly models: Models;
  readonly skills: Resources;
  readonly images: ImageProcessor | undefined;
  readonly settings: () => {readonly imageAutoResize: boolean};
  readonly onPlaced?: (model: Model<Api>, parts: readonly UserMessageContentPart[]) => void;
}

export type PreparedMessage = JsonRepresentation<{
  agent: Pick<AgentChange, "model" | "thinkingLevel">;
  content: UserInput;
  data: UserEntryData;
}>;

const PI_THINKING_LEVELS = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"] satisfies ModelThinkingLevel[]);

/** The full catalog, not the availability snapshot, which lags provider registration. */
export function selectedModel(models: Models, reference: ModelReference): Model<Api> {
  const model = models.getModel(reference.providerId, reference.id);
  if (!model) throw new Error("Selected model is not available.");
  return model;
}

export function agentFor(model: Model<Api>, thinkingLevel: string | undefined) {
  return {
    model: {provider: model.provider, modelId: model.id},
    thinkingLevel: thinkingLevel && PI_THINKING_LEVELS.has(thinkingLevel) ? (thinkingLevel as ModelThinkingLevel) : ("off" as const),
  };
}

function imagesOf(contentParts: readonly UserMessageContentPart[]): ImageContent[] {
  return contentParts
    .filter((part): part is UserMessageAttachmentPart => part.type === "attachment" && part.kind === "image" && Boolean(part.contentBase64))
    .map((part) => ({data: part.contentBase64 ?? "", mimeType: part.mime, type: "image"}));
}

export async function prepareMessage(deps: MessagePreparation, input: SendMessagePayload, turnIndex: number, context: Context) {
  const model = selectedModel(deps.models, input.modelReference);
  if (!(await awaitWithContext(deps.models.checkAuth(model.provider), context))) throw new Error(`No API key for ${model.provider}/${model.id}`);
  const prompt = await awaitWithContext(messageText({contentParts: input.contentParts, projectPath: deps.cwd, resources: deps.skills}), context);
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
  const message: PreparedMessage = {
    agent: agentFor(model, input.modelReference.thinkingLevel),
    content: images.length > 0 ? [{type: "text", text}, ...images] : text,
    data: copyJson({contentParts, turnIndex}, {omitUndefinedProperties: true}) as PreparedMessage["data"],
  };
  return {model, message};
}
