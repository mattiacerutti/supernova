import type {ChordStore} from "@earendil-works/chord";
import {int, local} from "@earendil-works/chord";
import type {ImageProcessor} from "@earendil-works/pi-durable/tools";
import {json} from "@supernova/contracts/lib/protocol";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import type {SessionExtension} from "@supernova/engine/features/chat/tools/prompted-tool";
import type {SessionState} from "@supernova/engine/features/chat/persistence/state";
import type {Session} from "@supernova/engine/features/chat/natives/session";
import {nativeRegistry} from "@supernova/engine/lib/chord/natives";

export type {PromptedTool, SessionExtension} from "@supernova/engine/features/chat/tools/prompted-tool";

// The runtime lives with the host. A followed chat ends with its last reader.
export const SessionRuntime = local("supernova.session-runtime", {version: 1, params: {}, members: {sessionState: json<SessionState>()}});
export const SessionNative = nativeRegistry<Session>("supernova.native.session");
export const FollowedChat = local("supernova.followed-chat", {version: 1, params: {conversationId: int({min: 1})}, members: {view: json<ChatView>()}});

export interface ChatRuntime {
  readonly extensions: readonly SessionExtension[];
  /** `undefined` where Photon cannot load. */
  readonly images: ImageProcessor | undefined;
}

export const ChatRuntimeNative = nativeRegistry<ChatRuntime>("supernova.native.chat-runtime");

export const SessionStoreNative = nativeRegistry<ChordStore>("supernova.native.session-store");
