import {bool, int, lit, nul, obj, oneOf, type Static, str, union} from "@earendil-works/chord";

export const RETENTION_DAYS = [1, 3, 7, 14, 30, 60, 90, 180, 365] as const;
const period = union([nul(), ...RETENTION_DAYS.map((days) => lit(days))]);
export const CleanupPolicy = obj({
  autoArchiveAfterDays: period,
  autoDeleteAfterDays: period,
  autoDeleteFrom: oneOf("archived", "unarchived"),
  autoDeleteWorktrees: bool(),
});
export const CleanupChange = obj({revision: int({min: 0}), policy: CleanupPolicy});
export const ConfirmCleanup = obj({token: str()});

export type CleanupPolicy = Static<typeof CleanupPolicy>;
export type CleanupChange = Static<typeof CleanupChange>;
export type ConfirmCleanup = Static<typeof ConfirmCleanup>;
export interface CleanupState extends CleanupChange {
  readonly report: string;
}
export interface CleanupPreview extends ConfirmCleanup {
  readonly archives: number;
  readonly deletions: number;
  readonly worktrees: number;
  readonly terminals: number;
  readonly destructive: boolean;
  readonly disabling: boolean;
}
