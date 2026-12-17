import type {ChordStore} from "@earendil-works/chord";
import {local} from "@earendil-works/chord";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import {json} from "@supernova/contracts/lib/protocol";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import type {Resources} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
import type {Chat} from "@supernova/agent-runtime/features/chat/natives/chat";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export {archivedEntries, inactiveBusy} from "@supernova/agent-runtime/features/chat/lib/storage/inactive";
export type {PromptedTool, SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
export type {Resources, Skill} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";
export type {CheckpointStore} from "@supernova/agent-runtime/features/chat/natives/checkpoint-store";

// The session host's one chat: it owns the session's running work, whoever holds `ChatService`.
export const ChatState = local("supernova.state.chat", {version: 1, params: {}, members: {document: json<ChatDocument>()}});
export const ChatNative = nativeRegistry<Chat>("supernova.native.chat");

/** Shared by every session's host: the checkpoint store's project locks hold only when shared. */
export interface ChatRuntime {
  readonly checkpointStore: CheckpointStore;
  readonly resources: Resources;
  readonly extensions: readonly SessionExtension[];
  /** `undefined` where Photon cannot load. */
  readonly images: ImageProcessor | undefined;
}

export const ChatRuntimeNative = nativeRegistry<ChatRuntime>("supernova.native.chat-runtime");

export const SessionStoreNative = nativeRegistry<ChordStore>("supernova.native.session-store");
