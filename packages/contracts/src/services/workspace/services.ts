import type {Reference} from "@earendil-works/chord";
import {method, nul, remote, str} from "@earendil-works/chord";
import type {Errors} from "@supernova/contracts/lib/errors";
import {json, serverHost} from "@supernova/contracts/lib/protocol";
import type {
  FolderCreateResult,
  FolderSuggestionsListResult,
  ListModelsResult,
  TerminalChannelResult,
  TerminalOpenResult,
  WorkspaceBranchesListResult,
  WorkspaceChangesGetResult,
  WorkspaceDiffContentsGetResult,
  WorkspaceFileReadResult,
  WorkspaceFilesListResult,
  WorkspaceFilesSearchResult,
  WorkspaceRepositoriesListResult,
} from "@supernova/contracts/services/workspace/procedures";
import {
  FolderCreatePayload,
  FolderSuggestionsListPayload,
  TerminalClosePayload,
  TerminalOpenPayload,
  TerminalResizePayload,
  TerminalThemePayload,
  WorkspaceChangesGetPayload,
  WorkspaceDiffContentsGetPayload,
  WorkspaceFileReadPayload,
  WorkspaceFilesSearchPayload,
} from "@supernova/contracts/services/workspace/procedures";
import type {SkillSuggestions, Terminal} from "@supernova/contracts/services/workspace/schemas";
import {TerminalError, TerminalNotFoundError, WorkspaceFileError, WorkspaceGitError} from "@supernova/contracts/services/workspace/schemas";

export interface TerminalList {
  readonly terminals: Readonly<Record<string, Terminal>>;
}

export const WorkspaceService = remote("supernova.service.workspace", {
  version: 5,
  params: {},
  hostAddress: serverHost,
  state: {
    terminals: json<TerminalList>(),
  },
  methods: {
    openTerminal: method(TerminalOpenPayload, json<TerminalOpenResult>()),
    closeTerminal: method(TerminalClosePayload, nul()),
    browse: method(FolderSuggestionsListPayload, json<FolderSuggestionsListResult>()),
    createDirectory: method(FolderCreatePayload, json<FolderCreateResult>()),
  },
});

export const ComposerService = remote("supernova.service.composer", {
  version: 1,
  params: {projectPath: str({min: 1}), cwd: str({min: 1})},
  hostAddress: serverHost,
  state: {skills: json<SkillSuggestions>()},
  methods: {
    searchFiles: method(WorkspaceFilesSearchPayload, json<WorkspaceFilesSearchResult>()),
    models: method(undefined, json<ListModelsResult>()),
  },
});

export const WorkspaceFilesService = remote("supernova.service.workspace-files", {
  version: 2,
  params: {path: str({min: 1})},
  hostAddress: serverHost,
  methods: {
    list: method(undefined, json<WorkspaceFilesListResult>()),
    read: method(WorkspaceFileReadPayload, json<WorkspaceFileReadResult>()),
  },
});

export const WorkspaceGitService = remote("supernova.service.workspace-git", {
  version: 1,
  params: {path: str({min: 1})},
  hostAddress: serverHost,
  methods: {
    branches: method(undefined, json<WorkspaceBranchesListResult>()),
    repositories: method(undefined, json<WorkspaceRepositoriesListResult>()),
    changes: method(WorkspaceChangesGetPayload, json<WorkspaceChangesGetResult>()),
    diff: method(WorkspaceDiffContentsGetPayload, json<WorkspaceDiffContentsGetResult>()),
  },
});

export const WorkspaceErrors = {
  openTerminal: TerminalError,
} satisfies Errors<typeof WorkspaceService>;

export const WorkspaceFilesErrors = {
  list: WorkspaceGitError,
  read: WorkspaceFileError,
} satisfies Errors<typeof WorkspaceFilesService>;

export const WorkspaceGitErrors = {
  branches: WorkspaceGitError,
  changes: WorkspaceGitError,
  diff: WorkspaceFileError,
} satisfies Errors<typeof WorkspaceGitService>;

export type WorkspaceService = Reference<typeof WorkspaceService>;

/** Control only: input and output go over the byte channel `channel` admits. */
export const TerminalService = remote("supernova.service.terminal", {
  version: 5,
  params: {terminalId: str()},
  hostAddress: serverHost,
  methods: {
    channel: method(undefined, json<TerminalChannelResult>()),
    resize: method(TerminalResizePayload, nul()),
    setTheme: method(TerminalThemePayload, nul()),
  },
});

export const TerminalErrors = {
  channel: TerminalNotFoundError,
  resize: TerminalNotFoundError,
  setTheme: TerminalNotFoundError,
} satisfies Errors<typeof TerminalService>;

export type TerminalService = Reference<typeof TerminalService>;
