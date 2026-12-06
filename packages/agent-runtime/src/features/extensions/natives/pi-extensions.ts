import type {SessionNotice} from "@supernova/contracts/services/sessions/procedures";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/contract";
import {bridgeExtensions} from "@supernova/agent-runtime/features/extensions/lib/bridge";
import type {ExtensionsSetup} from "@supernova/agent-runtime/features/extensions/lib/load";
import {loadPiExtensions, updatePiPackages} from "@supernova/agent-runtime/features/extensions/lib/load";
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
  private readonly modelRuntime: ModelRuntime;
  private readonly loaded = new Map<string, Promise<Awaited<ReturnType<typeof loadPiExtensions>>>>();
  /** After an update, these projects' next load must bypass Pi's module cache. */
  private stale = new Set<string>();

  public constructor(input: {readonly root: string; readonly modelRuntime: ModelRuntime}) {
    this.modelRuntime = input.modelRuntime;
    this.setup = {root: input.root, registerProvider: (id, config) => input.modelRuntime.registerExtensionProvider(id, config)};
  }

  public async load(projectPath: string): Promise<void> {
    await this.result(projectPath);
  }

  public async forSession(projectPath: string, report: (notice: ExtensionNotice) => void): Promise<SessionExtensions> {
    const loaded = await this.result(projectPath);
    return bridgeExtensions({cwd: projectPath, loaded, modelRuntime: this.modelRuntime, report});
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
      result = loadPiExtensions(this.setup, projectPath, {fresh}).then((loaded) => {
        if (loaded.errors.length > 0) throw new Error(loaded.errors.map(({path, error}) => `${path}: ${error}`).join("\n"));
        return loaded;
      });
      result.catch(() => this.loaded.delete(projectPath));
      this.loaded.set(projectPath, result);
    }
    return result;
  }
}
