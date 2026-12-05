import {local} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export interface RuntimePaths {
  readonly sessionsRoot: string;
  readonly worktreesRoot: string;
}

export const RuntimeConfig = local("supernova.runtime-config", {version: 1, params: {}, members: {paths: json<RuntimePaths>()}});

// Routed before any facet loads, as Chord requires.
export interface SessionHostsControl {
  readonly release: (sessionId: string, options: {readonly abort: boolean}) => Promise<void>;
  /** Pi extensions. */
  readonly reload: () => Promise<void>;
  readonly current: (sessionId: string, generation: number) => boolean;
}

export const SessionHostsNative = nativeRegistry<SessionHostsControl>("supernova.native.session-hosts");
