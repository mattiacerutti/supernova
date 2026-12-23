import type {ConnectionState, Contract, Host, ParamsOf} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {SettingsService} from "@supernova/contracts/services/settings/services";
import {ExtensionsService} from "@supernova/contracts/services/extensions/services";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {CatalogService} from "@supernova/contracts/services/catalog/services";
import {TerminalService, WorkspaceService} from "@supernova/contracts/services/workspace/services";
import type {OwnerOf} from "@/runtime/references";
import {asOwner} from "@/runtime/references";

const context = BACKGROUND_CONTEXT;

type Members<C extends Contract> = Omit<OwnerOf<C>, "granted" | "state" | "retry" | "release">;

export type SettingsOwner = Members<typeof SettingsService>;
export type ExtensionsOwner = Members<typeof ExtensionsService>;
export type WorkspaceOwner = Members<typeof WorkspaceService>;
export type CatalogOwner = Members<typeof CatalogService>;
export type ChatOwner = Members<typeof ChatService>;
export type TerminalOwner = Members<typeof TerminalService>;

export interface RuntimeClient {
  readonly host: Host<RuntimePrincipal>;
  readonly settings: SettingsOwner;
  readonly extensions: ExtensionsOwner;
  readonly workspace: WorkspaceOwner;
  readonly catalog: CatalogOwner;
  terminalSocketUrl(token: string): string;
  onConnectionChange(listener: (state: ConnectionState) => void): () => void;
  dispose(): Promise<void>;
}

interface RuntimeConnection {
  readonly connect: (onState: (state: ConnectionState) => void) => () => void;
  readonly terminalSocketUrl: (token: string) => string;
}

export function runtimeClient(host: Host<RuntimePrincipal>, {connect, terminalSocketUrl}: RuntimeConnection): RuntimeClient {
  const listeners = new Set<(state: ConnectionState) => void>();
  const stop = connect((state) => {
    for (const listener of [...listeners]) listener(state);
  });
  void host.load([], context);

  const held = new Map<string, unknown>();
  const service = <C extends Contract>(Type: C, params: ParamsOf<C>): Members<C> => {
    let ref = held.get(Type.name) as Members<C> | undefined;
    if (!ref) {
      ref = asOwner(host.hold(Type, params, context));
      held.set(Type.name, ref);
    }
    return ref;
  };
  const clientId = crypto.randomUUID();

  return {
    host,
    get settings() {
      return service(SettingsService, {});
    },
    get extensions() {
      return service(ExtensionsService, {});
    },
    get workspace() {
      return service(WorkspaceService, {});
    },
    get catalog() {
      return service(CatalogService, {clientId});
    },
    terminalSocketUrl,
    onConnectionChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async dispose() {
      stop();
      await host.close(context);
    },
  };
}
