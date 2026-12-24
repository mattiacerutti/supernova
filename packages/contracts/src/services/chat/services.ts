import {method, nul, remote, str} from "@earendil-works/chord";
import type {Errors} from "@supernova/contracts/lib/errors";
import {json, sessionHost} from "@supernova/contracts/lib/protocol";
import type {Granted} from "@supernova/contracts/lib/ticks";
import type {LoadHistoryResult} from "@supernova/contracts/services/chat/procedures";
import {
  CompactSessionPayload,
  ForkHistory,
  HistoryUntilPayload,
  LoadHistoryPayload,
  RevertToMessagePayload,
  SendCancelledError,
  SendMessagePayload,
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
    loadHistory: method(LoadHistoryPayload, json<LoadHistoryResult>()),
    compact: method(CompactSessionPayload, nul()),
    undo: method(undefined, nul()),
    redo: method(undefined, nul()),
    revertToMessage: method(RevertToMessagePayload, nul()),
    historyUntil: method(HistoryUntilPayload, json<ForkHistory>()),
    importHistory: method(ForkHistory, nul()),
    reloadExtensions: method(undefined, nul()),
  },
  ticks: {
    owner: {gives: ["document", "loadHistory", "compact", "undo", "redo", "revertToMessage"]},
    server: {gives: ["abort", "historyUntil", "importHistory", "reloadExtensions"]},
  },
});

export const ChatErrors = {
  sendMessage: SendCancelledError,
} satisfies Errors<typeof ChatService>;

export type ChatOwner = Granted<typeof ChatService, "owner">;
export type ChatServer = Granted<typeof ChatService, "server">;
