import {arr, int, lit, obj, type Static, union} from "@earendil-works/chord";
import {TaggedError} from "@supernova/contracts/lib/errors";
import {OutgoingMessage, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";

/** Busy sends use the conversation's current model. Only a correction targets a particular run. */
export const SendMessagePayload = union([
  OutgoingMessage,
  obj({contentParts: arr(UserMessageContentPart), whenBusy: lit("steer"), first: int({min: 1})}),
  obj({contentParts: arr(UserMessageContentPart), whenBusy: lit("followUp")}),
]);

export class SendCancelledError extends TaggedError("SendCancelledError") {
  public constructor() {
    super({message: "Session was cancelled."});
  }
}

export type SendMessagePayload = Static<typeof SendMessagePayload>;
