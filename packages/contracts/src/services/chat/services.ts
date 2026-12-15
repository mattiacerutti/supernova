import {method, nul, remote, str} from "@earendil-works/chord";
import type {Errors} from "@supernova/contracts/lib/errors";
import {json, sessionHost} from "@supernova/contracts/lib/protocol";
import type {Granted} from "@supernova/contracts/lib/ticks";
import type {LoadHistoryResult} from "@supernova/contracts/services/chat/procedures";
import {CheckpointNavigationError} from "@supernova/contracts/services/chat/procedures";
import {
  CompactSessionPayload,
  ForkSeed,
  ForkSeedPayload,
  LoadHistoryPayload,
  RedoCheckpointPayload,
  RevertToMessagePayload,
  SendCancelledError,
  SendMessagePayload,
  UndoCheckpointPayload,
} from "@supernova/contracts/services/chat/procedures";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";

export const ChatService = remote("supernova.service.chat", {
  version: 11,
  params: {sessionId: str()},
  hostAddress: sessionHost,
  state: {
    document: json<ChatDocument>(),
  },
  methods: {
    sendMessage: method(SendMessagePayload, nul()),
    abort: method(undefined, nul()),
    /** Stop before the server releases the host: also waits for a restore, which Stop can't interrupt. */
    stopForRelease: method(undefined, nul()),
    loadHistory: method(LoadHistoryPayload, json<LoadHistoryResult>()),
    compact: method(CompactSessionPayload, nul()),
    undoCheckpoint: method(UndoCheckpointPayload, nul()),
    redoCheckpoint: method(RedoCheckpointPayload, nul()),
    revertToMessage: method(RevertToMessagePayload, nul()),
    forkSeed: method(ForkSeedPayload, json<ForkSeed>()),
    seed: method(ForkSeed, nul()),
    reload: method(undefined, nul()),
  },
  ticks: {
    owner: {gives: ["document", "loadHistory", "compact", "undoCheckpoint", "redoCheckpoint", "revertToMessage"]},
    server: {gives: ["abort", "stopForRelease", "forkSeed", "seed", "reload"]},
  },
});

export const ChatErrors = {
  sendMessage: SendCancelledError,
  undoCheckpoint: CheckpointNavigationError,
  redoCheckpoint: CheckpointNavigationError,
  revertToMessage: CheckpointNavigationError,
} satisfies Errors<typeof ChatService>;

export type ChatOwner = Granted<typeof ChatService, "owner">;
export type ChatServer = Granted<typeof ChatService, "server">;
