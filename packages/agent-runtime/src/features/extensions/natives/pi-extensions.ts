import type {SessionNotice} from "@supernova/contracts/services/catalog/procedures";
import type {Providers} from "@supernova/agent-runtime/features/providers/contract";
import {bridgeExtensions} from "@supernova/agent-runtime/features/extensions/lib/bridge/extensions";
import type {ExtensionsSetup} from "@supernova/agent-runtime/features/extensions/lib/loading/packages";
import {loadPiExtensions, updatePiPackages} from "@supernova/agent-runtime/features/extensions/lib/loading/packages";
import type {SessionExtension} from "@supernova/agent-runtime/features/chat/contract";

export type ExtensionNotice = Pick<SessionNotice, "message" | "extensionPath" | "extensionName">;

export interface SessionExtensions {
  readonly extensions: readonly SessionExtension[];
  readonly start: () => Promise<void>;
  readonly stop: (reason: "quit" | "reload") => Promise<void>;
}

/** Loaded once per project until an update; a failed load is not kept, so the next session tries again. */
export class PiExtensions {
  private readonly setup: ExtensionsSetup;
  private readonly providers: Providers;
  private readonly loaded = new Map<string, Promise<Awaited<ReturnType<typeof loadPiExtensions>>>>();
  /** After an update, these projects' next load must bypass Pi's module cache. */
  private stale = new Set<string>();

  public constructor(input: {readonly root: string; readonly providers: Providers}) {
    this.providers = input.providers;
    this.setup = {root: input.root, registerProvider: (id, layer) => input.providers.registerProvider(id, layer)};
  }

  public async load(projectPath: string): Promise<void> {
    await this.result(projectPath);
  }

  public async forSession(projectPath: string, report: (notice: ExtensionNotice) => void): Promise<SessionExtensions> {
    const loaded = await this.result(projectPath);
    return bridgeExtensions({cwd: projectPath, loaded, providers: this.providers, report});
  }

  public async update(): Promise<void> {
    try {
      await updatePiPackages(this.setup.root);
    } finally {
      // Even a partial failure may have replaced packages on disk.
      this.stale = new Set([...this.stale, ...this.loaded.keys()]);
      this.loaded.clear();
    }
  }

  private result(projectPath: string) {
    let result = this.loaded.get(projectPath);
    if (!result) {
      const fresh = this.stale.delete(projectPath);
      result = loadPiExtensions(this.setup, projectPath, {fresh}).then(async (loaded) => {
        if (loaded.errors.length > 0) throw new Error(loaded.errors.map(({path, error}) => `${path}: ${error}`).join("\n"));
        // A registration builds its provider anew, without the models its last refresh found, so a session opened in a
        // new path, such as a worktree, would not find its selected model.
        await this.providers.refresh({allowNetwork: false});
        return loaded;
      });
      result.catch(() => this.loaded.delete(projectPath));
      this.loaded.set(projectPath, result);
    }
    return result;
  }
}
