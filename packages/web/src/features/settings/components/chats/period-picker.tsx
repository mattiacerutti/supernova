import {RETENTION_DAYS} from "@supernova/contracts/services/sessions/procedures";
import type {CleanupPolicy} from "@supernova/contracts/services/sessions/procedures";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import Menu, {MenuItem} from "@/components/ui/menu";

type Period = CleanupPolicy["autoDeleteAfterDays"];
interface PeriodPickerProps {
  readonly label: string;
  readonly value: Period;
  readonly disabled: boolean;
  readonly onChange: (period: Period) => void;
}

function periodLabel(days: Period): string {
  if (days === null) return "Never";
  if (days === 365) return "1 year";
  return days === 1 ? "1 day" : `${days} days`;
}

export default function PeriodPicker(props: PeriodPickerProps) {
  const {label, value, disabled, onChange} = props;
  return (
    <Menu
      triggerLabel={label}
      className="max-h-80 overflow-y-auto"
      trigger={(trigger) => (
        <Button {...trigger} disabled={disabled} className="w-auto shrink-0 px-3 py-1.5 text-xs" size="sm" variant="filled">
          {periodLabel(value)}
          <Icon name="chevron-down" size="xs" />
        </Button>
      )}
    >
      {[null, ...RETENTION_DAYS].map((days) => (
        <MenuItem
          key={days ?? "never"}
          onClick={() => {
            if (value !== days) onChange(days);
          }}
          trailing={value === days && <Icon name="check" size="xs" />}
        >
          {periodLabel(days)}
          {days === null && " (default)"}
        </MenuItem>
      ))}
    </Menu>
  );
}
