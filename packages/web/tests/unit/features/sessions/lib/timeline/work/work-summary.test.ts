import type {ToolResultMessage} from "@supernova/contracts/services/chat/schemas";
import {describe, expect, it} from "vitest";
import {scriptCalls} from "@/features/sessions/lib/timeline/turns/script-calls";
import {hasToolDetails, readLineRange, toolView} from "@/features/sessions/lib/timeline/work/tool-details";
import {summarizeWork} from "@/features/sessions/lib/timeline/work/work-summary";
import type {SessionToolCall, SessionWorkEvent} from "@/features/sessions/types/session-turn";

function result(name: string, input: {readonly details?: ToolResultMessage["details"]; readonly isError?: boolean; readonly text?: string} = {}): ToolResultMessage {
  return {
    content: [{text: input.text ?? "", type: "text"}],
    details: input.details,
    isError: input.isError ?? false,
    role: "toolResult",
    timestamp: 0,
    toolCallId: "call",
    toolName: name,
  };
}

function call(name: string, args: Record<string, unknown>, status: SessionToolCall["status"], details?: ToolResultMessage["details"]): SessionToolCall {
  const finished = status === "pending" ? undefined : result(name, {details, isError: status === "error", text: status === "error" ? "boom" : ""});
  return {arguments: args, callId: "call", name, output: undefined, result: finished, status};
}

function event(id: string, tool: SessionToolCall): SessionWorkEvent {
  return {id, timestamp: "2026-01-01T00:00:00.000Z", tool, type: "tool"};
}

function command(id: string): SessionWorkEvent {
  return event(id, call("bash", {command: "ls"}, "completed"));
}

function edit(id: string, path: string): SessionWorkEvent {
  return event(id, call("edit", {edits: [], path}, "completed", {patch: ""}));
}

describe("summarizeWork", () => {
  it("counts commands and distinct edited files", () => {
    expect(summarizeWork([command("1"), command("2"), command("3"), edit("4", "a.ts"), edit("5", "b.ts")])).toBe("Ran 3 commands · edited 2 files");
    expect(summarizeWork([edit("1", "a.ts"), edit("2", "a.ts")])).toBe("Edited 1 file");
  });
});

describe("saved script calls", () => {
  it("does not carry a requested line range into a read whose final subject has none", () => {
    const read = call("read", {path: "notes.txt", offset: 10, limit: 5}, "completed");
    expect(toolView({...read, subject: {path: "notes.txt"}})).toMatchObject({path: "notes.txt", offset: undefined, limit: undefined});
  });

  it("prefers the final target and keeps older previews usable without a subject", () => {
    const calls: NonNullable<ToolResultMessage["details"]>[] = [
      {id: 1, name: "write", status: "ok", args: '{"path":"requested.ts"}', subject: {path: "actual.ts"}},
      {id: 2, name: "edit", status: "ok", args: '{"path":"actual.ts"}'},
      {id: 3, name: "bash", status: "ok", args: '{"command":"echo ...'},
    ];
    const saved = scriptCalls(result("codemode", {details: {calls}}))!;
    expect(summarizeWork([event("1", {...call("codemode", {}, "completed"), calls: saved})])).toBe("Ran 1 command · edited 1 file");
    expect(toolView(saved[0]!)).toMatchObject({path: "actual.ts"});
    expect(saved[0]?.arguments).toEqual({path: "requested.ts"});
    expect(saved[2]?.preview).toBe('{"command":"echo ...');
  });
});

describe("file read rows", () => {
  it("only expands a read for truncation or errors", () => {
    const ranged = {limit: 50, offset: 120, path: "src/a.ts"};
    expect(hasToolDetails(call("read", ranged, "completed"))).toBe(false);
    expect(hasToolDetails(call("read", {path: "src/a.ts"}, "pending"))).toBe(false);
    expect(hasToolDetails(call("read", ranged, "completed", {truncation: {truncated: true}}))).toBe(true);
    expect(hasToolDetails(call("read", {path: "src/a.ts"}, "error"))).toBe(true);
  });

  it("formats a partial read's line range", () => {
    expect(readLineRange({limit: 50, offset: 120})).toBe("L120–169");
    expect(readLineRange({limit: 50})).toBe("L1–50");
    expect(readLineRange({offset: 120})).toBe("L120+");
    expect(readLineRange({})).toBeUndefined();
  });
});
