import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";

export function toSessionSummary(record: SessionRecord): SessionSummary {
  return {
    id: record.id,
    conversation: record.conversation,
    forked: record.forkedFrom !== undefined,
    title: record.title ?? "Untitled session",
    updatedAt: record.updatedAt,
    ...(record.worktree ? {worktree: record.worktree} : {}),
    pinned: record.pinned,
    projectPath: record.projectPath,
  };
}
