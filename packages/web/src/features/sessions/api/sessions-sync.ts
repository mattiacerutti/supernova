import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {SessionStatusEntry} from "@supernova/contracts/services/catalog/services";
import {historyOf} from "@/features/sessions/api/chat-history";
import {NoticeToasts} from "@/features/sessions/lib/session-notices";
import {useSessionOptimismStore} from "@/features/sessions/stores/session-optimism-store";
import {useSessionVisitsStore} from "@/features/sessions/stores/sidebar/session-visits-store";
import {useMountEffect} from "@/hooks/use-mount-effect";
import type {RuntimeClient} from "@/runtime/client";
import {asOwner, follow, whenLive} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

const openSessions = new WeakMap<RuntimeClient, string>();

export function openRecord(runtime: RuntimeClient, sessionId: string, markSeen: (id: string, updatedAt: string) => void): () => void {
  openSessions.set(runtime, sessionId);
  const select = () => {
    void runtime.catalog.select({sessionId}, context).catch((cause: unknown) => {
      if (openSessions.get(runtime) === sessionId) historyOf(runtime, sessionId).failed(cause);
    });
  };
  select();
  let selected = false;
  const stop = follow(runtime.catalog.view, ({open}) => {
    if (openSessions.get(runtime) !== sessionId) return;
    if (open?.id === sessionId) {
      selected = true;
      markSeen(sessionId, open.updatedAt);
    } else if (selected) {
      // A reconnect may have recreated the catalog. This session needn't be in a sidebar window.
      selected = false;
      select();
    }
  });
  return () => {
    stop();
    // The next page mounts before this one unmounts.
    if (openSessions.get(runtime) !== sessionId) return;
    openSessions.delete(runtime);
    void runtime.catalog.select({sessionId: null}, context).catch(() => undefined);
  };
}

export function syncSessions(runtime: RuntimeClient, onRunEnded: () => void): () => void {
  const notices = new NoticeToasts();
  let previous: Readonly<Record<string, SessionStatusEntry>> = {};
  return follow(runtime.catalog.statuses, ({sessions}) => {
    notices.show(sessions);
    if (Object.entries(previous).some(([sessionId, entry]) => entry.activity !== "idle" && (sessions[sessionId]?.activity ?? "idle") === "idle")) onRunEnded();
    previous = sessions;
  });
}

const PREFETCH_HOLD_MS = 5_000;

export function usePrefetchSession(): (session: SessionSummary) => void {
  const runtime = useRuntime();
  return ({id: sessionId, conversation}) => {
    const history = historyOf(runtime, sessionId);
    if (history.used || history.read().conversationId === conversation) return;
    const held = runtime.host.hold(ChatService, {sessionId, conversationId: conversation}, context);
    const stop = history.follow(conversation, asOwner(held));
    const end = () => {
      stop();
      held.release();
    };
    whenLive(held).then(() => setTimeout(end, PREFETCH_HOLD_MS), end);
  };
}

export function forgetSession(runtime: RuntimeClient, sessionId: string): void {
  useSessionOptimismStore.getState().forgetOptimism(sessionId);
  historyOf(runtime, sessionId).clear();
}

export function useOpenSession(sessionId: string): void {
  const runtime = useRuntime();
  useMountEffect(() => openRecord(runtime, sessionId, useSessionVisitsStore.getState().markSessionVisited));
}
