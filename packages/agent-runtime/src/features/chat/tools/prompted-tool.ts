import type {Extension, ToolRegistration} from "@earendil-works/pi-durable";

export interface ToolPrompt {
  readonly snippet?: string;
  readonly guidelines: readonly string[];
}

/**
 * The engine has no field for how the prompt describes a tool, so the text rides on the tool. Use the engine's if it
 * adds one.
 */
export type PromptedTool = ToolRegistration & {readonly prompt: ToolPrompt};

export type SessionExtension = Extension<PromptedTool>;
