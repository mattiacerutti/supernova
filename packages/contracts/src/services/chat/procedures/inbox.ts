import {arr, int, obj, type Static} from "@earendil-works/chord";
import {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";

const id = int({min: 1});
const target = {id, revision: int({min: 0})};

export const PendingMessageTarget = obj(target);
export const EditMessagePayload = obj({...target, contentParts: arr(UserMessageContentPart)});
export const ReorderQueuePayload = obj({before: arr(id), after: arr(id)});

export type PendingMessageTarget = Static<typeof PendingMessageTarget>;
export type EditMessagePayload = Static<typeof EditMessagePayload>;
export type ReorderQueuePayload = Static<typeof ReorderQueuePayload>;
