import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import type {ChatOwner} from "@/runtime/client";
import {showToast} from "@/lib/toast";

export async function selectModel(chat: ChatOwner, reference: ModelReference) {
  try {
    await chat.selectModel(reference, BACKGROUND_CONTEXT);
    return true;
  } catch (error) {
    showToast("Unable to change model", error instanceof Error ? error.message : "The model could not be changed.", {type: "error"});
    return false;
  }
}
