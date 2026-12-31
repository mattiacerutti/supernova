import {useSessionOptimismStore} from "@/features/sessions/stores/session-optimism-store";
import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {useNavigate, useRouter} from "@tanstack/react-router";
import {useState} from "react";
import {useConfiguration} from "@/api/configuration";
import {useLoadHistory} from "@/features/sessions/api/conversation/load-history";
import {useSessionCommands} from "@/features/sessions/api/conversation/session-commands";

import {useRenameSession} from "@/features/sessions/api/sidebar/rename-session";
import ModelPicker from "@/features/sessions/components/composer/toolbar/model-picker";
import SessionComposer from "@/features/sessions/components/composer/session-composer";
import SessionComposerSkeleton from "@/features/sessions/components/composer/session-composer-skeleton";
import SessionContextIndicator from "@/features/sessions/components/composer/toolbar/session-context-indicator";
import ThinkingLevelPicker from "@/features/sessions/components/composer/toolbar/thinking-level-picker";
import UndoneTurnsDrawer from "@/features/sessions/components/composer/undone-turns-drawer";
import WorkspacePicker, {WorkspacePickerSkeleton} from "@/features/sessions/components/composer/toolbar/workspace-picker";
import AttachmentDropOverlay from "@/features/sessions/components/conversation/attachment-drop-overlay";
import ForkSessionDialog from "@/features/sessions/components/conversation/fork-session-dialog";
import NewSessionHero from "@/features/sessions/components/conversation/new-session-hero";
import SessionLayout, {SessionBody, SessionHeader, SessionViewActions} from "@/features/sessions/components/conversation/session-layout";
import SessionActionsMenu from "@/features/sessions/components/session-actions-menu";
import SessionTitleText from "@/features/sessions/components/session-title-text";
import SessionTimeline from "@/features/sessions/components/timeline/session-timeline";
import {ComposerContext, useComposer} from "@/features/sessions/hooks/composer/use-composer";
import {useMountEffect} from "@/hooks/use-mount-effect";
import {historyOf} from "@/features/sessions/api/chat-history";
import {useOpenSession} from "@/features/sessions/api/sessions-sync";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {OwnerOf} from "@/runtime/references";
import {useObject} from "@/runtime/hooks/use-object";
import {useRuntime} from "@/runtime/hooks/use-runtime";
import {readSessionView, useSession} from "@/features/sessions/hooks/use-session";
import type {SessionView} from "@/features/sessions/lib/session-view";
import {buildCommittedTimelineItems, buildLiveTimelineItems} from "@/features/sessions/lib/timeline/rows/build-session-timeline";
import {useComposerDraftsStore} from "@/features/sessions/stores/composer/composer-drafts-store";
import type {SessionTurn} from "@/features/sessions/types/session-turn";
import WorkspacePanel from "@/features/workspace/components/workspace-panel";
import WorkspacePanelToggle from "@/features/workspace/components/workspace-panel-toggle";
import {useInlineRename} from "@/hooks/use-inline-rename";
import {projectIdFromPath} from "@/lib/project-paths";
import {showToast} from "@/lib/toast";

interface SessionTitleProps {
  readonly pinned: boolean;
  readonly projectPath: string;
  readonly sessionId: string;
  readonly title: string;
  readonly worktree: boolean;
}

function SessionTitle(props: SessionTitleProps) {
  const {pinned, projectPath, sessionId, title, worktree} = props;
  const renameSession = useRenameSession();
  const {inputProps, renaming, startRenaming} = useInlineRename({initialValue: title, onSave: (nextTitle) => renameSession.mutate({sessionId, title: nextTitle})});

  return (
    <SessionHeader
      actions={<SessionActionsMenu onRename={startRenaming} pinned={pinned} projectPath={projectPath} sessionId={sessionId} sessionTitle={title} worktree={worktree} />}
    >
      {renaming ? (
        <input {...inputProps} className="block h-5 min-w-0 w-64 truncate border-0 bg-transparent p-0 text-sm font-medium leading-5 text-ink outline-none" />
      ) : (
        <SessionTitleText className="block truncate" title={title} />
      )}
    </SessionHeader>
  );
}

interface LoadingTitleProps {
  readonly title: string | undefined;
}

function LoadingTitle(props: LoadingTitleProps) {
  const {title} = props;

  return (
    <SessionHeader>
      {title ? (
        <span className="block truncate">{title}</span>
      ) : (
        <span className="block h-4 w-36 animate-pulse rounded-full bg-overlay-pressed" aria-label="Loading session title" />
      )}
    </SessionHeader>
  );
}

interface OpenSessionProps {
  readonly sessionId: string;
}

function OpenSession(props: OpenSessionProps) {
  useOpenSession(props.sessionId);
  return null;
}

interface FollowSessionProps {
  readonly conversationId: number;
  readonly sessionId: string;
  readonly chat: OwnerOf<typeof ChatService>;
}

function FollowSession(props: FollowSessionProps) {
  const history = historyOf(useRuntime(), props.sessionId);
  useMountEffect(() => history.follow(props.conversationId, props.chat));
  return null;
}

