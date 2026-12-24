import {method, nul, remote, str} from "@earendil-works/chord";
import {type Errors, errorUnion} from "@supernova/contracts/lib/errors";
import {SendCancelledError} from "@supernova/contracts/services/chat/procedures";
import {json, serverHost} from "@supernova/contracts/lib/protocol";
import type {ArchiveSessionResult, SearchSessionsResult, SessionActivity, SessionNotice, SessionSetupStep} from "@supernova/contracts/services/catalog/procedures";
import {ArchiveSessionError, CreateSessionError, ForkSessionError, RenameSessionError} from "@supernova/contracts/services/catalog/procedures";
import {
  ArchiveSessionPayload,
  CreateSessionPayload,
  ForkSessionPayload,
  HideProjectPayload,
  SelectSessionPayload,
  LoadMoreProjectPayload,
  RenameSessionPayload,
  SearchSessionsPayload,
  PinSessionPayload,
  SessionIdPayload,
  SessionReport,
  ShowProjectPayload,
} from "@supernova/contracts/services/catalog/procedures";
import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";

export type ListedSession = SessionSummary & {readonly projectPath: string};

export interface ProjectWindow {
  readonly depth: number;
  /** Not yet queried at this depth: `items` are the previous depth's. */
  readonly loading: boolean;
  readonly items: readonly ListedSession[];
  readonly hasMore: boolean;
}

export interface CatalogView {
  readonly projects: Readonly<Record<string, ProjectWindow>>;
  readonly open: ListedSession | null;
}

/** Every browser shares the owner principal, so `clientId` keeps one tab's view from another's. */
export const CatalogService = remote("supernova.service.catalog", {
  version: 8,
  params: {clientId: str()},
  hostAddress: serverHost,
  state: {view: json<CatalogView>(), statuses: json<SessionStatuses>()},
  methods: {
    showProject: method(ShowProjectPayload, nul()),
    hideProject: method(HideProjectPayload, nul()),
    loadMore: method(LoadMoreProjectPayload, nul()),
    select: method(SelectSessionPayload, nul()),

    create: method(CreateSessionPayload, nul()),
    abort: method(SessionIdPayload, nul()),
    fork: method(ForkSessionPayload, json<ListedSession>()),
    rename: method(RenameSessionPayload, nul()),
    pin: method(PinSessionPayload, nul()),
    archive: method(ArchiveSessionPayload, json<ArchiveSessionResult>()),
    search: method(SearchSessionsPayload, json<SearchSessionsResult>()),
  },
});

export const CatalogErrors = {
  create: errorUnion(CreateSessionError, SendCancelledError),
  fork: ForkSessionError,
  rename: RenameSessionError,
  archive: ArchiveSessionError,
} satisfies Errors<typeof CatalogService>;

export interface SessionStatusEntry {
  readonly activeTurnSentAt?: string;
  readonly activity: SessionActivity;
  readonly setupStep: SessionSetupStep | null;
  readonly notices: readonly SessionNotice[];
}

export interface SessionStatuses {
  readonly sessions: Readonly<Record<string, SessionStatusEntry>>;
}

export const SessionReportsService = remote("supernova.service.session-reports", {
  version: 6,
  params: {},
  hostAddress: serverHost,

  methods: {report: method(SessionReport, nul())},
  ticks: {
    worker: {gives: ["report"]},
  },
});
