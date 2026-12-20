import type {CreateSessionPayload, SessionActivity} from "@supernova/contracts/services/catalog/procedures";
import type {ChatView} from "@supernova/contracts/services/chat/schemas";
import type {LiveState, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {LoginState} from "@supernova/contracts/services/providers/schemas";
import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {SessionStatuses, CatalogView} from "@supernova/contracts/services/catalog/services";
import type {TerminalList} from "@supernova/contracts/services/workspace/services";
import type {Facet} from "@earendil-works/chord";
import {defineFacet, PluginError} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {SettingsService} from "@supernova/contracts/services/settings/services";
import {ExtensionsService} from "@supernova/contracts/services/extensions/services";
import {ProvidersService} from "@supernova/contracts/services/providers/services";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {CatalogService} from "@supernova/contracts/services/catalog/services";
import {TerminalService, WorkspaceDirectoryService, WorkspaceFilesService, WorkspaceGitService, WorkspaceService} from "@supernova/contracts/services/workspace/services";
import type {RuntimeClient} from "@/runtime/client";
import {ownerTick, Published, testRuntimeClient} from "@tests/support/test-server";
import {assistantEntry, isTurnEntry, page, runningLive, toolCall, transcript, userEntry} from "@tests/support/session";
import {
  createTimelineSessions,
  PAGED_SESSION_ID,
  PAGED_SESSION_PAGE_TURNS,
  timelineModelDetails,
  timelineStreamContent,
  TIMELINE_PROJECT_PATH,
  TIMELINE_SESSION_ID,
} from "@tests/timeline/data";
import type {TimelineMockState} from "@tests/timeline/test-api";

const STREAM_LINES_PER_FRAME = 2;
const ok = null;
const unserved = async (): Promise<never> => {
  throw new Error("Not served to a browser.");
};

const value = async <T>(result: T): Promise<T> => result;

class TimelineServer {
  private readonly timeline = createTimelineSessions();
  private readonly records = new Map([...this.timeline.values()].map(({record}) => [record.id, record]));
  private readonly sessions = new Map([...this.timeline.values()].map(({session, record}) => [record.id, session]));
  private readonly documents = new Map<string, Published<ChatView>>();
  private readonly statuses = new Published<SessionStatuses>({sessions: {}});
  private readonly view = new Published<CatalogView>({projects: {}, open: null});
  private readonly login = new Published<LoginState | null>(null);
  private readonly terminals = new Published<TerminalList>({terminals: {}});
  private openId: string | null = null;
  private activeSessionId = TIMELINE_SESSION_ID;
  private lineCount = 0;
  private reasoningBreaks: number[] = [];
  private status: TimelineMockState["status"] = "idle";
  private streamFrame: number | null = null;
  private streamTargetLineCount = 0;
  // Earlier pages wait here until the test releases them, so it can observe the timeline before they arrive.
  private readonly heldPages: (() => void)[] = [];

  public constructor() {
    window.__supernovaTimelineMock = {
      breakForReasoning: () => this.breakForReasoning(),
      completeStream: () => this.settleStream("completed"),
      emitLines: (lineCount) => this.emitLines(lineCount),
      releaseHistoryPage: () => this.heldPages.shift()?.(),
      showDrawer: (shown) => this.showDrawer(shown),
      scriptReads: (paths) => this.scriptReads(paths),
      getState: () => {
        const session = this.session(TIMELINE_SESSION_ID);
        const count = (entries: ChatView["entries"]) => entries.items.filter(isTurnEntry).length;
        return {
          heldHistoryPages: this.heldPages.length,
          lineCount: this.lineCount,
          status: this.status,
          turnCount: count(session.entries),
          undoneTurnCount: count(session.undone),
        };
      },
    };
  }

  public facets(): {readonly server: Facet<RuntimePrincipal>; readonly session: (sessionId: string) => Facet<RuntimePrincipal>} {
    const fail = (code: string, message: string): never => {
      throw new PluginError(code, message);
    };
    // One page holds every timeline session; paging is the server's and covered by its tests.
    const server = defineFacet<RuntimePrincipal>((host) => {
      host.serve(CatalogService, (_params, _principal, self) => ({
        view: this.view.member(self),
        statuses: this.statuses.member(self),
        showProject: async ({depth, projectPath}) => (this.view.change((draft) => void (draft.projects[projectPath] = this.window(projectPath, depth))), ok),
        hideProject: async ({projectPath}) => (this.view.change((draft) => void delete draft.projects[projectPath]), ok),
        loadMore: () => value(null),
        select: async ({sessionId}) => ((this.openId = sessionId), this.refreshView(), ok),
        create: async (payload) => (this.createSession(payload), ok),
        abort: async () => (this.settleStream("aborted"), ok),
        fork: async ({sessionId}) => this.record(sessionId),
        rename: async ({sessionId, title}) => (this.writeRecord({...this.record(sessionId), title}), ok),
        pin: async ({pinned, sessionId}) => (this.writeRecord({...this.record(sessionId), pinned}), ok),
        archive: ({projectPath, sessionId}) => value({projectPath, sessionId}),
        search: async ({text}) => ({sessions: this.matching((session) => session.title.toLowerCase().includes(text.toLowerCase())), nextCursor: null}),
      }));
      host.serve(TerminalService, () => {
        throw new Error("Terminals are not available in timeline tests.");
      });
      host.serve(SettingsService, () => ({get: () => value({modelDefaults: {}})}));
      host.serve(ExtensionsService, () => ({update: () => value(null)}));
      host.serve(ProvidersService, (_params, _principal, self) => ({
        available: new Published<readonly never[]>([]).member(self),
        login: this.login.member(self),
        start: async () => fail("ProviderLoginError", "No login."),
        answer: async () => fail("ProviderLoginError", "No login."),
        cancel: async () => fail("ProviderLoginError", "No login."),
        dismiss: () => value(null),
        logout: () => value(null),
      }));
      host.serve(WorkspaceService, (_params, _principal, self) => ({
        terminals: this.terminals.member(self),
        closeTerminal: () => value(null),
        openTerminal: async () => fail("TerminalError", "Terminals are not available in timeline tests."),
        createDirectory: ({path}) => value({path}),
        browse: ({query}) => value({homePath: TIMELINE_PROJECT_PATH, query, queryPath: query || TIMELINE_PROJECT_PATH, queryPathType: "directory", suggestions: []}),
      }));
      host.serve(WorkspaceDirectoryService, (_params, _principal, self) => ({
        skills: new Published<never[]>([]).member(self),
        models: () => value([timelineModelDetails]),
      }));
      host.serve(WorkspaceFilesService, () => ({
        list: () => value({files: []}),
        read: () => value({content: ""}),
        search: ({query}) => value({items: [], query}),
      }));
      host.serve(WorkspaceGitService, () => ({
        branches: async () => fail("WorkspaceNotARepositoryError", "Not a repository."),
        repositories: () => value({repositories: []}),
        changes: () => value({uncommitted: []}),
        diff: () => value({newContents: "", oldContents: ""}),
      }));
    });
    // As on the server, a chat is one session's, and holding an unknown one fails.
    const session = (sessionId: string) =>
      defineFacet<RuntimePrincipal>((host) => {
        host.serve(
          ChatService,
          (_params, _principal, _admitted, self) => {
            if (!this.sessions.has(sessionId)) throw new Error("Session not found.");
            return {
              view: () => this.document(sessionId).member(self),
              abort: unserved,
              compact: async () => ok,
              selectModel: unserved,
              // Only the paged session has history beyond its first page; paging itself is the server's and covered by its tests.
              history: async ({edge, side}) => this.historyPage(sessionId, side, edge),
              redo: async () => (this.redo(sessionId), ok),
              revert: async ({turnId}) => (this.revertToMessage(sessionId, turnId), ok),
              send: async ({contentParts}) => (this.startStream(sessionId, contentParts), ok),
              undo: async () => (this.undo(sessionId), ok),
            };
          },
          ownerTick
        );
      });
    return {server, session};
  }

  private document(sessionId: string): Published<ChatView> {
    let document = this.documents.get(sessionId);
    if (!document) {
      const session = this.session(sessionId);
      document = new Published(sessionId === PAGED_SESSION_ID ? {...session, entries: this.olderTurns(session.entries.items, null)} : session);
      this.documents.set(sessionId, document);
    }
    return document;
  }

  /** `edge === null` is the newest page. */
  private olderTurns(entries: ChatView["entries"]["items"], edge: number | null): ChatView["entries"] {
    const end = edge === null ? entries.length : entries.findIndex((entry) => entry.id === edge);
    const starts = this.turnStarts(entries.slice(0, end));
    const firstTurn = Math.max(0, starts.length - PAGED_SESSION_PAGE_TURNS);
    const start = starts[firstTurn] ?? 0;
    return page(entries.slice(start, end), start > 0 ? entries[start - 1]!.id : null, firstTurn);
  }

  private async historyPage(sessionId: string, side: "entries" | "undone", edge: number): Promise<ChatView["entries"]> {
    if (side !== "entries" || sessionId !== PAGED_SESSION_ID) return page([]);
    await new Promise<void>((resolve) => this.heldPages.push(resolve));
    return this.olderTurns(this.session(sessionId).entries.items, edge);
  }

  private record(sessionId: string): SessionSummary {
    const record = this.records.get(sessionId);
    if (!record) throw new Error(`Unknown timeline test session: ${sessionId}`);
    return record;
  }

  private writeRecord(record: SessionSummary): void {
    this.records.set(record.id, record);
    this.refreshView();
  }

  private refreshView(): void {
    this.view.change((draft) => {
      for (const [projectPath, window] of Object.entries(draft.projects)) draft.projects[projectPath] = this.window(projectPath, window.depth);
      draft.open = (this.openId === null ? null : (this.records.get(this.openId) ?? null)) as typeof draft.open;
    });
  }

  private session(sessionId: string): ChatView {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown timeline test session: ${sessionId}`);
    return session;
  }

  private createSession({id, message, projectPath}: CreateSessionPayload): ChatView {
    const updatedAt = new Date().toISOString();
    this.writeRecord({id, conversation: 1, title: "Untitled session", forked: false, pinned: false, projectPath, updatedAt});
    const session: ChatView = {
      entries: page([]),
      undone: page([]),
      agent: {},
      live: {},
      usage: {models: {}, tools: {}},
      context: {usedTokens: 0, contextWindow: 0},
    };
    this.sessions.set(id, session);
    if (message) this.startStream(id, message.contentParts);
    return this.session(id);
  }

  private commit(sessionId: string, session: ChatView, activity: SessionActivity): void {
    const previous = this.sessions.get(sessionId);
    const record = this.records.get(sessionId);
    if (record && previous?.entries.items.at(-1)?.id !== session.entries.items.at(-1)?.id) this.records.set(sessionId, {...record, updatedAt: new Date().toISOString()});
    this.sessions.set(sessionId, session);
    this.document(sessionId).set(session);
    this.statuses.change((draft) => {
      if (activity === "idle") delete draft.sessions[sessionId];
      else draft.sessions[sessionId] = {activity, notices: [], setupStep: null};
    });
    this.refreshView();
  }

  private matching(include: (record: SessionSummary) => boolean): SessionSummary[] {
    return [...this.records.values()].filter(include).toSorted((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt.localeCompare(left.updatedAt));
  }

  private window(projectPath: string, depth: number) {
    return {depth, loading: false, items: this.matching((session) => session.projectPath === projectPath), hasMore: false};
  }

  private turnStarts(entries: ChatView["entries"]["items"]): number[] {
    return entries.flatMap((entry, index) => (isTurnEntry(entry) ? [index] : []));
  }

  private showTurns(sessionId: string, count: number): void {
    const session = this.session(sessionId);
    const all = [...session.entries.items, ...session.undone.items];
    const starts = this.turnStarts(all);
    const cut = starts[count] ?? all.length;
    const record = this.record(sessionId);
    this.records.set(sessionId, {...record, conversation: record.conversation + 1});
    this.documents.delete(sessionId);
    this.commit(
      sessionId,
      {
        ...session,
        entries: page(all.slice(0, cut)),
        undone: page(all.slice(cut), cut < all.length ? (all[cut - 1]?.id ?? null) : null),
      },
      "idle"
    );
  }

  /** The drawer on its own, as a queued or steered message shows it: the conversation itself stays the same. */
  private showDrawer(shown: boolean): void {
    const session = this.session(TIMELINE_SESSION_ID);
    const next: ChatView = {...session};

    if (shown) next.pending = [{id: 1, mode: "followUp", revision: 0, preview: "Waiting to be sent"}];
    else delete next.pending;

    this.sessions.set(TIMELINE_SESSION_ID, next);
    this.document(TIMELINE_SESSION_ID).set(next);
  }

  private visibleTurnCount(session: ChatView): number {
    return this.turnStarts(session.entries.items).length;
  }

  private undo(sessionId: string): void {
    const count = this.visibleTurnCount(this.session(sessionId));
    if (count > 0) this.showTurns(sessionId, count - 1);
  }

  private redo(sessionId: string): void {
    const session = this.session(sessionId);
    if (this.turnStarts(session.undone.items).length > 0) this.showTurns(sessionId, this.visibleTurnCount(session) + 1);
  }

  private revertToMessage(sessionId: string, turnId: string): void {
    const session = this.session(sessionId);
    const ids = [...session.entries.items, ...session.undone.items].filter(isTurnEntry).map((entry) => String(entry.id));
    const index = ids.indexOf(turnId);
    if (index < 0) return;
    const visible = this.visibleTurnCount(session);
    this.showTurns(sessionId, index < visible ? index : index + 1);
  }

  private runStart = 0;

  private startStream(sessionId: string, contentParts: readonly UserMessageContentPart[]): void {
    if (this.status === "streaming") return;

    this.activeSessionId = sessionId;
    this.lineCount = 0;
    this.reasoningBreaks = [];
    this.streamTargetLineCount = 0;
    this.status = "streaming";
    const session = this.session(sessionId);
    const userId = this.nextEntryId(session);
    this.runStart = userId;
    this.commit(
      sessionId,
      {
        ...session,
        entries: page([...session.entries.items, ...transcript([userEntry({parts: contentParts})], {firstId: userId})]),
        undone: page([]),
        live: this.streamLive(),
      },
      "running"
    );
  }

  private nextEntryId(session: ChatView): number {
    return Math.max(0, ...[...session.entries.items, ...session.undone.items].map((entry) => entry.id)) + 1;
  }

  private breakForReasoning(): void {
    if (this.status !== "streaming" || this.reasoningBreaks.includes(this.lineCount)) return;

    this.reasoningBreaks.push(this.lineCount);
  }

  private scriptReads(paths: string[]): void {
    const session = this.session(this.activeSessionId);
    const live = runningLive({first: this.runStart});
    const taskId = live.run!.taskId;
    const callId = "script";
    const entries = session.live.tools
      ? session.entries
      : page([
          ...session.entries.items,
          ...transcript([assistantEntry([toolCall(callId, "codemode", {code: "for (const path of files) await tools.read({path});"})])], {firstId: this.nextEntryId(session)}),
        ]);
    live.tools = [{name: "codemode", callId, status: "running", taskId}];
    live.nestedTools = paths.map((path, i) => ({
      parentCallId: callId,
      parentTaskId: taskId,
      taskId: (i + 2) as typeof taskId,
      callId: `script/c${i}`,
      name: "read",
      arguments: {path},
      status: "running",
    }));
    this.commit(this.activeSessionId, {...session, entries, live}, "running");
  }

  private streamLive(): LiveState {
    return runningLive({first: this.runStart, partial: timelineStreamContent({lineCount: this.lineCount, reasoningBreaks: this.reasoningBreaks})});
  }

  private emitLines(additionalLineCount: number): void {
    if (this.status !== "streaming" || additionalLineCount <= 0) return;

    this.streamTargetLineCount += additionalLineCount;
    if (this.streamFrame !== null) return;

    const tick = (): void => {
      if (this.status !== "streaming") return;

      this.lineCount = Math.min(this.lineCount + STREAM_LINES_PER_FRAME, this.streamTargetLineCount);
      this.commit(this.activeSessionId, {...this.session(this.activeSessionId), live: this.streamLive()}, "running");

      if (this.lineCount < this.streamTargetLineCount) {
        this.streamFrame = window.requestAnimationFrame(tick);
        return;
      }

      this.streamFrame = null;
    };

    this.streamFrame = window.requestAnimationFrame(tick);
  }

  private stopPump(): void {
    if (this.streamFrame !== null) window.cancelAnimationFrame(this.streamFrame);
    this.streamFrame = null;
    this.streamTargetLineCount = this.lineCount;
  }

  private settleStream(status: "aborted" | "completed"): void {
    if (this.status !== "streaming") return;

    this.stopPump();
    this.status = status;
    const previous = this.session(this.activeSessionId);
    const answer = assistantEntry(timelineStreamContent({lineCount: Math.max(this.lineCount, 1), reasoningBreaks: this.reasoningBreaks}));
    const next = {
      ...previous,
      entries: page([...previous.entries.items, ...transcript([answer], {firstId: this.nextEntryId(previous)})]),
      live: {},
    };
    this.commit(this.activeSessionId, next, "idle");
  }
}

let sharedClient: RuntimeClient | undefined;

export function getRuntimeClient(): RuntimeClient {
  if (!sharedClient) {
    const timeline = new TimelineServer();
    sharedClient = testRuntimeClient(timeline.facets()).client;
  }
  return sharedClient;
}
