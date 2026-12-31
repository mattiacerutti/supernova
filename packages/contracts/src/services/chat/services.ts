import {int, method, nul, remote, str} from "@earendil-works/chord";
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
import type {ChatView} from "@supernova/contracts/services/chat/schemas";

export const ChatService = remote("supernova.service.chat", {
  version: 12,
  params: {sessionId: str(), conversationId: int({min: 1})},
  hostAddress: sessionHost,
  state: {
    view: json<ChatView>(),
  },
  methods: {
    send: method(SendMessagePayload, nul()),
    abort: method(undefined, nul()),
    history: method(LoadHistoryPayload, json<LoadHistoryResult>()),
    compact: method(CompactSessionPayload, nul()),
    undo: method(undefined, nul()),
    redo: method(undefined, nul()),
    revert: method(RevertToMessagePayload, nul()),
  },
  ticks: {
    owner: {gives: ["view", "history", "compact", "undo", "redo", "revert"]},
    server: {gives: []},
  },
});

export const SessionService = remote("supernova.service.session", {
  version: 1,
  params: {sessionId: str()},
  hostAddress: sessionHost,
  methods: {
    history: method(HistoryUntilPayload, json<ForkHistory>()),
    seed: method(ForkHistory, nul()),
    reloadExtensions: method(undefined, nul()),
  },
});

export const ChatErrors = {
  send: SendCancelledError,
} satisfies Errors<typeof ChatService>;

export type ChatOwner = Granted<typeof ChatService, "owner">;
export type ChatServer = Granted<typeof ChatService, "server">;
