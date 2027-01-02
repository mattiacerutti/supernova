import {workDuration} from "@/features/sessions/lib/timeline/work/work-timeline-items";
import type {SessionTimelineItem, SessionTimelineItems, SessionWorkEvent} from "@/features/sessions/types/session-timeline-item";
import type {SessionTurn} from "@/features/sessions/types/session-turn";

interface BuildSessionTimelineInput {
  readonly live: boolean;
  readonly liveTurn: SessionTurn | null;
  readonly turns: readonly SessionTurn[];
}

function turnToTimelineItems(turn: SessionTurn, live: boolean): SessionTimelineItem[] {
  const items: SessionTimelineItem[] = [];

  let workEvents: SessionWorkEvent[] = [];
  let workIndex = 0;

  const flushWork = (workLive: boolean, completedAt?: string): void => {
    if (workEvents.length === 0) return;

    items.push({
      durationMs: workDuration(workEvents, completedAt),
      events: workEvents,
      final: false,
      id: `work:${turn.id}:${workIndex}`,
      live: workLive,
      turnId: turn.id,
      type: "work",
    });

    workIndex += 1;
    workEvents = [];
  };

  items.push({final: false, id: `user:${turn.userMessage.id}`, message: turn.userMessage, earlier: turn.earlierPrompts, turnId: turn.id, type: "user"});

  for (const [eventIndex, event] of turn.events.entries()) {
    if (event.type === "tool") {
      workEvents.push(event);
      continue;
    }

    const streaming = live && eventIndex === turn.events.length - 1;

    if (event.type === "steer") {
      flushWork(false, event.timestamp);
      items.push({type: "steer", id: `steer:${event.message.id}`, turnId: turn.id, message: event.message, final: false});
      continue;
    }

    if (event.type === "reasoning") {
      flushWork(false, event.timestamp);
      items.push({event, final: false, id: `reasoning:${event.id}`, live: streaming, turnId: turn.id, type: "reasoning"});
      continue;
    }

    if (event.type === "compaction") {
      flushWork(false, event.timestamp);
      if (event.status !== "completed") continue;

      const nextEvent = turn.events[eventIndex + 1];
      items.push({
        durationMs: workDuration([event], nextEvent?.timestamp ?? turn.completedAt),
        event,
        final: false,
        id: `compaction:${event.id}`,
        turnId: turn.id,
        type: "compaction",
      });
      continue;
    }

    flushWork(false, event.timestamp);
    items.push({event, final: false, id: `assistant:${event.id}`, live: streaming, turnId: turn.id, type: "assistant"});
  }

  flushWork(turn.status === "streaming" && live, turn.completedAt);

  // A compaction after the response, as /compact adds, follows the turn instead of ending it.
  const compactions = items.splice(items.findLastIndex((item) => item.type !== "compaction") + 1);
  return [...settleTurn(stackPrompts(items), turn, live), ...compactions];
}

/** A settled turn ending on a response folds its work behind "Worked for"; one ending on work stays flat. */
function settleTurn(items: SessionTimelineItem[], turn: SessionTurn, live: boolean): SessionTimelineItem[] {
  const last = items.at(-1);
  if (!last || last.type === "user") return items;
  const response = last.type === "assistant" && last.event.content.trim().length > 0;
  items[items.length - 1] = {...last, final: !live};
  if (live || !response || items.length <= 2) return items;

  const durationMs = Math.max(0, Date.parse(last.event.timestamp) - Date.parse(turn.startedAt));
  return [items[0]!, {durationMs, final: false, id: `turn-work:${turn.id}`, items: items.slice(1, -1), turnId: turn.id, type: "turn-work"}, items[items.length - 1]!];
}

export function buildSessionTimeline(input: BuildSessionTimelineInput): SessionTimelineItems {
  const {live, liveTurn, turns} = input;

  return {
    committedItems: buildCommittedTimelineItems(turns),
    liveItems: buildLiveTimelineItems({live, liveTurn}),
  };
}

function stackPrompts(items: SessionTimelineItem[]) {
  const rows: SessionTimelineItem[] = [];

  for (const item of items) {
    const previous = rows.at(-1);
    if ((item.type === "user" || item.type === "steer") && previous?.type === item.type && item.message.placement && previous.message.placement === item.message.placement) {
      rows[rows.length - 1] = {...item, earlier: [...(previous.earlier ?? []), previous.message]};
    } else rows.push(item);
  }

  return rows;
}

export function buildCommittedTimelineItems(turns: readonly SessionTurn[]): readonly SessionTimelineItem[] {
  return stackPrompts(turns.flatMap((turn) => turnToTimelineItems(turn, false)));
}

export function buildLiveTimelineItems(input: {readonly live: boolean; readonly liveTurn: SessionTurn | null}): readonly SessionTimelineItem[] {
  const {live, liveTurn} = input;
  return liveTurn ? turnToTimelineItems(liveTurn, live) : [];
}
