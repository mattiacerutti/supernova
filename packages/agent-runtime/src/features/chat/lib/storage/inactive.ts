import {lstat} from "node:fs/promises";
import {join} from "node:path";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {Models} from "@earendil-works/pi-ai";
import {createRegistry, Harness} from "@earendil-works/pi-durable";
import type {ChatEntries} from "@supernova/contracts/services/chat/schemas";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import {getConversationView, getState} from "@supernova/agent-runtime/features/chat/lib/storage/reads";
import {historyPage, withoutSystemEntries} from "@supernova/agent-runtime/features/chat/lib/transcript/history-pages";
import {Transcript} from "@supernova/agent-runtime/features/chat/natives/transcript";
import {durableStorage, openHostStore, STORE_FILE} from "@supernova/agent-runtime/lib/chord/store";

/** Never start extensions or resume interrupted work just to inspect a closed chat. */
async function inspect<T>(directory: string, models: Models, read: (harness: Harness) => Promise<T>): Promise<T> {
  if (!(await lstat(directory)).isDirectory() || !(await lstat(join(directory, STORE_FILE))).isFile()) throw new Error("Invalid session store.");
  const store = await openHostStore(directory, context);
  try {
    const harness = await Harness.open(await durableStorage(store, context), {models, registry: createRegistry(), readOnly: true}, context);
    try {
      return await read(harness);
    } finally {
      await harness.close(context);
    }
  } finally {
    await store.close(context);
  }
}

export function inactiveBusy(directory: string, models: Models): Promise<boolean> {
  return inspect(directory, models, async (harness) => {
    const state = await getState(harness, context);
    const view = await getConversationView(harness, state.conversation, context);
    return sessionActivityOf(view.docs["pi.live"] ?? {}) !== "idle";
  });
}

export function archivedEntries(directory: string, models: Models, edge?: number): Promise<ChatEntries> {
  return inspect(directory, models, async (harness) => {
    const transcript = new Transcript({harness, models});
    if (edge !== undefined) return transcript.loadHistory({side: "entries", edge}, context);
    const frame = await transcript.currentFrame(context);
    return historyPage({side: "entries", entries: withoutSystemEntries(frame.view.entries)});
  });
}
