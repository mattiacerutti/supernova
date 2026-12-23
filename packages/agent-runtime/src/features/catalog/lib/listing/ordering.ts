import type {SessionRecord} from "@supernova/agent-runtime/features/catalog/contract";
// The old catalog's order, which the sidebar shows.
export function compareListed(a: SessionRecord, b: SessionRecord, sortAt: (record: SessionRecord) => string): number {
  return Number(b.pinned) - Number(a.pinned) || sortAt(b).localeCompare(sortAt(a)) || Buffer.compare(Buffer.from(b.id), Buffer.from(a.id));
}

export function compareRecent(a: SessionRecord, b: SessionRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || Buffer.compare(Buffer.from(b.id), Buffer.from(a.id));
}
