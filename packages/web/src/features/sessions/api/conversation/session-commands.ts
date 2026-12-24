import {BACKGROUND_CONTEXT as context, withAbortSignal} from "@earendil-works/chord/context";
import type {SessionWorkspaceSelection} from "@supernova/contracts/services/catalog/schemas";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {type ListedSession, CatalogErrors} from "@supernova/contracts/services/catalog/services";
import {historyOf} from "@/features/sessions/api/chat-history";
import {useComposerDraftsStore} from "@/features/sessions/stores/composer/composer-drafts-store";
import {forgetSession} from "@/features/sessions/api/sessions-sync";
import {readSessionView} from "@/features/sessions/hooks/use-session";
import {sessionStatus, sessionView} from "@/features/sessions/lib/session-view";
import type {SessionOptimism} from "@/features/sessions/stores/session-optimism-store";
import {useSessionOptimismStore} from "@/features/sessions/stores/session-optimism-store";
import {showToast} from "@/lib/toast";
import {failureOf} from "@supernova/contracts/lib/errors";
import {ChatErrors, ChatService} from "@supernova/contracts/services/chat/services";
import type {ChatOwner, RuntimeClient} from "@/runtime/client";
import {asOwner, currentValue, follow} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

interface SendMessageInput {
  readonly sessionId: string;
  readonly contentParts: readonly UserMessageContentPart[];
  readonly modelReference: ModelReference;
}

interface StartSessionInput extends SendMessageInput {
  readonly projectPath: string;
  readonly workspace: SessionWorkspaceSelection;
}

type StartSessionOutcome = {readonly status: "started"} | {readonly status: "cancelled"} | {readonly status: "failed"; readonly message: string};

type TurnNavigation = ({readonly action: "redo" | "undo"} | {readonly action: "revert"; readonly turnId: string}) & {readonly lastTurnId: string | null};

const {patchOptimism: patch} = useSessionOptimismStore.getState();

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.length > 0 ? cause.message : fallback;
}

function emptySession(projectPath: string, sessionId: string): {readonly record: ListedSession; readonly document: ChatDocument} {
  const updatedAt = new Date().toISOString();
  return {
    record: {id: sessionId, title: "Untitled session", forked: false, pinned: false, projectPath, updatedAt},
    document: emptyConversation(sessionId),
  };
}

function emptyConversation(sessionId: string): ChatDocument {
  return {
    id: sessionId,
    entries: {items: [], remaining: 0, precedingEntryId: null},
    undone: {items: [], remaining: 0, precedingEntryId: null},
    agent: {},
    live: {},
    usage: {models: {}, tools: {}},
    context: {usedTokens: 0, contextWindow: 0},
  };
}

function isRunning(runtime: RuntimeClient, sessionId: string): boolean {
  const activity = currentValue(runtime.catalog.statuses)?.sessions[sessionId]?.activity;
  return activity === "running" || activity === "compacting";
}

function whenNotRunning(runtime: RuntimeClient, sessionId: string, run: () => void): void {
  if (!isRunning(runtime, sessionId)) return run();
  const stop = follow(runtime.catalog.statuses, () => {
    if (isRunning(runtime, sessionId)) return;
    // `stop` does not exist yet when `follow` calls back at once.
    queueMicrotask(() => stop());
    run();
  });
}

function whenHasTurn(runtime: RuntimeClient, sessionId: string, run: () => void): void {
  const history = historyOf(runtime, sessionId);
  const hasTurn = () => !useSessionOptimismStore.getState().optimism[sessionId]?.message || (history.read().document?.entries.items.length ?? 0) > 0;
  if (hasTurn()) return run();
  const stop = history.subscribe(() => {
    if (!hasTurn()) return;
    stop();
    run();
  });
}

