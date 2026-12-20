import type {ToolResultMessage, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";

export interface SessionToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>> | undefined;
  readonly subject?: Readonly<Record<string, unknown>>;
  readonly status: "pending" | "completed" | "error" | "cancelled";
  readonly calls?: readonly ScriptCall[];
  readonly result: ToolResultMessage | undefined;
  readonly output: string | undefined;
}

export interface ScriptCall extends SessionToolCall {
  readonly preview?: string;
}

export interface SessionUserMessage {
  readonly placement?: string;
  readonly id: string;
  readonly contentParts: readonly UserMessageContentPart[];
  readonly timestamp: string;
}

interface SessionTurnEventBase {
  /** Stable within the turn: a streamed partial and the entry that replaces it share ids. */
  readonly id: string;
  readonly timestamp: string;
}

export interface SessionAssistantEvent extends SessionTurnEventBase {
  readonly type: "assistant";
  readonly content: string;
  readonly error?: string;
}

export interface SessionReasoningEvent extends SessionTurnEventBase {
  readonly type: "reasoning";
  readonly content: string;
}

export interface SessionWorkEvent extends SessionTurnEventBase {
  readonly type: "tool";
  readonly durationMs?: number;
  readonly tool: SessionToolCall;
}

export interface SessionCompactionEvent extends SessionTurnEventBase {
  readonly type: "compaction";
  readonly status: "pending" | "completed";
  readonly summary?: string;
}

export interface SessionSteerEvent extends SessionTurnEventBase {
  readonly type: "steer";
  readonly message: SessionUserMessage;
}

export type SessionTurnEvent = SessionSteerEvent | SessionAssistantEvent | SessionCompactionEvent | SessionReasoningEvent | SessionWorkEvent;

export interface SessionTurn {
  readonly id: string;
  readonly status: "completed" | "error" | "streaming";
  readonly userMessage: SessionUserMessage;
  /** Earlier prompts sharing the live answer. Once settled each is an independent turn. */
  readonly earlierPrompts?: readonly SessionUserMessage[];
  readonly events: readonly SessionTurnEvent[];
  readonly startedAt: string;
  readonly completedAt: string | undefined;
}
