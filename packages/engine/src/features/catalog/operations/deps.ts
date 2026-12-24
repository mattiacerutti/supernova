import type {SessionHostsControl} from "@supernova/engine/hosts/contract";
import type {Catalog} from "@supernova/engine/features/catalog/natives/catalog";
import type {SessionStatus} from "@supernova/engine/features/catalog/natives/session-status";

export interface OperationDeps {
  readonly catalog: () => Catalog;
  readonly status: () => SessionStatus;
  readonly starting: () => Map<string, () => void>;
  readonly hosts: () => SessionHostsControl;
  readonly worktreesRoot: () => string;
}
