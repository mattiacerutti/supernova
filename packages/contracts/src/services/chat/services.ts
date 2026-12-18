import {method, nul, remote, str} from "@earendil-works/chord";
import {json, sessionHost} from "@supernova/contracts/lib/protocol";
import type {Granted} from "@supernova/contracts/lib/ticks";
import type {LoadHistoryResult} from "@supernova/contracts/services/chat/procedures";
import {CompactSessionPayload, ForkSeed, ForkSeedPayload, LoadHistoryPayload, RevertToMessagePayload, SendMessagePayload} from "@supernova/contracts/services/chat/procedures";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";

export const ChatService = remote("supernova.service.chat", {
  version: 10,
  params: {sessionId: str()},
  hostAddress: sessionHost,
  state: {
    document: json<ChatDocument>(),
  },
  methods: {
    sendMessage: method(SendMessagePayload, nul()),
    abort: method(undefined, nul()),
    loadHistory: method(LoadHistoryPayload, json<LoadHistoryResult>()),
    compact: method(CompactSessionPayload, nul()),
    undo: method(undefined, nul()),
    redo: method(undefined, nul()),
    revertToMessage: method(RevertToMessagePayload, nul()),
    forkSeed: method(ForkSeedPayload, json<ForkSeed>()),
    seed: method(ForkSeed, nul()),
    reload: method(undefined, nul()),
  },
  ticks: {
    owner: {gives: ["document", "loadHistory", "compact", "undo", "redo", "revertToMessage"]},
    server: {gives: ["forkSeed", "seed", "reload"]},
  },
});

export type ChatOwner = Granted<typeof ChatService, "owner">;
export type ChatServer = Granted<typeof ChatService, "server">;
