import type {BashToolInput, ImageProcessor, ReadToolInput} from "@earendil-works/pi-durable/tools";
import {createBashTool, createEditTool, createReadTool, createWriteTool} from "@earendil-works/pi-durable/tools";
import {userProcessEnv} from "@supernova/engine/lib/user-process-env";
import type {Settings} from "@supernova/engine/features/settings/contract";
import type {PromptedTool, ToolPrompt} from "@supernova/engine/features/chat/tools/prompted-tool";

const READ_PROMPT: ToolPrompt = {snippet: "Read file contents", guidelines: ["Use read to examine files instead of cat or sed."]};
const BASH_PROMPT: ToolPrompt = {snippet: "Execute bash commands (ls, grep, find, etc.)", guidelines: []};
const EDIT_PROMPT: ToolPrompt = {
  snippet: "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
  guidelines: [
    "Use edit for targeted changes. Batch changes to one file in a single call.",
    "Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
  ],
};
const WRITE_PROMPT: ToolPrompt = {snippet: "Create or overwrite files", guidelines: ["Use write only for new files or complete rewrites."]};

export function createCodingTools(input: {readonly settings: () => Settings; readonly images: ImageProcessor | undefined}): PromptedTool[] {
  return [
    {
      ...createReadTool(input.images ? {images: input.images} : undefined),
      subject: ({path, offset, limit}: ReadToolInput) => ({path, ...(offset === undefined ? {} : {offset}), ...(limit === undefined ? {} : {limit})}),
      prompt: READ_PROMPT,
    },
    {
      ...createBashTool({
        prepare: (execution) => {
          const prefix = input.settings().shellCommandPrefix;
          if (prefix) execution.command = `${prefix}\n${execution.command}`;
          // Durable's default inherits all of process.env; pass the filtered environment instead.
          execution.env = {...userProcessEnv(), ...execution.env};
          execution.inheritEnv = false;
        },
      }),
      subject: ({command}: BashToolInput) => ({command}),
      prompt: BASH_PROMPT,
    },
    {...createEditTool(), prompt: EDIT_PROMPT},
    {...createWriteTool(), prompt: WRITE_PROMPT},
  ];
}
