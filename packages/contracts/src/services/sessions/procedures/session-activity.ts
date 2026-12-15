import {lit, obj, oneOf, opt, type Static, str, union} from "@earendil-works/chord";
import type {ChatDocument, LiveState} from "@supernova/contracts/services/chat/schemas";

export const SessionSetupStep = oneOf("worktree");

export const SessionActivity = oneOf("idle", "running", "compacting");

/** `capturing` is required: without it a turn reads as idle while it takes its snapshots. */
export function sessionActivityOf(live: LiveState, capturing: ChatDocument["capturing"]): SessionActivity {
  if ((live.compactions ?? []).some((compaction) => compaction.blocking || compaction.trigger === "manual")) return "compacting";
  return live.run || capturing ? "running" : "idle";
}

const NoticeFields = {
  level: oneOf("warning", "error"),
  message: str(),
  extensionPath: opt(str()),
  extensionName: opt(str()),
};

export const SessionNotice = obj({...NoticeFields, id: str(), at: str()});

export const SessionReport = union([
  // A busy run carries its user entry's time; settlement carries its finish time. Initial idle has neither.
  obj({kind: lit("activity"), activity: SessionActivity, at: opt(str())}),
  obj({kind: lit("entries"), at: str()}),
  obj({kind: lit("notice"), notice: obj(NoticeFields)}),
  obj({kind: lit("title"), title: str()}),
]);

export type SessionReport = Static<typeof SessionReport>;
export type SessionNotice = Static<typeof SessionNotice>;
export type SessionActivity = Static<typeof SessionActivity>;
export type SessionSetupStep = Static<typeof SessionSetupStep>;
