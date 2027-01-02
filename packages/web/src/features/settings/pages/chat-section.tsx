import {detectPlatform} from "@tanstack/react-hotkeys";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import Menu, {MenuItem} from "@/components/ui/menu";
import {SettingsGroup, SettingsRow} from "@/features/settings/components/settings-group";
import {useSettingsStore} from "@/stores/settings-store";

const labels = {steer: "Steer", queue: "Queue"};
const modifier = detectPlatform() === "mac" ? "Option" : "Alt";

export default function ChatSection() {
  const action = useSettingsStore((state) => state.busySendAction);
  const setAction = useSettingsStore((state) => state.setBusySendAction);

  return (
    <SettingsGroup title="Composer">
      <SettingsRow
        title="When the agent is working"
        description={
          action === "steer"
            ? `Enter steers the current response. Hold ${modifier} to queue a follow-up instead.`
            : `Enter queues a follow-up. Hold ${modifier} to steer the current response instead.`
        }
        control={
          <Menu
            triggerLabel={`When the agent is working: ${labels[action]}`}
            trigger={(triggerProps) => (
              <Button {...triggerProps} className="w-auto shrink-0 px-3 py-1.5 text-xs" size="sm" variant="filled">
                {labels[action]}
                <Icon name="chevron-down" size="xs" />
              </Button>
            )}
          >
            {(["steer", "queue"] as const).map((option) => (
              <MenuItem key={option} onClick={() => setAction(option)} trailing={action === option && <Icon name="check" size="xs" />}>
                {labels[option]}
              </MenuItem>
            ))}
          </Menu>
        }
      />
    </SettingsGroup>
  );
}
