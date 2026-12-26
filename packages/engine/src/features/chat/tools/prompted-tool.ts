import type {Extension, ToolRegistration} from "@earendil-works/pi-durable";

export interface ToolPrompt {
  readonly snippet?: string;
  readonly guidelines: readonly string[];
}

/** Keep prompt text on the tool until Durable provides a field for it. */
export type PromptedTool = ToolRegistration & {readonly prompt?: ToolPrompt};

export type SessionExtension = Extension<PromptedTool>;
