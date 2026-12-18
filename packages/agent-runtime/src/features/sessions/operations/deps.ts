import type {SessionHostsControl} from "@supernova/agent-runtime/hosts/contract";
import type {Sessions} from "@supernova/agent-runtime/features/sessions/natives/sessions";
import type {SessionStatus} from "@supernova/agent-runtime/features/sessions/natives/session-status";

export interface OperationDeps {
  readonly sessions: () => Sessions;
  readonly status: () => SessionStatus;
  readonly starting: () => Map<string, () => void>;
  readonly hosts: () => SessionHostsControl;
  readonly worktreesRoot: () => string;
}
