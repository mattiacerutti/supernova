import {arr, obj, type Static} from "@earendil-works/chord";
import {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import {UserMessageContentPart} from "./user-message";

export const OutgoingMessage = obj({
  contentParts: arr(UserMessageContentPart),
  modelReference: ModelReference,
});

export type OutgoingMessage = Static<typeof OutgoingMessage>;
