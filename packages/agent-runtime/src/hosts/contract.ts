import {defineDocument, local, obj, str} from "@earendil-works/chord";
import {json} from "@supernova/contracts/lib/protocol";
import {nativeRegistry} from "@supernova/agent-runtime/lib/chord/natives";

export interface RuntimePaths {
  readonly sessionsRoot: string;
  readonly worktreesRoot: string;
}

export const RuntimeConfig = local("supernova.runtime-config", {version: 1, params: {}, members: {paths: json<RuntimePaths>()}});

/** This installation's stable id: pi-ai's `getDeviceId`, which a login that sends it must answer the same every time. */
export const InstallationDoc = defineDocument("id", {
  schema: obj({id: str()}),
  version: 1,
  initial: () => ({id: ""}),
  persist: true,
  checkpointWhen: () => true,
});

export const InstallationData = local("supernova.data.installation", {version: 1, params: {}, members: {id: json<string>()}});

// Routed before any facet loads, as Chord requires.
export interface SessionHostsControl {
  readonly abort: (sessionId: string) => Promise<void>;
  readonly release: (sessionId: string, options: {readonly abort: boolean}) => Promise<void>;
  /** Pi extensions. */
  readonly reload: () => Promise<void>;
  readonly current: (sessionId: string, generation: number) => boolean;
}

export const SessionHostsNative = nativeRegistry<SessionHostsControl>("supernova.native.session-hosts");
