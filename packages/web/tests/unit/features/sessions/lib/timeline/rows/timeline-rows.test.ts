import {describe, expect, it} from "vitest";
import {sessionView} from "@/features/sessions/lib/session-view";
import {buildCommittedTimelineItems, buildLiveTimelineItems} from "@/features/sessions/lib/timeline/rows/build-session-timeline";
import {buildTimelineRowKeys, buildTimelineRows, gapBelow, rowSpacing, withForkDivider} from "@/features/sessions/lib/timeline/rows/timeline-rows";
import {assistantEntry, runningLive, sessionDocument, toolCall, toolResultEntry, transcript, userEntry} from "@tests/support/session";

const EARLIER_TURNS = 3;

function timeline(live: boolean) {
  const entries = transcript([
    userEntry("First"),
    assistantEntry([{thinking: "Look first.", type: "thinking"}, toolCall("call-1", "bash", {command: "ls"})]),
    toolResultEntry("call-1", "bash", "README.md"),
    assistantEntry("One"),
    userEntry("Second"),
  ]);
  const session = live ? sessionDocument({entries, live: runningLive({first: entries[4]!.id, partial: [{text: "Streaming", type: "text"}]})}) : sessionDocument({entries});
  const view = sessionView({entry: undefined, record: undefined, session});
  return {history: buildCommittedTimelineItems(view.turns), live: buildLiveTimelineItems({live, liveTurn: view.liveTurn ?? null})};
}

describe("timeline row keys", () => {
  it("keeps a shared answer and the next turn keyed when the rest of a batch loads", () => {
    const group = Array.from({length: 23}, (_, index) => transcript([userEntry(`Correction ${index}`)], {firstId: index + 1})[0]!);
    const ends = transcript([assistantEntry("Together"), userEntry("Next"), assistantEntry("Done")], {firstId: 24});

    const keys = (skip: number, streaming: boolean) => {
      const entries = group.slice(skip);
      const session = streaming ? sessionDocument({entries, live: runningLive({first: 1})}) : sessionDocument({entries: [...entries, ...ends]});
      const {turns, liveTurn} = sessionView({entry: undefined, record: undefined, session});
      const rows = [...buildCommittedTimelineItems(turns), ...buildLiveTimelineItems({live: streaming, liveTurn: liveTurn ?? null})];

      expect(rows[0]).toMatchObject({type: "user", turnId: "23"});
      expect(rows[0]?.type === "user" && rows[0].earlier).toHaveLength(22 - skip);

      return buildTimelineRowKeys(rows, skip);
    };

    expect(keys(3, true)).toEqual(["turn:22:user"]);
    expect(keys(3, false)).toEqual(keys(0, false));
    expect(keys(0, false)[2]).toBe("turn:23:user");
  });

  // The timeline keys loaded history once and the rows after it on every render, continuing from the history's turns.
  it.each([
    {name: "a streaming turn", live: true, streamError: null},
    {name: "a streaming turn that failed", live: true, streamError: "Failed"},
    {name: "a failure after the last settled turn", live: false, streamError: "Failed"},
  ])("keys the rows after the history as one pass would: $name", ({live, streamError}) => {
    const {history, live: liveItems} = timeline(live);
    const rows = buildTimelineRows({items: history, liveItems, streamError});
    const historyTurns = history.filter((item) => item.type === "user").length;

    const continued = [...buildTimelineRowKeys(history, EARLIER_TURNS), ...buildTimelineRowKeys(rows.slice(history.length), EARLIER_TURNS + historyTurns)];

    expect(rows.length).toBeGreaterThan(history.length);
    expect(continued).toEqual(buildTimelineRowKeys(rows, EARLIER_TURNS));
  });
});

describe("the fork divider", () => {
  const layout = (rows: readonly {readonly type: string; readonly turnId: string}[], turnIds: readonly string[]) =>
    rows.map((row) => (row.type === "fork-divider" ? "|" : String(turnIds.indexOf(row.turnId)))).filter((label, index, labels) => label !== labels[index - 1]);

  it.each([
    {name: "follows the last copied turn's rows, before the fork's own", live: false},
    {name: "precedes a live turn when the fork has none of its own yet", live: true},
  ])("$name", ({live}) => {
    const {history, live: liveItems} = timeline(live);
    const turnIds = [...new Set([...history, ...liveItems].map((item) => item.turnId))];
    const rows = buildTimelineRows({items: withForkDivider(history, turnIds[0]), liveItems, streamError: null});

    expect(layout(rows, turnIds)).toEqual(["0", "|", "1"]);
  });

  it("is left out while the copied turns are not loaded", () => {
    const {history} = timeline(false);

    expect(withForkDivider(history, "not-loaded")).toBe(history);
  });

  it("keys the rows around it as they were keyed without it", () => {
    const {history} = timeline(false);
    const withDivider = buildTimelineRowKeys(withForkDivider(history, history[0]!.turnId), EARLIER_TURNS);

    expect(withDivider.filter((key) => !key.includes("fork-divider"))).toEqual(buildTimelineRowKeys(history, EARLIER_TURNS));
  });
});

describe("the space between rows", () => {
  it("is the same whichever of two rows draws it, and none after the last", () => {
    const {history, live: liveItems} = timeline(true);
    const rows = buildTimelineRows({items: history, liveItems, streamError: "Failed"});
    const gaps = rows.map((row, index) => {
      const next = rows[index + 1];
      return gapBelow(rowSpacing(row), next && rowSpacing(next));
    });

    // First prompt | its folded steps and reply | second prompt | the live reply | the error.
    expect(rows.map((row) => row.type)).toEqual(["user", "turn-work", "assistant", "user", "assistant", "stream-error"]);
    expect(gaps).toEqual(["apart", "close", "apart", "apart", "close", undefined]);
  });
});
