import {defineDocument, int, obj, str} from "@earendil-works/chord";
import {CleanupPolicy} from "@supernova/contracts/services/sessions/procedures";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";

export const CleanupDocument = defineDocument("cleanup", {
  version: 1,
  schema: obj({revision: int({min: 0}), policy: CleanupPolicy, report: str()}),
  initial: () => ({revision: 0, policy: {autoArchiveAfterDays: null, autoDeleteAfterDays: null, autoDeleteFrom: "archived" as const, autoDeleteWorktrees: false}, report: ""}),
  persist: true,
  checkpointWhen: () => true,
});

export function cleanupAction(record: SessionRecord, policy: CleanupPolicy, now: number): "archive" | "delete" | undefined {
  const {archivedAt, updatedAt, pinned, disposition} = record;
  if (archivedAt ? disposition !== "archive" : pinned) return;
  const elapsed = now - Date.parse(archivedAt ?? updatedAt);
  const due = (days: number | null) => days !== null && elapsed >= days * 86_400_000;
  if ((policy.autoDeleteFrom === "archived") === !!archivedAt && due(policy.autoDeleteAfterDays)) return "delete";
  if (!archivedAt && due(policy.autoArchiveAfterDays)) return "archive";
}
