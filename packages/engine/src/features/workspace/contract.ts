import {local, method, nul} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import type {TerminalOpenResult} from "@supernova/contracts/services/workspace/procedures";
import {TerminalClosePayload, TerminalOpenPayload} from "@supernova/contracts/services/workspace/procedures";
import type {TerminalList} from "@supernova/contracts/services/workspace/services";
import type {Resources} from "@supernova/engine/features/workspace/lib/prompt/resources";
import type {Terminals} from "@supernova/engine/features/workspace/natives/terminal/terminals";
import {nativeRegistry} from "@supernova/engine/lib/chord/natives";

export const TerminalsState = local("supernova.state.terminals", {
  version: 1,
  params: {},
  members: {
    list: json<TerminalList>(),
    open: method(TerminalOpenPayload, json<TerminalOpenResult>()),
    close: method(TerminalClosePayload, nul()),
    closeSession: method(json<{readonly sessionId: string}>(), nul()),
  },
});
export const TerminalsNative = nativeRegistry<Terminals>("supernova.native.terminals");

export type {Resources, Skill, ProjectResources} from "@supernova/engine/features/workspace/lib/prompt/resources";
export {createResources} from "@supernova/engine/features/workspace/lib/prompt/resources";
export {createWorktree, removeWorktree} from "@supernova/engine/features/workspace/lib/git/worktrees";

export const WorkspaceResourcesNative = nativeRegistry<Resources>("supernova.native.workspace-resources");
