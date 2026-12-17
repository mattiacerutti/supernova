import Switch from "@/components/ui/switch";
import {SettingsGroup, SettingsRow} from "@/features/settings/components/settings-group";
import AutomaticCleanup from "@/features/settings/components/chats/automatic-cleanup";
import ArchivedChats from "@/features/sessions/components/archives/archived-chats";
import {useSettingsStore} from "@/stores/settings-store";

export default function ChatsSection() {
  const defaultRemoval = useSettingsStore((state) => state.deleteWorktreeByDefault);
  const setDefaultRemoval = useSettingsStore((state) => state.setDeleteWorktreeByDefault);
  return (
    <>
      <SettingsGroup title="Deletion">
        <SettingsRow
          title="Delete worktrees by default"
          description="Preselect worktree and branch deletion when manually deleting a chat on this device. You can override it each time."
          control={<Switch aria-label="Delete worktrees by default" checked={defaultRemoval} onCheckedChange={setDefaultRemoval} />}
        />
      </SettingsGroup>
      <SettingsGroup title="Automatic cleanup">
        <AutomaticCleanup />
      </SettingsGroup>
      <SettingsGroup title="Archived chats">
        <ArchivedChats />
      </SettingsGroup>
    </>
  );
}
