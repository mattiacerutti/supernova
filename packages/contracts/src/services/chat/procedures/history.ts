import {arr, obj, opt, type Static, str} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {EntryRecord} from "@supernova/contracts/services/chat/schemas";

export const ForkHistory = obj({
  entries: arr(json<EntryRecord>()),
  model: opt(obj({provider: str(), modelId: str(), thinkingLevel: str()})),
});

export const HistoryUntilPayload = obj({turnId: str()});

export type ForkHistory = Static<typeof ForkHistory>;
export type HistoryUntilPayload = Static<typeof HistoryUntilPayload>;