// The reply can come before the document that shows it, which the server publishes once it has read the turns.
function whenNavigated(runtime: RuntimeClient, sessionId: string, lastTurnId: string | null, run: () => void): void {
  const history = historyOf(runtime, sessionId);
  const replied = history.read().document;
  // The document's own turns, without the navigation being waited for.
  const shownLastTurnId = () => sessionView({entry: undefined, record: undefined, session: history.read().document}).turns.at(-1)?.id ?? null;
  // Any change of turns also ends the wait: the server may have landed elsewhere than predicted.
  const settled = () => {
    const current = history.read().document;
    return shownLastTurnId() === lastTurnId || current?.entries !== replied?.entries || current?.undone !== replied?.undone;
  };
  // Without a followed document, nothing will arrive to wait for.
  if (!replied || shownLastTurnId() === lastTurnId) return run();
  const stop = history.subscribe(() => {
    if (!settled()) return;
    stop();
    run();
  });
}

export function sessionActions(runtime: RuntimeClient, chat: (sessionId: string) => ChatOwner) {
  const status = (sessionId: string) =>
    sessionStatus(
      currentValue(runtime.catalog.statuses)?.sessions[sessionId],
      useSessionOptimismStore.getState().optimism[sessionId],
      historyOf(runtime, sessionId).read().document
    ).status;

  const begin = (sessionId: string, optimism: SessionOptimism): void => patch(sessionId, {error: undefined, ...optimism});

  const fail = (sessionId: string, cause: unknown, fallback: string): void => patch(sessionId, {error: errorMessage(cause, fallback)});

  // Only the wait for a live chat is locally cancellable. Once dispatched, keep the reply even if Stop or a route change follows.
  const dispatch = async (sessionId: string, waiting: AbortController, run: (held: ChatOwner) => Promise<unknown>) => {
    const held = await runtime.host.get(ChatService, {sessionId}, withAbortSignal(waiting.signal, context));
    try {
      waiting.signal.throwIfAborted();
      const result = run(asOwner(held));
      patch(sessionId, {waitingForChat: undefined});
      await result;
    } finally {
      held.release();
    }
  };

  const pendingMessage = (input: SendMessageInput) => ({id: `msg_${crypto.randomUUID()}`, contentParts: input.contentParts, timestamp: new Date().toISOString()});

  const outgoingMessage = (input: SendMessageInput) => ({
    contentParts: [...input.contentParts],
    modelReference: input.modelReference,
  });

  return {
    sendMessage(input: SendMessageInput): boolean {
      const {sessionId} = input;
      if (status(sessionId) !== "idle") return false;
      const waiting = new AbortController();
      begin(sessionId, {message: pendingMessage(input), waitingForChat: waiting});
      void dispatch(sessionId, waiting, (held) => held.sendMessage(outgoingMessage(input), context))
        .catch((cause: unknown) => {
          useComposerDraftsStore.getState().returnUnsent(sessionId, input.contentParts);
          if (!waiting.signal.aborted && !failureOf(cause, ChatErrors.sendMessage)) {
            showToast("Unable to send message", errorMessage(cause, "Failed to send message."), {sessionId, type: "error"});
          }
        })
        .finally(() => patch(sessionId, {message: undefined, waitingForChat: undefined}));
      return true;
    },

    async startSession(input: StartSessionInput): Promise<StartSessionOutcome> {
      const {projectPath, sessionId, workspace} = input;
      const started = emptySession(projectPath, sessionId);
      historyOf(runtime, sessionId).importHistory(started.document);
      // The runtime reports worktree creation only once it has started.
      begin(sessionId, {created: started.record, message: pendingMessage(input), creatingWorkspace: workspace});
      try {
        await runtime.catalog.create({id: sessionId, message: outgoingMessage(input), projectPath, workspace}, context);
        patch(sessionId, {creatingWorkspace: undefined});
        whenHasTurn(runtime, sessionId, () => patch(sessionId, {message: undefined}));
        return {status: "started"};
      } catch (cause) {
        forgetSession(runtime, sessionId);
        if (failureOf(cause, CatalogErrors.create) === "SendCancelledError") return {status: "cancelled"};
        return {status: "failed", message: errorMessage(cause, "Failed to start the session.")};
      }
    },

    abortSession(sessionId: string): void {
      const current = status(sessionId);
      if (current !== "streaming" && current !== "compacting") return;
      const waiting = useSessionOptimismStore.getState().optimism[sessionId]?.waitingForChat;
      if (waiting) return waiting.abort();
      patch(sessionId, {stopping: true});
      const settle = () => patch(sessionId, {stopping: undefined});
      void runtime.catalog.abort({sessionId}, context).then(() => whenNotRunning(runtime, sessionId, settle), settle);
    },

    compactSession(input: {readonly sessionId: string; readonly modelReference: ModelReference}): void {
      const {modelReference, sessionId} = input;
      if (status(sessionId) !== "idle") return;
      const waiting = new AbortController();
      begin(sessionId, {compacting: true, waitingForChat: waiting});
      void dispatch(sessionId, waiting, (held) => held.compact({modelReference}, context))
        .catch((cause: unknown) => {
          if (!waiting.signal.aborted) fail(sessionId, cause, "Failed to compact session.");
        })
        .finally(() => patch(sessionId, {compacting: undefined, waitingForChat: undefined}));
    },

    async navigate(input: TurnNavigation & {readonly sessionId: string}): Promise<void> {
      const {sessionId, action, lastTurnId} = input;
      if (status(sessionId) !== "idle") return;
      begin(sessionId, {navigation: {lastTurnId}});
      const settle = () => patch(sessionId, {navigation: undefined});
      try {
        const target = chat(sessionId);
        if (input.action === "revert") await target.revertToMessage({turnId: input.turnId}, context);
        else await target[input.action](context);
        whenNavigated(runtime, sessionId, lastTurnId, settle);
      } catch (cause) {
        settle();
        showToast(NAVIGATION_FAILURE_TITLES[action], errorMessage(cause, "The conversation could not be changed."), {sessionId, type: "error"});
      }
    },
  };
}

