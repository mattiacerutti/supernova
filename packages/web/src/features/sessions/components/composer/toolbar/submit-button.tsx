import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import type {SessionStatusKind} from "@/features/sessions/lib/session-view";
import type {BusySendAction} from "@/stores/settings-store";

interface SubmitButtonProps {
  readonly status: SessionStatusKind;
  readonly canSubmit: boolean;
  readonly busyAction?: BusySendAction;
  readonly onSubmit: (altKey: boolean) => void;
  readonly onStop?: () => void;
}

export default function SubmitButton(props: SubmitButtonProps) {
  const {status, canSubmit, busyAction, onSubmit, onStop} = props;
  const action = busyAction ?? (status === "streaming" || status === "compacting" || status === "stopping" ? "stop" : "send");
  const stop = action === "stop";

  const {label, icon} = (
    {
      send: {label: "Send message", icon: "send"},
      steer: {label: "Steer", icon: "corner-left-up"},
      queue: {label: "Queue message", icon: "tool-todo"},
      stop: {label: status === "stopping" ? "Stopping" : status === "compacting" ? "Stop compaction" : "Stop streaming", icon: "stop"},
    } as const
  )[action];

  return (
    <IconButton
      label={label}
      className="grid size-9 place-items-center rounded-full bg-ink text-ink-inverse transition hover:bg-ink-strong disabled:cursor-default disabled:bg-overlay-pressed disabled:text-ink-muted"
      disabled={stop ? status === "stopping" : !canSubmit}
      onClick={(event) => (stop ? onStop?.() : onSubmit(event.altKey))}
      size="none"
      variant="bare"
    >
      <Icon name={icon} size="md" />
    </IconButton>
  );
}
