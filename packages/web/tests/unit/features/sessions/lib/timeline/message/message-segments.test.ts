import {describe, expect, it} from "vitest";
import {segmentStreamingMessage} from "@/features/sessions/lib/timeline/message/message-segments";

describe("segmentStreamingMessage", () => {
  it("renders only complete paragraphs as markdown while a trailing paragraph is still streaming", () => {
    expect(segmentStreamingMessage("First paragraph.\n\nSecond paragraph is still changing")).toEqual([
      {mode: "markdown", text: "First paragraph.\n\n"},
      {mode: "text", text: "Second paragraph is still changing"},
    ]);
  });

  it("keeps an unfinished fenced block as text and leaves the stable prelude as markdown", () => {
    expect(segmentStreamingMessage("Intro paragraph.\n\n```ts\nconst value = 1;")).toEqual([
      {mode: "markdown", text: "Intro paragraph.\n\n"},
      {mode: "text", text: "```ts\nconst value = 1;"},
    ]);
  });

  it.each(["```", "~~~"])("keeps blank lines inside a %s block when the fence closes and prose resumes", (marker) => {
    const block = `${marker}ts\nconst first = 1;\n\nconst last = 2;\n${marker}`;
    expect(segmentStreamingMessage(block)).toEqual([{mode: "markdown", text: block}]);
    expect(segmentStreamingMessage(`${block}\nMore`)).toEqual([
      {mode: "markdown", text: `${block}\n`},
      {mode: "text", text: "More"},
    ]);
  });

  it("keeps fence-like lines with trailing text inside an open block", () => {
    const block = "~~~md\n~~~ts\n\nconst value = 1;";
    expect(segmentStreamingMessage(block)).toEqual([{mode: "text", text: block}]);
  });

  it("does not mistake an inline code span for an opening fence", () => {
    expect(segmentStreamingMessage("```code``` here\n\nMore")).toEqual([
      {mode: "markdown", text: "```code``` here\n\n"},
      {mode: "text", text: "More"},
    ]);
  });

  it("does not close a longer fence with a shorter nested marker", () => {
    expect(segmentStreamingMessage("````markdown\n```ts\nconst value = 1;\n```\nstill inside the outer fence")).toEqual([
      {mode: "text", text: "````markdown\n```ts\nconst value = 1;\n```\nstill inside the outer fence"},
    ]);
  });
});
