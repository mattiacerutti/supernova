import {obj, type Static, str} from "@earendil-works/chord";

export const RevertToMessagePayload = obj({turnId: str()});

export type RevertToMessagePayload = Static<typeof RevertToMessagePayload>;
