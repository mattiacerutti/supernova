import {toolView} from "@/features/sessions/lib/timeline/work/tool-details";
import type {SessionToolCall} from "@/features/sessions/types/session-turn";
import type {SessionWorkEvent} from "@/features/sessions/types/session-timeline-item";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function summarizeWork(events: readonly SessionWorkEvent[]): string {
  let commands = 0;
  let reads = 0;
  let searches = 0;
  let fetches = 0;
  let scripts = 0;
  let subagents = 0;
  let other = 0;
  let failed = 0;
  const edited = new Set<string>();

  function count(tool: SessionToolCall, id: string): void {
    if (tool.status === "error") failed += 1;
    const view = toolView(tool);
    switch (view.kind) {
      case "subagent":
        subagents += 1;
        break;
      case "script":
        scripts += 1;
        break;
      case "command":
        commands += 1;
        break;
      case "file-edit":
      case "file-write":
        edited.add(view.path ?? `unknown:${id}`);
        break;
      case "file-read":
        reads += 1;
        break;
      case "file-find":
      case "file-list":
        searches += 1;
        break;
      case "web-fetch":
        fetches += 1;
        break;
      default:
        other += 1;
    }
  }

  for (const {id, tool} of events) {
    if (!tool.calls?.length) {
      count(tool, id);
      continue;
    }
    const before = failed;
    for (const call of tool.calls) count(call, `${id}:${call.callId}`);
    // A thrown script can fail independently of its calls. Don't count a propagated failure twice.
    if (tool.status === "error" && before === failed) failed += 1;
  }

  const segments: string[] = [];
  if (commands > 0) segments.push(`ran ${plural(commands, "command", "commands")}`);
  if (edited.size > 0) segments.push(`edited ${plural(edited.size, "file", "files")}`);
  if (reads > 0) segments.push(`read ${plural(reads, "file", "files")}`);
  if (searches > 0) segments.push(`searched ${plural(searches, "time", "times")}`);
  if (fetches > 0) segments.push(`fetched ${plural(fetches, "page", "pages")}`);
  if (subagents > 0) segments.push(`ran ${plural(subagents, "subagent", "subagents")}`);
  if (scripts > 0) segments.push(`ran ${plural(scripts, "script", "scripts")}`);
  if (other > 0) segments.push(`called ${plural(other, "tool", "tools")}`);
  if (segments.length === 0) segments.push(plural(events.length, "tool", "tools"));
  if (failed > 0) segments.push(`${failed} failed`);

  return capitalize(segments.join(" · "));
}