const NAVIGATION_FAILURE_TITLES: Readonly<Record<TurnNavigation["action"], string>> = {
  redo: "Unable to redo turn",
  revert: "Unable to revert message",
  undo: "Unable to undo turn",
};

interface UseSessionCommandsOptions {
  readonly sessionId: string;
  readonly chat: ChatOwner | undefined;
  readonly modelReference: ModelReference | undefined;
}

export function useSessionCommands(options: UseSessionCommandsOptions) {
  const {chat, modelReference, sessionId} = options;
  const runtime = useRuntime();
  const actions = sessionActions(runtime, () => {
    if (!chat) throw new Error("The session is not open.");
    return chat;
  });
  const navigate = (navigation: TurnNavigation) => actions.navigate({...navigation, sessionId});

  return {
    startSession: (input: Omit<StartSessionInput, "sessionId">): Promise<StartSessionOutcome> => actions.startSession({...input, sessionId}),
    sendMessage: (contentParts: readonly UserMessageContentPart[]): boolean => !!modelReference && actions.sendMessage({contentParts, modelReference, sessionId}),
    stop: (): void => actions.abortSession(sessionId),
    compact: (): void => {
      if (modelReference) actions.compactSession({modelReference, sessionId});
    },
    undo: (): void => void navigate({action: "undo", lastTurnId: readSessionView(runtime, sessionId).turns.at(-2)?.id ?? null}),
    redo: (): void => {
      const {turns, undoneTurns} = readSessionView(runtime, sessionId);
      void navigate({action: "redo", lastTurnId: undoneTurns[0]?.id ?? turns.at(-1)?.id ?? null});
    },
    revertToMessage: (turnId: string): void => {
      const {turns} = readSessionView(runtime, sessionId);
      const shownIndex = turns.findIndex((turn) => turn.id === turnId);
      const lastTurnId = shownIndex >= 0 ? (turns[shownIndex - 1]?.id ?? null) : turnId;
      void navigate({action: "revert", lastTurnId, turnId});
    },
  };
}
