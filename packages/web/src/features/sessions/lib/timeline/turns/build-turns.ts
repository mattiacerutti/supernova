import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import {STEER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {
  AssistantMessage,
  EntryRecord,
  ImageContent,
  LiveState,
  ModelUserMessage,
  ChatEntry,
  ToolResultMessage,
  UserMessageContentPart,
} from "@supernova/contracts/services/chat/schemas";
import {liveScriptCalls, scriptCalls} from "@/features/sessions/lib/timeline/turns/script-calls";
import type {ScriptCall, SessionToolCall, SessionTurn, SessionTurnEvent, SessionUserMessage} from "@/features/sessions/types/session-turn";

/** pi-durable wraps compaction summaries for the model; the timeline shows the summary itself. */
const SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const SUMMARY_SUFFIX = "\n</summary>";

// Replicated entry arrays are immutable; streaming changes `live`, not the settled history.
const historyCache = new WeakMap<readonly ChatEntry[], {runStart: number | undefined; turns: SessionTurn[]; liveEntries: readonly ChatEntry[] | undefined}>();
// Keyed by the first settled entry, which keeps its identity while a run appends entries after it.
const settledCache = new WeakMap<ChatEntry, {settled: readonly ChatEntry[]; turns: SessionTurn[]}>();

function settledTurns(settled: readonly ChatEntry[]): SessionTurn[] {
  const first = settled[0];
  if (!first) return buildTurns({entries: settled});
  const known = settledCache.get(first);
  if (known && known.settled.length === settled.length && known.settled.every((entry, index) => entry === settled[index])) return known.turns;
  const turns = buildTurns({entries: settled});
  settledCache.set(first, {settled, turns});
  return turns;
}

function isoTimestamp(milliseconds: number | undefined): string {
  return new Date(milliseconds ?? 0).toISOString();
}

function textOf(content: ModelUserMessage["content"] | ToolResultMessage["content"]): string {
  if (typeof content === "string") return content;
  return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function compactionSummary(entry: EntryRecord): string {
  const message = entry.model?.[0];
  const text = message?.role === "user" ? textOf(message.content) : "";
  return text.startsWith(SUMMARY_PREFIX) && text.endsWith(SUMMARY_SUFFIX) ? text.slice(SUMMARY_PREFIX.length, -SUMMARY_SUFFIX.length) : text;
}

/** Authored image attachments are stored without payload; pi-ai's user message holds the images, in order. */
function withImages(contentParts: readonly UserMessageContentPart[], message: ModelUserMessage): readonly UserMessageContentPart[] {
  if (typeof message.content === "string") return contentParts;
  const images = message.content.filter((part): part is ImageContent => part.type === "image");
  let imageIndex = 0;
  return contentParts.map((part) => {
    if (part.type !== "attachment" || part.kind !== "image") return part;
    const image = images[imageIndex++];
    return image ? {...part, contentBase64: image.data} : part;
  });
}

function prompt(entry: ChatEntry, message: ModelUserMessage, parts: readonly UserMessageContentPart[]): SessionUserMessage {
  // Fork seeds copy messages but not the source conversation's task IDs.
  const placement = entry.byTaskId === undefined ? `time:${message.timestamp}` : `task:${entry.byTaskId}`;
  return {id: String(entry.id), contentParts: withImages(parts, message), timestamp: isoTimestamp(message.timestamp), placement};
}

class TurnDraft {
  private readonly events: SessionTurnEvent[] = [];
  private readonly toolIndexes = new Map<string, number>();
  private failed = false;

  public constructor(private readonly userMessage: SessionUserMessage) {}

  public addSteer(message: SessionUserMessage) {
    this.push({type: "steer", message, timestamp: message.timestamp});
  }

  public addAssistant(message: AssistantMessage, incompleteLastCall = false): void {
    const timestamp = isoTimestamp(message.timestamp);
    const error = message.stopReason === "aborted" ? undefined : message.errorMessage;
    const lastCall = incompleteLastCall ? message.content.findLastIndex((part) => part.type === "toolCall") : -1;
    for (const [index, part] of message.content.entries()) {
      if (part.type === "thinking" && part.thinking.length > 0) this.push({type: "reasoning", content: part.thinking, timestamp});
      if (part.type === "text" && part.text.length > 0) this.push({type: "assistant", content: part.text, timestamp});
      if (part.type === "toolCall") {
        const tool: SessionToolCall = {
          callId: part.id,
          name: part.name,
          arguments: index === lastCall ? undefined : part.arguments,
          status: "pending",
          result: undefined,
          output: undefined,
        };
        this.toolIndexes.set(part.id, this.events.length);
        this.push({type: "tool", timestamp, tool});
      }
    }
    if (error) {
      this.failed = true;
      this.push({type: "assistant", content: "", error, timestamp});
    }
  }

  public addToolResult(message: ToolResultMessage): void {
    const timestamp = isoTimestamp(message.timestamp);
    const status = message.isError ? "error" : "completed";
    if (message.isError) this.failed = true;
    const calls = scriptCalls(message);
    const index = this.toolIndexes.get(message.toolCallId);
    const call = index === undefined ? undefined : this.events[index];
    if (call?.type !== "tool") {
      this.push({type: "tool", timestamp, tool: {callId: message.toolCallId, name: message.toolName, arguments: undefined, status, calls, result: message, output: undefined}});
      return;
    }
    this.events[index!] = {...call, durationMs: Date.parse(timestamp) - Date.parse(call.timestamp), tool: {...call.tool, status, calls, result: message}};
  }

  public addToolOutput(callId: string, output: string | undefined, calls?: ScriptCall[]): void {
    const index = this.toolIndexes.get(callId);
    const call = index === undefined ? undefined : this.events[index];
    if (call?.type === "tool" && call.tool.status === "pending") this.events[index!] = {...call, tool: {...call.tool, output, calls}};
  }

  public addCompaction(timestamp: string, summary: string | undefined): void {
    this.push(summary === undefined ? {type: "compaction", status: "pending", timestamp} : {type: "compaction", status: "completed", summary, timestamp});
  }

  public toTurn(streaming: boolean): SessionTurn {
    return {
      id: this.userMessage.id,
      status: this.failed ? "error" : streaming ? "streaming" : "completed",
      userMessage: this.userMessage,
      events: [...this.events],
      startedAt: this.userMessage.timestamp,
      completedAt: this.events.at(-1)?.timestamp,
    };
  }

  private push(event: DistributiveOmit<SessionTurnEvent, "id">): void {
    this.events.push({...event, id: `${this.userMessage.id}:${this.events.length}`} as SessionTurnEvent);
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function addLive(draft: TurnDraft, live: LiveState): void {
  const nested = live.nestedTools?.length ? liveScriptCalls(live) : undefined;
  for (const slot of live.tools ?? []) {
    const calls = slot.name === "codemode" ? nested?.get(slot.callId) : undefined;
    if (slot.status === "running" && (slot.output !== undefined || calls)) draft.addToolOutput(slot.callId, slot.output, calls);
  }
  for (const compaction of live.compactions ?? []) {
    if (compaction.blocking || compaction.trigger === "manual") draft.addCompaction(new Date().toISOString(), undefined);
  }
  const partial = live.generation?.message as AssistantMessage | undefined;
  if (partial) draft.addAssistant(partial, true);
}

interface BuildTurnsInput {
  readonly entries: readonly ChatEntry[];
  readonly live?: LiveState;
}

export function buildTurns(input: BuildTurnsInput): SessionTurn[] {
  const {entries, live} = input;
  const result: SessionTurn[] = [];
  let current: TurnDraft | undefined;
  const pendingCompactions: EntryRecord[] = [];

  for (const entry of entries) {
    const message = entry.model?.[0];
    const user = userEntryData(entry);
    if (user && message?.role === "user") {
      if (current) result.push(current.toTurn(false));
      current = new TurnDraft(prompt(entry, message, user.contentParts));
      for (const compaction of pendingCompactions.splice(0)) current.addCompaction(isoTimestamp(compaction.model?.[0]?.timestamp), compactionSummary(compaction));
    } else if (entry.kind === STEER_ENTRY_KIND && message?.role === "user") {
      const {contentParts} = entry.data as unknown as Pick<SessionUserMessage, "contentParts">;
      current?.addSteer(prompt(entry, message, contentParts));
    } else if (entry.kind === "pi.compaction") {
      if (current) current.addCompaction(isoTimestamp(message?.timestamp), compactionSummary(entry));
      else pendingCompactions.push(entry);
    } else if (entry.kind === "pi.assistant" && message?.role === "assistant") {
      current?.addAssistant(message);
    } else if (entry.kind === "pi.tool-result" && message?.role === "toolResult") {
      current?.addToolResult(message);
    }
  }

  if (current && live) addLive(current, live);
  if (current) result.push(current.toTurn(live !== undefined));
  return result;
}

export function buildSessionTurns(session: Pick<ChatView, "entries" | "live">): {readonly turns: SessionTurn[]; readonly liveTurn: SessionTurn | undefined} {
  const {live} = session;
  const runStart = live.run?.first;
  const entries = session.entries.items;
  let history = historyCache.get(entries);
  if (!history || history.runStart !== runStart) {
    const start = runStart === undefined ? -1 : entries.findIndex((entry) => entry.id >= runStart);
    const settled = start === -1 ? entries : entries.slice(0, start);
    history = {runStart, turns: settledTurns(settled), liveEntries: start === -1 ? undefined : entries.slice(start)};
    historyCache.set(entries, history);
  }

  const active = history.liveEntries && buildTurns({entries: history.liveEntries, live});
  const last = active?.at(-1);
  if (!last || !active || active.length < 2) return {turns: history.turns, liveTurn: last};

  const earlierPrompts = active
    .slice(0, -1)
    .map((turn) => turn.userMessage)
    .filter((message) => message.placement === last.userMessage.placement);

  return {turns: history.turns, liveTurn: earlierPrompts.length ? {...last, earlierPrompts} : last};
}
