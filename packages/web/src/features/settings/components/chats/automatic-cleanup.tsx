import {useState} from "react";
import type {CleanupPolicy, CleanupPreview} from "@supernova/contracts/services/sessions/procedures";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import Menu, {MenuItem} from "@/components/ui/menu";
import Switch from "@/components/ui/switch";
import {useCleanup} from "@/features/settings/api/chats/cleanup";
import {SettingsRow} from "@/features/settings/components/settings-group";
import PeriodPicker from "@/features/settings/components/chats/period-picker";
import CleanupDialog from "@/features/settings/components/chats/cleanup-dialog";

export default function AutomaticCleanup() {
  const {settings, preview, confirm} = useCleanup();
  const [pending, setPending] = useState<{policy: CleanupPolicy; impact: CleanupPreview}>();
  if (!settings) return <p className="px-4 py-3 text-sm text-ink-muted">Loading cleanup settings…</p>;
  const {policy, revision, report} = settings;
  const {autoArchiveAfterDays, autoDeleteAfterDays, autoDeleteFrom, autoDeleteWorktrees} = policy;
  const disabled = preview.isPending || confirm.isPending;
  const handleConfirm = (impact: CleanupPreview) => {
    setPending(undefined);
    confirm.mutate(impact);
  };
  const handleChange = (change: Partial<CleanupPolicy>) => {
    const next = {...policy, ...change};
    preview.mutate(
      {policy: next, revision},
      {
        onSuccess: (impact) => {
          if (impact.disabling) handleConfirm(impact);
          else setPending({policy: next, impact});
        },
      }
    );
  };
  const scope = autoDeleteFrom === "archived" ? "Archived chats" : "Unarchived chats";
  return (
    <>
      <SettingsRow
        title="Archive inactive chats"
        description="Move inactive chats to the archive. Pinned chats are excluded."
        control={<PeriodPicker disabled={disabled} label="Archive inactive chats" value={autoArchiveAfterDays} onChange={(value) => handleChange({autoArchiveAfterDays: value})} />}
      />
      <SettingsRow
        title="Delete chats automatically"
        description={`Permanently delete ${scope.toLowerCase()} and their checkpoints.`}
        control={
          <PeriodPicker disabled={disabled} label="Delete chats automatically" value={autoDeleteAfterDays} onChange={(value) => handleChange({autoDeleteAfterDays: value})} />
        }
      />
      {autoDeleteAfterDays !== null && (
        <>
          <SettingsRow
            title="Delete from"
            description={
              autoDeleteFrom === "archived"
                ? "Count from when each chat was archived, including pinned chats."
                : "Count from the last conversation activity. Pinned chats are excluded."
            }
            control={
              <Menu
                triggerLabel="Delete from"
                trigger={(trigger) => (
                  <Button {...trigger} disabled={disabled} className="w-auto shrink-0 px-3 py-1.5 text-xs" size="sm" variant="filled">
                    {scope}
                    <Icon name="chevron-down" size="xs" />
                  </Button>
                )}
              >
                {(["archived", "unarchived"] as const).map((value) => (
                  <MenuItem
                    key={value}
                    onClick={() => {
                      if (autoDeleteFrom !== value) handleChange({autoDeleteFrom: value});
                    }}
                    trailing={autoDeleteFrom === value && <Icon name="check" size="xs" />}
                  >
                    {value === "archived" ? "Archived chats" : "Unarchived chats"}
                  </MenuItem>
                ))}
              </Menu>
            }
          />
          <SettingsRow
            title="Delete associated worktrees"
            description="Also delete worktrees and local branches, including uncommitted changes and unpushed commits."
            control={
              <Switch
                disabled={disabled}
                aria-label="Delete associated worktrees"
                checked={autoDeleteWorktrees}
                onCheckedChange={(value) => handleChange({autoDeleteWorktrees: value})}
              />
            }
          />
        </>
      )}
      <p className="px-4 text-xs leading-relaxed text-ink-muted">Running chats are skipped. Open terminals don't count as activity and will be stopped during cleanup.</p>
      {report && (
        <p role="status" className="px-4 text-xs text-danger-ink">
          {report}
        </p>
      )}
      {pending && <CleanupDialog impact={pending.impact} policy={pending.policy} onCancel={() => setPending(undefined)} onConfirm={() => handleConfirm(pending.impact)} />}
    </>
  );
}
