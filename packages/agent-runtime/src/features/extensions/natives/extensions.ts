import {UpdateExtensionsError} from "@supernova/contracts/services/extensions/procedures";
import type {SessionHostsControl} from "@supernova/agent-runtime/hosts/contract";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";
import type {PiExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";

export interface ExtensionsDeps {
  readonly hosts: Pick<SessionHostsControl, "reload">;
  readonly piExtensions: Pick<PiExtensions, "update">;
}

export class Extensions {
  private readonly deps: ExtensionsDeps;
  private pendingUpdate: Promise<void> | undefined;

  public constructor(deps: ExtensionsDeps) {
    this.deps = deps;
  }

  public async update(): Promise<void> {
    this.pendingUpdate ??= this.runUpdate().finally(() => {
      this.pendingUpdate = undefined;
    });
    try {
      await this.pendingUpdate;
    } finally {
      // Even a partial failure may have replaced packages on disk.
      await this.deps.hosts.reload();
    }
  }

  private async runUpdate(): Promise<void> {
    try {
      await this.deps.piExtensions.update();
    } catch (cause) {
      throw new UpdateExtensionsError({cause, message: errorMessage(cause, "Failed to update extensions.")});
    }
  }
}
