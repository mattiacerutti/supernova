import type {Facet, FacetHost} from "@earendil-works/chord";
import {defineFacet} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {TerminalList} from "@supernova/contracts/services/workspace/services";
import {ComposerService, TerminalService, WorkspaceFilesService, WorkspaceGitService, WorkspaceService} from "@supernova/contracts/services/workspace/services";
import {PiExtensionsNative} from "@supernova/engine/features/extensions/contract";
import {ProvidersNative} from "@supernova/engine/features/providers/contract";
import {browse, createDirectory} from "@supernova/engine/features/workspace/lib/files/directories";
import {workspaceModels} from "@supernova/engine/features/workspace/operations/models";
import {skillSuggestions} from "@supernova/engine/features/workspace/lib/prompt/suggestions";
import {PromptFilesNative, type Skill, TerminalsNative, TerminalsState} from "@supernova/engine/features/workspace/contract";
import {spawnPty} from "@supernova/engine/features/workspace/lib/terminal/pty";
import {Terminals} from "@supernova/engine/features/workspace/natives/terminal/terminals";
import {Workspace} from "@supernova/engine/features/workspace/natives/workspace";
import {action, method} from "@supernova/engine/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/engine/lib/chord/natives";
import {forbidden, isOwner} from "@supernova/engine/lib/chord/principals";
import {derivedState} from "@supernova/engine/lib/chord/state";

export const workspaceFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveTerminalsState(host);
  serveWorkspaceService(host);
  serveComposer(host);
  serveFiles(host);
  serveGit(host);
  serveTerminalService(host);
});

function serveTerminalsState(host: FacetHost<RuntimePrincipal>): void {
  serveNative(host, TerminalsNative);

  host.serve(TerminalsState, (_params, self) => {
    const list = self.writable<TerminalList>({terminals: {}});

    const terminals = self.open(
      async () => new Terminals({spawnPty, list}),
      (opened) => opened.shutdown()
    );
    self.contribute(TerminalsNative, terminals);

    return {
      list: derivedState(self, [list], ([value]) => value),
      open: (input) => terminals.value.open(input),
      close: async (input) => {
        await terminals.value.close(input);
        return null;
      },
      closeSession: async ({sessionId}) => {
        await terminals.value.closeSession(sessionId);
        return null;
      },
    };
  });
}

function serveWorkspaceService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(WorkspaceService, (_params, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner uses the workspace.");

    const terminals = self.get(TerminalsState, {});

    return {
      terminals: terminals.list,
      openTerminal: method((input, ctx) => terminals.open(input, ctx)),
      closeTerminal: method((input, ctx) => terminals.close(input, ctx)),
      browse: method(browse),
      createDirectory: method(createDirectory),
    };
  });
}

function serveComposer(host: FacetHost<RuntimePrincipal>): void {
  host.serve(ComposerService, ({projectPath, cwd}, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner uses the workspace.");
    const prompts = nativeOf(self, PromptFilesNative);
    const extensions = nativeOf(self, PiExtensionsNative);
    const providers = nativeOf(self, ProvidersNative);
    const workspace = new Workspace(cwd);
    const skills = self.writable<readonly Skill[]>([]);
    self.open(
      () => prompts().watch(cwd, {skills: (items) => skills.set(items)}),
      (held) => held.close()
    );
    return {
      skills: derivedState(self, [skills], ([items]) => skillSuggestions(items)),
      searchFiles: method((input) => workspace.searchFiles(input)),
      models: action(() => workspaceModels(projectPath, extensions(), providers())),
    };
  });
}

function serveFiles(host: FacetHost<RuntimePrincipal>): void {
  host.serve(WorkspaceFilesService, ({path}, principal) => {
    if (!isOwner(principal)) throw forbidden("Only the owner uses the workspace.");
    const workspace = new Workspace(path);
    return {
      list: action(() => workspace.listFiles()),
      read: method((input) => workspace.readFile(input)),
    };
  });
}

function serveGit(host: FacetHost<RuntimePrincipal>): void {
  host.serve(WorkspaceGitService, ({path}, principal) => {
    if (!isOwner(principal)) throw forbidden("Only the owner uses the workspace.");
    const workspace = new Workspace(path);
    return {
      branches: action(() => workspace.listBranches()),
      repositories: action(() => workspace.listRepositories()),
      changes: method((input) => workspace.getChanges(input)),
      diff: method((input) => workspace.getDiffContents(input)),
    };
  });
}

function serveTerminalService(host: FacetHost<RuntimePrincipal>): void {
  host.serve(TerminalService, ({terminalId}, principal, self) => {
    if (!isOwner(principal)) throw forbidden("Only the owner uses terminals.");

    self.get(TerminalsState, {});
    const terminals = nativeOf(self, TerminalsNative);

    const viewers = self.open(
      async () => terminals().hold(terminalId),
      (held) => held.release()
    );

    return {
      channel: action(() => ({token: viewers.value.grant()})),
      resize: method((input) => terminals().resize(terminalId, input)),
      setTheme: method((input) => terminals().setTheme(terminalId, input)),
    };
  });
}
