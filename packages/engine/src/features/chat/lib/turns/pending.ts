import {copyJson} from "@earendil-works/chord/json";
import type {InboxItem, InboxState, JsonObject} from "@earendil-works/pi-durable";
import {STEER_ENTRY_KIND, USER_ENTRY_KIND, type PendingMessage, type UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";

/** Pi places only entry and content. Source bytes for editing stay on the pending item. */
export type PendingInput = Exclude<InboxItem, {mode: "write"}> & {entry: {kind: string; data: JsonObject}; revision?: number; attachments?: string[]};

export function isPendingInput(item: InboxItem): item is PendingInput {
  return item.mode !== "write" && (item.entry?.kind === USER_ENTRY_KIND || item.entry?.kind === STEER_ENTRY_KIND);
}

function deliveryOrder(items: readonly InboxItem[]) {
  const inputs = items.filter(isPendingInput);
  return [...inputs.filter((item) => item.mode === "steer"), ...inputs.filter((item) => item.mode === "followUp")];
}

/** Only prompts that will start a turn count towards the next page. Never renumber placed entries. */
export function indexPending(items: readonly InboxItem[], next: number, final: boolean) {
  for (const item of deliveryOrder(items)) {
    if (!final && item.mode === "steer") continue;

    if (item.entry.kind !== USER_ENTRY_KIND) item.entry = {kind: USER_ENTRY_KIND, data: item.entry.data};
    item.entry.data.turnIndex = next++;
  }
}

function parts(item: PendingInput) {
  return item.entry.data.contentParts as unknown as UserMessageContentPart[];
}

export function retainAttachments(item: PendingInput, content: readonly UserMessageContentPart[]) {
  const bytes = content.flatMap((part) => (part.type === "attachment" ? [part.contentBase64 ?? ""] : []));
  if (bytes.length) item.attachments = bytes;
  else delete item.attachments;
}

export function editableContent(item: PendingInput) {
  // The committed document draft expires on return from the transaction.
  const content = copyJson(parts(item)) as unknown as UserMessageContentPart[];
  let index = 0;

  return content.map((part) => (part.type === "attachment" ? {...part, contentBase64: item.attachments?.[index++] ?? ""} : part));
}

const previews = new WeakMap<InboxState, PendingMessage[]>();

export function pendingMessages(inbox: InboxState | undefined) {
  if (!inbox?.items.length) return [];

  let rows = previews.get(inbox);
  if (!rows) {
    rows = deliveryOrder(inbox.items).map((item) => ({
      id: item.id,
      mode: item.mode,
      revision: item.revision ?? 0,
      preview: parts(item)
        .map((part) => (part.type === "text" ? part.text : part.name))
        .join("")
        .trim()
        .slice(0, 240),
    }));

    previews.set(inbox, rows);
  }

  return rows;
}