export type SessionPageTarget =
  | {readonly kind: "new"; readonly projectName: string; readonly projectPath: string; readonly sessionId: string}
  | {readonly kind: "session"; readonly sessionId: string};

interface SessionPageProps {
  readonly target: SessionPageTarget;
}

export default function SessionPage(props: SessionPageProps) {
  const {target} = props;
  const {sessionId} = target;
  const navigate = useNavigate();
  const router = useRouter();
  const runtime = useRuntime();
  const setNewSessionId = useComposerDraftsStore((state) => state.setNewSessionId);

  const creatingWorkspace = useSessionOptimismStore((state) => state.optimism[sessionId]?.creatingWorkspace);
  const view = useSession(sessionId);
  const {record, session} = view;
  // The document is replaced on every streamed frame; passing only these parts spares everything but the timeline.
  const hasSession = session !== undefined;
  const agent = session?.agent;
  const sessionContext = session?.context;
  const sessionProjectPath = record?.projectPath;
  const sessionTitle = record?.title;
  const worktree = record?.worktree;
  const entriesRemaining = session?.entries.remaining ?? 0;
  const undoneRemaining = session?.undone.remaining ?? 0;
  const newSessionProjectPath = target.kind === "new" ? target.projectPath : undefined;
  const configuration = useConfiguration(newSessionProjectPath);
  const projectPath = newSessionProjectPath ?? sessionProjectPath ?? "";

  const composer = useComposer({
    disabled: target.kind === "new" && configuration.isPending,
    initialModelReference: agent?.model && {id: agent.model.modelId, providerId: agent.model.provider, thinkingLevel: agent.thinkingLevel ?? "off"},
    modelDefaults: configuration.data?.modelDefaults,
    projectPath,
    sessionId,
  });
  const {replaceContentParts} = composer.draft;
  // The server starts no host for a session it has not created.
  const opening = target.kind === "session" && !creatingWorkspace;
  const conversationId = opening ? record?.conversation : undefined;
  const chat = useObject(ChatService, conversationId === undefined ? undefined : {sessionId, conversationId});
  // Keep the displayed turns and their command target together while the next chat opens.
  const commands = useSessionCommands({conversationId: view.conversationId ?? conversationId, modelReference: composer.models.modelReference, sessionId});
  const shown = view.conversationId === conversationId ? chat : undefined;
  const earlierHistory = useLoadHistory(sessionId, conversationId, shown, "entries");
  const laterUndone = useLoadHistory(sessionId, conversationId, shown, "undone");
  const [undoneDrawerHeight, setUndoneDrawerHeight] = useState(0);
  const [forkTurnId, setForkTurnId] = useState<string | null>(null);

  const composerPending = composer.isPending || (target.kind === "new" && configuration.isPending);

  const idle = view.status === "idle";
  const streaming = view.status === "streaming" || view.status === "compacting";
  const committedItems = buildCommittedTimelineItems(view.turns);
  const liveItems = buildLiveTimelineItems({live: streaming, liveTurn: view.liveTurn ?? null});

  const startSession = async (contentParts: readonly UserMessageContentPart[]): Promise<void> => {
    const modelReference = composer.models.modelReference;
    if (target.kind !== "new" || composer.disabled || !modelReference) return;

    const {workspace} = composer.draft;
    setNewSessionId(target.projectPath, undefined);
    const pending = commands.startSession({contentParts, modelReference, projectPath: target.projectPath, workspace});
    void navigate({params: {sessionId}, replace: true, to: "/session/$sessionId"});

    const outcome = await pending;
    if (outcome.status === "started") return;

    if (outcome.status === "failed") showToast("Unable to start the session", outcome.message, {type: "error"});
    setNewSessionId(target.projectPath, sessionId);
    useComposerDraftsStore.getState().returnUnsent(sessionId, contentParts);
    composer.draft.setWorkspace(workspace);
    // Read after the await, not at render: the user may have moved to another page meanwhile.
    if (router.state.location.pathname !== `/session/${sessionId}`) return;
    void navigate({replace: true, search: {draft: sessionId, projectId: projectIdFromPath(target.projectPath)}, to: "/session/new"});
  };

  // The draft clears at once; a failed start puts the message back.
  const submitFirstMessage = (contentParts: readonly UserMessageContentPart[]): boolean => {
    void startSession(contentParts);
    return true;
  };

  const restoreDraftFrom = (turn: SessionTurn | undefined): void => {
    replaceContentParts(turn?.userMessage.contentParts ?? []);
  };

  const idleView = (): SessionView | undefined => {
    const current = readSessionView(runtime, sessionId);
    return current.session && current.status === "idle" ? current : undefined;
  };

  const handleUndo = (): void => {
    const current = idleView();
    if (!current) return;
    restoreDraftFrom(current.turns.at(-1));
    commands.undo();
  };

  const handleRedo = (): void => {
    const current = idleView();
    if (!current) return;
    restoreDraftFrom(current.undoneTurns[1]);
    commands.redo();
  };

  const handleRevertToMessage = (turnId: string): void => {
    const current = idleView();
    if (!current) return;
    restoreDraftFrom([...current.turns, ...current.undoneTurns].find((turn) => turn.id === turnId));
    commands.revertToMessage(turnId);
  };

  const handleRestoreUndoneTurn = (turnId: string): void => {
    const current = idleView();
    if (!current) return;
    const restoredIndex = current.undoneTurns.findIndex((turn) => turn.id === turnId);
    restoreDraftFrom(current.undoneTurns[restoredIndex + 1]);
    commands.revertToMessage(turnId);
  };

  const handleForkFromTurn = (turnId: string): void => {
    if (!idle) return;
    setForkTurnId(turnId);
  };

  const handleUndoneDrawerHeightChange = (height: number): void => {
    setUndoneDrawerHeight((current) => (Math.abs(current - height) < 0.5 ? current : height));
  };

  const bindings = (
    <>
      {opening && <OpenSession key={sessionId} sessionId={sessionId} />}
      {chat && conversationId !== undefined && <FollowSession chat={chat} conversationId={conversationId} key={`${sessionId}:${conversationId}`} sessionId={sessionId} />}
    </>
  );

  if (target.kind === "session" && (!hasSession || view.conversationId !== conversationId) && view.loadError) {
    return (
      <div className="grid flex-1 place-items-center px-6 py-10">
        {bindings}
        <p className="text-sm text-danger-ink">Unable to load this session.</p>
      </div>
    );
  }

  return (
    <ComposerContext value={composer}>
      <SessionLayout
        {...composer.attachments.dropZoneProps}
        aside={sessionProjectPath !== undefined && <WorkspacePanel projectPath={worktree?.path ?? sessionProjectPath} sessionId={sessionId} />}
        overlay={
          <>
            {target.kind === "session" && (
              <SessionViewActions>
                <WorkspacePanelToggle sessionId={sessionId} />
              </SessionViewActions>
            )}
            {composer.attachments.isDraggingFiles && <AttachmentDropOverlay />}
          </>
        }
      >
        {target.kind === "new" ? (
          <SessionHeader />
        ) : sessionProjectPath !== undefined ? (
          <SessionTitle pinned={view.pinned} projectPath={sessionProjectPath} sessionId={sessionId} title={view.title ?? sessionTitle ?? ""} worktree={worktree !== undefined} />
        ) : (
          <LoadingTitle title={view.title} />
        )}

        <SessionBody
          composer={
            composerPending ? (
              <SessionComposerSkeleton />
            ) : (
              <SessionComposer
                key={composer.draft.revision}
                autoFocus={target.kind === "new"}
                bottomBar={
                  target.kind === "new" ? (
                    <WorkspacePicker />
                  ) : worktree ? (
                    <WorkspacePicker worktreeBranch={worktree.branch} />
                  ) : (
                    // The branch name only arrives with the first snapshot.
                    creatingWorkspace?.mode === "worktree" && <WorkspacePickerSkeleton />
                  )
                }
                onInterrupt={commands.stop}
                onSubmit={target.kind === "new" ? submitFirstMessage : commands.sendMessage}
                slashCommandActions={hasSession && idle ? {compact: commands.compact, redo: handleRedo, undo: handleUndo} : undefined}
                streamStatus={view.status}
                topExtension={
                  hasSession && (
                    <UndoneTurnsDrawer
                      disabled={composer.disabled || !idle}
                      later={{count: undoneRemaining, ...laterUndone}}
                      onHeightChange={handleUndoneDrawerHeightChange}
                      onRevertToMessage={handleRestoreUndoneTurn}
                      turns={view.undoneTurns}
                    />
                  )
                }
              >
                {sessionContext && <SessionContextIndicator context={sessionContext} />}
                <ModelPicker />
                <ThinkingLevelPicker />
              </SessionComposer>
            )
          }
          hero={target.kind === "new" ? <NewSessionHero projectName={target.projectName} /> : undefined}
          timeline={
            hasSession ? (
              <SessionTimeline
                key={sessionId}
                bottomOverlayHeight={undoneDrawerHeight}
                compacting={view.status === "compacting"}
                earlierHistory={{count: entriesRemaining, ...earlierHistory}}
                lastCopiedTurnId={session.lastCopiedTurnId}
                isStreaming={streaming}
                items={committedItems}
                liveItems={liveItems}
                onForkFromTurn={idle ? handleForkFromTurn : undefined}
                onRevertToMessage={idle ? handleRevertToMessage : undefined}
                sessionId={sessionId}
                setupStep={view.setupStep}
                streamError={view.error}
              />
            ) : (
              <div className="min-h-0 flex-1" />
            )
          }
        />
      </SessionLayout>

      {bindings}
      {hasSession && <ForkSessionDialog onClose={() => setForkTurnId(null)} sessionId={sessionId} turnId={forkTurnId} />}
    </ComposerContext>
  );
}
