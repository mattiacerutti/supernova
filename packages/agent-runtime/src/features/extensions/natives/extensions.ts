import {UpdateExtensionsError} from "@supernova/contracts/services/extensions/procedures";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";
import type {PiExtensions} from "@supernova/agent-runtime/features/extensions/natives/pi-extensions";

export interface ExtensionsDeps {
  readonly piExtensions: Pick<PiExtensions, "update">;
}

export class Extensions {
  private readonly deps: ExtensionsDeps;
  private pendingUpdate: Promise<void> | undefined;

  public constructor(deps: ExtensionsDeps) {
    this.deps = deps;
  }

  public update(): Promise<void> {
    this.pendingUpdate ??= this.runUpdate().finally(() => {
      this.pendingUpdate = undefined;
    });
    return this.pendingUpdate;
  }

  private async runUpdate(): Promise<void> {
    try {
      await this.deps.piExtensions.update();
    } catch (cause) {
      throw new UpdateExtensionsError({cause, message: errorMessage(cause, "Failed to update extensions.")});
    }
  }
}
