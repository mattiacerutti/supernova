import type {ParamsOf} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context, withAbortSignal} from "@earendil-works/chord/context";
import type {SessionSummary, SessionWorkspaceSelection} from "@supernova/contracts/services/catalog/schemas";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import type {ChatView, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {CatalogErrors} from "@supernova/contracts/services/catalog/services";
import {historyOf} from "@/features/sessions/api/chat-history";
import {useComposerDraftsStore} from "@/features/sessions/stores/composer/composer-drafts-store";
import {forgetSession} from "@/features/sessions/api/sessions-sync";
import {readSessionView} from "@/features/sessions/hooks/use-session";
import {sessionStatus} from "@/features/sessions/lib/session-view";
import type {SessionOptimism} from "@/features/sessions/stores/session-optimism-store";
import {useSessionOptimismStore} from "@/features/sessions/stores/session-optimism-store";
import {showToast} from "@/lib/toast";
import {failureOf} from "@supernova/contracts/lib/errors";
import {ChatErrors, ChatService} from "@supernova/contracts/services/chat/services";
import type {ChatOwner, RuntimeClient} from "@/runtime/client";
import {asOwner, currentValue, follow, withReference} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

type ChatAddress = ParamsOf<typeof ChatService>;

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

function emptySession(projectPath: string, sessionId: string): {readonly record: SessionSummary; readonly document: ChatView} {
  const updatedAt = new Date().toISOString();
  return {
    record: {id: sessionId, conversation: 1, title: "Untitled session", forked: false, pinned: false, projectPath, updatedAt},
    document: emptyConversation(),
  };
}

function emptyConversation(): ChatView {
  return {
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

// A successful navigation can reply before the new chat arrives. Keep the optimistic turns until it does.
function whenNavigated(runtime: RuntimeClient, {sessionId, conversationId}: ChatAddress, run: () => void): void {
  const history = historyOf(runtime, sessionId);
  const pending = () => history.read().conversationId === conversationId && !history.read().loadError;
  if (!pending()) return run();
  const stop = history.subscribe(() => {
    if (pending()) return;
    stop();
    run();
  });
}

export function sessionActions(runtime: RuntimeClient) {
  const status = (sessionId: string) =>
    sessionStatus(
      currentValue(runtime.catalog.statuses)?.sessions[sessionId],
      useSessionOptimismStore.getState().optimism[sessionId],
      historyOf(runtime, sessionId).read().document
    ).status;

  const begin = (sessionId: string, optimism: SessionOptimism): void => patch(sessionId, {error: undefined, ...optimism});

  const fail = (sessionId: string, cause: unknown, fallback: string): void => patch(sessionId, {error: errorMessage(cause, fallback)});

  // Only the wait for a live chat is locally cancellable. Once dispatched, keep the reply even if Stop or a route change follows.
  const dispatch = async ({sessionId, conversationId}: ChatAddress, waiting: AbortController | undefined, run: (held: ChatOwner) => Promise<unknown>) => {
    const opening = waiting ? withAbortSignal(waiting.signal, context) : context;
    await withReference(runtime.host.get(ChatService, {sessionId, conversationId}, opening), async (held) => {
      waiting?.signal.throwIfAborted();
      const result = run(asOwner(held));
      if (waiting) patch(sessionId, {waitingForChat: undefined});
      await result;
    });
  };

  const pendingMessage = (input: SendMessageInput) => ({id: `msg_${crypto.randomUUID()}`, contentParts: input.contentParts, timestamp: new Date().toISOString()});

  const outgoingMessage = (input: SendMessageInput) => ({
    contentParts: [...input.contentParts],
    modelReference: input.modelReference,
  });

  return {
    sendMessage(input: SendMessageInput & ChatAddress, delivery?: {whenBusy: "steer"; first: number} | {whenBusy: "followUp"}): boolean {
      const {sessionId} = input;
      const current = status(sessionId);
      if (delivery ? current !== "streaming" && current !== "compacting" : current !== "idle") return false;
      if (useSessionOptimismStore.getState().optimism[sessionId]?.submitting) return false;

      const waiting = new AbortController();
      begin(sessionId, {submitting: true, ...(delivery ? {} : {message: pendingMessage(input)}), waitingForChat: waiting});

      const payload = delivery ? {...delivery, contentParts: [...input.contentParts]} : outgoingMessage(input);
      void dispatch(input, waiting, (held) => held.send(payload, context))
        .catch((cause: unknown) => {
          useComposerDraftsStore.getState().returnUnsent(sessionId, input.contentParts);
          if (!waiting.signal.aborted && !failureOf(cause, ChatErrors.send)) {
            showToast("Unable to send message", errorMessage(cause, "Failed to send message."), {sessionId, type: "error"});
          }
        })
        .finally(() => patch(sessionId, {submitting: undefined, ...(delivery ? {} : {message: undefined}), waitingForChat: undefined}));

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
      if (waiting) {
        waiting.abort();
        if (!historyOf(runtime, sessionId).read().document?.live.run) return;
      }

      patch(sessionId, {stopping: true});
      const settle = () => patch(sessionId, {stopping: undefined});
      void runtime.catalog.abort({sessionId}, context).then(() => whenNotRunning(runtime, sessionId, settle), settle);
    },

    compactSession(input: ChatAddress & {readonly modelReference: ModelReference}): void {
      const {modelReference, sessionId} = input;
      if (status(sessionId) !== "idle") return;
      const waiting = new AbortController();
      begin(sessionId, {compacting: true, waitingForChat: waiting});
      void dispatch(input, waiting, (held) => held.compact({modelReference}, context))
        .catch((cause: unknown) => {
          if (!waiting.signal.aborted) fail(sessionId, cause, "Failed to compact session.");
        })
        .finally(() => patch(sessionId, {compacting: undefined, waitingForChat: undefined}));
    },

    async navigate(input: TurnNavigation & ChatAddress): Promise<void> {
      const {sessionId, action, lastTurnId} = input;
      if (status(sessionId) !== "idle") return;
      begin(sessionId, {navigation: {lastTurnId}});
      const settle = () => patch(sessionId, {navigation: undefined});
      try {
        await dispatch(input, undefined, async (target) => {
          if (input.action === "revert") await target.revert({turnId: input.turnId}, context);
          else await target[input.action](context);
        });
        whenNavigated(runtime, input, settle);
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
  readonly first?: number;
  readonly sessionId: string;
  readonly conversationId: number | undefined;
  readonly modelReference: ModelReference | undefined;
}

export function useSessionCommands(options: UseSessionCommandsOptions) {
  const {conversationId, first, modelReference, sessionId} = options;
  const runtime = useRuntime();
  const actions = sessionActions(runtime);
  const address = conversationId === undefined ? undefined : {sessionId, conversationId};
  const navigate = (navigation: TurnNavigation) => address && actions.navigate({...navigation, ...address});

  return {
    startSession: (input: Omit<StartSessionInput, "sessionId">): Promise<StartSessionOutcome> => actions.startSession({...input, sessionId}),
    sendMessage: (contentParts: readonly UserMessageContentPart[], queue: boolean): boolean =>
      !!address &&
      !!modelReference &&
      actions.sendMessage({contentParts, modelReference, ...address}, first === undefined ? undefined : queue ? {whenBusy: "followUp"} : {whenBusy: "steer", first}),
    stop: (): void => actions.abortSession(sessionId),
    compact: (): void => {
      if (address && modelReference) actions.compactSession({modelReference, ...address});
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
