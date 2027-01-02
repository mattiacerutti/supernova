import {int, method, nul, remote, str} from "@earendil-works/chord";
import type {Errors} from "@supernova/contracts/lib/errors";
import {json, sessionHost} from "@supernova/contracts/lib/protocol";
import type {Granted} from "@supernova/contracts/lib/ticks";
import type {LoadHistoryResult} from "@supernova/contracts/services/chat/procedures";
import {
  CompactSessionPayload,
  EditMessagePayload,
  ForkHistory,
  HistoryUntilPayload,
  LoadHistoryPayload,
  PendingMessageTarget,
  ReorderQueuePayload,
  RevertToMessagePayload,
  SendCancelledError,
  SendMessagePayload,
} from "@supernova/contracts/services/chat/procedures";
import type {ChatView, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {ModelReference} from "@supernova/contracts/services/providers/schemas";

const conversation = {sessionId: str(), conversationId: int({min: 1})};

export const ChatService = remote("supernova.service.chat", {
  version: 13,
  params: conversation,
  hostAddress: sessionHost,
  state: {
    view: json<ChatView>(),
  },
  methods: {
    send: method(SendMessagePayload, nul()),
    abort: method(undefined, nul()),
    selectModel: method(ModelReference, nul()),
    history: method(LoadHistoryPayload, json<LoadHistoryResult>()),
    compact: method(CompactSessionPayload, nul()),
    undo: method(undefined, nul()),
    redo: method(undefined, nul()),
    revert: method(RevertToMessagePayload, nul()),
  },
  ticks: {
    owner: {gives: ["view", "selectModel", "history", "compact", "undo", "redo", "revert"]},
    server: {gives: []},
  },
});

export const InboxService = remote("supernova.service.inbox", {
  version: 1,
  params: conversation,
  hostAddress: sessionHost,
  methods: {
    read: method(PendingMessageTarget, json<UserMessageContentPart[]>()),
    edit: method(EditMessagePayload, nul()),
    remove: method(PendingMessageTarget, nul()),
    reorder: method(ReorderQueuePayload, nul()),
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
