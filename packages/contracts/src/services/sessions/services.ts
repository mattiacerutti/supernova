import {method, nul, remote, str} from "@earendil-works/chord";
import type {Errors} from "@supernova/contracts/lib/errors";
import {json, serverHost} from "@supernova/contracts/lib/protocol";
import type {
  ArchiveSessionResult,
  CleanupPreview,
  CleanupState,
  DeleteSessionResult,
  ListArchivesResult,
  ListComposerSuggestionsResult,
  ListModelsResult,
  SearchSessionsResult,
  SessionActivity,
  SessionNotice,
  SessionSetupStep,
} from "@supernova/contracts/services/sessions/procedures";
import {ArchiveSessionError, CreateSessionError, ForkSessionError, RenameSessionError} from "@supernova/contracts/services/sessions/procedures";
import {
  ArchiveSessionPayload,
  CleanupChange,
  ConfirmCleanup,
  DeleteSessionPayload,
  ListArchivesPayload,
  ReadArchivePayload,
  SessionIdPayload,
  CreateSessionPayload,
  ForkSessionPayload,
  HideProjectPayload,
  OpenSessionPayload,
  ListComposerSuggestionsPayload,
  ListModelsPayload,
  LoadMoreProjectPayload,
  RenameSessionPayload,
  SearchSessionsPayload,
  PinSessionPayload,
  SessionReport,
  ShowProjectPayload,
} from "@supernova/contracts/services/sessions/procedures";
import type {ChatEntries} from "@supernova/contracts/services/chat/schemas";
import type {SessionSummary} from "@supernova/contracts/services/sessions/schemas";

export type ListedSession = SessionSummary & {readonly projectPath: string};

export interface ProjectWindow {
  readonly depth: number;
  /** Not yet queried at this depth: `items` are the previous depth's. */
  readonly loading: boolean;
  readonly items: readonly ListedSession[];
  readonly hasMore: boolean;
}

export interface SessionsView {
  readonly archivedCount?: number;
  readonly projects: Readonly<Record<string, ProjectWindow>>;
  readonly open: ListedSession | null;
  readonly closed?: {readonly sessionId: string; readonly projectPath: string; readonly deleted: boolean};
}

/** Every browser shares the owner principal, so `clientId` keeps one tab's view from another's. */
export const SessionsService = remote("supernova.service.sessions", {
  version: 8,
  params: {clientId: str()},
  hostAddress: serverHost,
  state: {view: json<SessionsView>()},
  methods: {
    showProject: method(ShowProjectPayload, nul()),
    hideProject: method(HideProjectPayload, nul()),
    loadMore: method(LoadMoreProjectPayload, nul()),
    openSession: method(OpenSessionPayload, nul()),
    closeSession: method(undefined, nul()),
    create: method(CreateSessionPayload, nul()),
    fork: method(ForkSessionPayload, json<ListedSession>()),
    rename: method(RenameSessionPayload, nul()),
    pin: method(PinSessionPayload, nul()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
    restore: method(SessionIdPayload, nul()),
    delete: method(DeleteSessionPayload, json<DeleteSessionResult>()),
    listArchives: method(ListArchivesPayload, json<ListArchivesResult>()),
    readArchive: method(ReadArchivePayload, json<ChatEntries>()),
    search: method(SearchSessionsPayload, json<SearchSessionsResult>()),
    listModels: method(ListModelsPayload, json<ListModelsResult>()),
    listComposerSuggestions: method(ListComposerSuggestionsPayload, json<ListComposerSuggestionsResult>()),
  },
});

export const CleanupService = remote("supernova.service.cleanup", {
  version: 1,
  params: {},
  hostAddress: serverHost,
  state: {settings: json<CleanupState>()},
  methods: {
    preview: method(CleanupChange, json<CleanupPreview>()),
    confirm: method(ConfirmCleanup, nul()),
  },
});

export const SessionsErrors = {
  create: CreateSessionError,
  fork: ForkSessionError,
  rename: RenameSessionError,
  archive: ArchiveSessionError,
} satisfies Errors<typeof SessionsService>;

export interface SessionStatusEntry {
  readonly activeTurnSentAt?: string;
  readonly activity: SessionActivity;
  readonly setupStep: SessionSetupStep | null;
  readonly notices: readonly SessionNotice[];
}

export interface SessionStatuses {
  readonly sessions: Readonly<Record<string, SessionStatusEntry>>;
}

export const SessionStatusService = remote("supernova.service.session-status", {
  version: 5,
  params: {},
  hostAddress: serverHost,
  state: {statuses: json<SessionStatuses>()},
  methods: {report: method(SessionReport, nul())},
  ticks: {
    owner: {gives: ["statuses"]},
    worker: {gives: ["report"]},
  },
});
