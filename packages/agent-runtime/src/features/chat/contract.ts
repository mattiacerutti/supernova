import type {ChordStore} from "@earendil-works/chord";
import {local} from "@earendil-works/chord";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import {json} from "@supernova/contracts/lib/protocol";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";
import type {Chat} from "@supernova/agent-runtime/features/chat/natives/chat";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export type {PromptedTool, SessionExtension} from "@supernova/agent-runtime/features/chat/tools/prompted-tool";

// The session host's one chat: it owns the session's running work, whoever holds `ChatService`.
export const ChatState = local("supernova.state.chat", {version: 1, params: {}, members: {document: json<ChatDocument>()}});
export const ChatNative = nativeRegistry<Chat>("supernova.native.chat");

export interface ChatRuntime {
  readonly extensions: readonly SessionExtension[];
  /** `undefined` where Photon cannot load. */
  readonly images: ImageProcessor | undefined;
}

export const ChatRuntimeNative = nativeRegistry<ChatRuntime>("supernova.native.chat-runtime");

export const SessionStoreNative = nativeRegistry<ChordStore>("supernova.native.session-store");
