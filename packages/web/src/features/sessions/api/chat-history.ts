import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {HistorySide} from "@supernova/contracts/services/chat/procedures";
import {useCallback, useSyncExternalStore} from "react";
import {useObject} from "@/runtime/hooks/use-object";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import {withHistoryPage, withKnownBranch} from "@/features/sessions/lib/history-merge";
import type {ChatOwner, RuntimeClient} from "@/runtime/client";
import type {OwnerOf} from "@/runtime/references";
import {follow, whenLive} from "@/runtime/references";

export interface ChatHistorySnapshot {
  readonly conversationId?: number;
  readonly document: ChatView | undefined;
  readonly loadError: string | undefined;
}

const EMPTY: ChatHistorySnapshot = {document: undefined, loadError: undefined};

// Sessions nothing uses keep their loaded pages, so going back finds them; past this many, the oldest drop them.
const KEPT_UNUSED = 4;

/** Keep the main timeline mounted through an address change. Only the new chat can extend its history. */
export class ChatHistory {
  private readonly listeners = new Set<() => void>();
  private users = 0;
  private target: number | undefined;
  private snapshot: ChatHistorySnapshot = EMPTY;

  public constructor(private readonly onUnused: (history: ChatHistory) => void) {}

  public get used(): boolean {
    return this.users > 0;
  }

  public readonly read = (): ChatHistorySnapshot => this.snapshot;

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return this.use(() => this.listeners.delete(listener));
  };

  public follow(conversationId: number, chat: OwnerOf<typeof ChatService>): () => void {
    this.target = conversationId;
    let following = true;
    whenLive(chat).catch((cause: unknown) => {
      if (following && this.target === conversationId) this.failed(cause);
    });
    const stop = follow(chat.view, (document) => {
      if (this.target === conversationId) this.set({conversationId, document: withKnownBranch(this.snapshot.document, document), loadError: undefined});
    });
    return this.use(() => {
      following = false;
      stop();
    });
  }

  // A session this client is creating has no chat to hold until the server created it.
  public importHistory(document: ChatView): void {
    if (!this.snapshot.document) this.set({...this.snapshot, document});
  }

  public async loadPage(chat: ChatOwner, side: HistorySide): Promise<void> {
    const document = this.snapshot.document;
    const edge = side === "entries" ? document?.entries.items[0]?.id : document?.undone.items.at(-1)?.id;
    if (edge === undefined) return;
    const target = this.snapshot.conversationId;
    if (target === undefined || this.target !== target) return;
    const page = await chat.history({side, edge}, context);
    const current = this.snapshot.document;
    if (current && this.target === target) this.set({...this.snapshot, document: withHistoryPage(current, side, edge, page)});
  }

  public failed(cause: unknown): void {
    this.set({...this.snapshot, loadError: cause instanceof Error ? cause.message : "Unable to load this session."});
  }

  public clear(): void {
    if (this.snapshot !== EMPTY) this.set(EMPTY);
  }

  private use(stop: () => void): () => void {
    this.users += 1;
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      stop();
      this.users -= 1;
      if (this.users === 0) this.onUnused(this);
    };
  }

  private set(snapshot: ChatHistorySnapshot): void {
    this.snapshot = snapshot;
    for (const listener of [...this.listeners]) listener();
  }
}

export function useChat(sessionId: string, conversationId: number | undefined, history: ChatHistory) {
  const chat = useObject(ChatService, conversationId === undefined ? undefined : {sessionId, conversationId});
  // eslint-disable-next-line supernova/manual-memo -- keep the same subscription until the held chat changes or the pane hides.
  const subscribe = useCallback(
    (listener: () => void) => {
      const stop = history.subscribe(listener);
      const release = chat && conversationId !== undefined ? history.follow(conversationId, chat) : undefined;
      return () => {
        release?.();
        stop();
      };
    },
    [chat, conversationId, history]
  );
  const snapshot = useSyncExternalStore(subscribe, history.read);
  return {...snapshot, chat: snapshot.conversationId === conversationId ? chat : undefined};
}

// Each map is in the order its histories were last used, oldest first. Past the limit a history is cleared, not removed,
// so whoever already has it stays on the one history of its session.
const registries = new WeakMap<RuntimeClient, Map<string, ChatHistory>>();

function dropUnusedPastLimit(histories: Map<string, ChatHistory>, unused: ChatHistory, sessionId: string): void {
  histories.delete(sessionId);
  histories.set(sessionId, unused);
  const holding = [...histories.values()].filter((history) => !history.used && history.read().document !== undefined);
  for (const history of holding.slice(0, -KEPT_UNUSED)) history.clear();
}

/** The one history of `sessionId` on this client. */
export function historyOf(runtime: RuntimeClient, sessionId: string): ChatHistory {
  let histories = registries.get(runtime);
  if (!histories) {
    histories = new Map();
    registries.set(runtime, histories);
  }
  let history = histories.get(sessionId);
  if (!history) {
    const registry = histories;
    history = new ChatHistory((unused) => dropUnusedPastLimit(registry, unused, sessionId));
    histories.set(sessionId, history);
  }
  return history;
}
