import type {Terminals} from "@supernova/agent-runtime/features/workspace/contract";
import type {CheckpointStore} from "@supernova/agent-runtime/features/chat/contract";
import type {SessionHostsControl} from "@supernova/agent-runtime/hosts/contract";
import type {Sessions} from "@supernova/agent-runtime/features/sessions/natives/sessions";
import type {SessionStatus} from "@supernova/agent-runtime/features/sessions/natives/session-status";

export interface OperationDeps {
  readonly sessions: () => Sessions;
  readonly status: () => SessionStatus;
  readonly hosts: () => SessionHostsControl;
  readonly checkpoints: () => CheckpointStore;
  readonly terminals: () => Terminals;
  readonly worktreesRoot: () => string;
}
