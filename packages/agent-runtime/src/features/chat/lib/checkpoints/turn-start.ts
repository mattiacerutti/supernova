import type {Context} from "@earendil-works/chord/context";
import type {EntryId, HookApi, LiveState} from "@earendil-works/pi-durable";
import {defineExtension, GenerationTask, hook, LiveDoc} from "@earendil-works/pi-durable";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";

export interface TurnStart {
  readonly entryId: number;
  readonly captureCheckpoint: boolean;
}

export function createTurnStartExtension(capture: (turn: TurnStart, context: Context) => Promise<void>): SessionExtension {
  return defineExtension({
    name: "turn-start",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (_request, api, context) => {
          const turn = await turnStartOf(api, context);
          if (turn) await capture(turn, context);
          return undefined;
        },
      }),
    ],
  });
}

async function turnStartOf(api: HookApi, context: Context): Promise<TurnStart | undefined> {
  const first = ((await api.snapshot(LiveDoc, api.conversationId, context)) as LiveState | undefined)?.run?.first;
  if (first === undefined) return undefined;
  // A continuation's first entry may be pi-durable's own, which is not a turn.
  const data = userEntryData(await api.entry(first as EntryId, context));
  return data && {entryId: first, captureCheckpoint: data.captureCheckpoint !== false};
}
