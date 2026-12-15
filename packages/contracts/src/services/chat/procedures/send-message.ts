import type {Static} from "@earendil-works/chord";
import {TaggedError} from "@supernova/contracts/lib/errors";
import {OutgoingMessage} from "@supernova/contracts/services/chat/schemas";

export const SendMessagePayload = OutgoingMessage;

export class SendCancelledError extends TaggedError("SendCancelledError") {
  public constructor() {
    super({message: "Session was cancelled."});
  }
}

export type SendMessagePayload = Static<typeof SendMessagePayload>;
