import {bool, int, obj, opt, type Static, str} from "@earendil-works/chord";
import {SessionWorktree} from "./worktree";

export const SessionSummary = obj({
  projectPath: str(),
  conversation: int({min: 1}),
  id: str(),
  forked: bool(),
  title: str(),
  updatedAt: str(),
  worktree: opt(SessionWorktree),
  pinned: bool(),
});

export type SessionSummary = Static<typeof SessionSummary>;
