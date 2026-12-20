import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {ModelDetails, ModelReference} from "@supernova/contracts/services/providers/schemas";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import type {TextContent, ThinkingContent} from "@supernova/contracts/services/chat/schemas";
import type {EntryDraft} from "@tests/support/session";
import {assistantEntry, runningLive, sessionDocument, transcript, userEntry} from "@tests/support/session";

export const TIMELINE_PROJECT_PATH = "/tmp/supernova-timeline-e2e";
export const TIMELINE_PROJECT_NAME = "supernova-timeline-e2e";
export const TIMELINE_SESSION_ID = "timeline-session";
export const TIMELINE_SESSION_TITLE = "Timeline stress session";
export const OTHER_SESSION_ID = "other-session";
export const OTHER_SESSION_TITLE = "Second long session";
export const EMPTY_SESSION_ID = "empty-session";
export const EMPTY_SESSION_TITLE = "Empty session";
export const PAGED_SESSION_ID = "paged-session";
export const PAGED_SESSION_TITLE = "Paged session";
/** Turns of the paged session the client first receives; the rest load as pages of the same size. */
export const PAGED_SESSION_PAGE_TURNS = 6;

export const timelineModel = {
  id: "timeline-model",
  providerId: "timeline-provider",
  thinkingLevel: "high",
} satisfies ModelReference;

export const timelineModelDetails = {
  capabilities: {images: false, reasoning: true},
  id: timelineModel.id,
  name: "Timeline Test Model",
  providerId: timelineModel.providerId,
  providerName: "Timeline Test Provider",
  thinkingLevels: [{label: "High", value: "high"}],
} satisfies ModelDetails;

function timestamp(offsetMs: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0, offsetMs)).toISOString();
}

export interface TimelineSession {
  readonly record: SessionSummary;
  readonly session: ChatView;
}

function historySession(input: {readonly historyTurnCount: number; readonly id: string; readonly title: string}): TimelineSession {
  const drafts: EntryDraft[] = Array.from({length: input.historyTurnCount}, (_, index) => [
    userEntry(`User history ${index}. ${"Long prompt content. ".repeat(5)}`),
    assistantEntry(`Assistant history ${index}. ${"This deliberately makes the uncached transcript tall. ".repeat(6)}`),
  ]).flat();

  if (input.id === OTHER_SESSION_ID) {
    const byTaskId = runningLive().run!.taskId;
    for (const prompt of ["Keep the old URLs", "Add a rollback step", "Make it a checklist"]) drafts.push({...userEntry(prompt), byTaskId});
    drafts.push(assistantEntry("Here is the revised plan."));
  }

  const updatedAt = timestamp(input.historyTurnCount * 1_000);
  return {
    record: {id: input.id, conversation: 1, title: input.title, forked: false, pinned: false, projectPath: TIMELINE_PROJECT_PATH, updatedAt},
    session: sessionDocument({
      entries: transcript(drafts),
      agent: {model: {modelId: timelineModel.id, provider: timelineModel.providerId}, thinkingLevel: "high"},
      context: {contextWindow: 200_000, usedTokens: 20_000},
    }),
  };
}

export function createTimelineSessions(): Map<string, TimelineSession> {
  const sessions = [
    historySession({historyTurnCount: 28, id: TIMELINE_SESSION_ID, title: TIMELINE_SESSION_TITLE}),
    historySession({historyTurnCount: 24, id: OTHER_SESSION_ID, title: OTHER_SESSION_TITLE}),
    historySession({historyTurnCount: 0, id: EMPTY_SESSION_ID, title: EMPTY_SESSION_TITLE}),
    historySession({historyTurnCount: 24, id: PAGED_SESSION_ID, title: PAGED_SESSION_TITLE}),
  ];

  return new Map(sessions.map((session) => [session.record.id, session]));
}

export function timelineStreamLine(index: number): string {
  // Soft breaks flow together, so each sample needs enough prose to fill a row at the test viewport width.
  return `Stress stream line ${String(index).padStart(6, "0")} fills the viewport with enough text to keep the reader scrolling through the reply.`;
}

export function timelineStreamContent(input: {readonly lineCount: number; readonly reasoningBreaks?: readonly number[]}): (TextContent | ThinkingContent)[] {
  const {lineCount, reasoningBreaks = []} = input;
  const segmentStarts = [0, ...reasoningBreaks.filter((lineIndex) => lineIndex > 0 && lineIndex < lineCount)];
  const content: (TextContent | ThinkingContent)[] = [];

  segmentStarts.forEach((segmentStart, segmentIndex) => {
    const segmentEnd = segmentStarts[segmentIndex + 1] ?? lineCount;
    const lines = Array.from({length: segmentEnd - segmentStart}, (_, index) => timelineStreamLine(segmentStart + index + 1));
    if (reasoningBreaks.includes(segmentStart)) content.push({thinking: `Reasoning step ${segmentIndex} before continuing.`, type: "thinking"});
    content.push({text: lines.length > 0 ? ["Extreme-speed streamed response:", ...lines].join("\n") : "", type: "text"});
  });

  return content;
}
