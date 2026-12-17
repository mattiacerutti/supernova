import {useState} from "react";
import {useSessionStatus} from "@/features/sessions/hooks/use-session";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import Menu, {MenuItem} from "@/components/ui/menu";
import {useArchiveSession, useTerminalCount} from "@/features/sessions/api/sidebar/archive-session";
import {usePinSession} from "@/features/sessions/api/sidebar/pin-session";
import ArchiveChatDialog from "@/features/sessions/components/lifecycle/archive-chat-dialog";
import DeleteChatDialog from "@/features/sessions/components/lifecycle/delete-chat-dialog";
import {cn} from "@/lib/cn";

interface SessionActionsMenuProps {
  /** For callers that hide competing UI while the menu is open. */
  readonly onOpenChange?: (open: boolean) => void;
  readonly onRename: () => void;
  readonly pinned: boolean;
  readonly triggerClassName?: string;
  readonly projectPath: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly worktree: boolean;
}

export default function SessionActionsMenu(props: SessionActionsMenuProps) {
  const {onOpenChange, onRename, pinned, projectPath, sessionId, sessionTitle, triggerClassName, worktree} = props;

  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<"archive" | "delete" | null>(null);
  const {status, setupStep} = useSessionStatus(sessionId);
  const terminals = useTerminalCount(sessionId);
  const pinSession = usePinSession();
  const archiveSessionMutation = useArchiveSession();

  const handleToggleSessionPinned = (): void => {
    pinSession.mutate({pinned: !pinned, sessionId});
  };

  const handleActionsMenuOpenChange = (open: boolean): void => {
    setActionsMenuOpen(open);
    onOpenChange?.(open);
  };

  const disabled = status !== "idle" || !!setupStep || archiveSessionMutation.isPending;
  const handleClose = () => setDialog(null);
  const handleArchive = () => {
    handleClose();
    archiveSessionMutation.mutate({projectPath, sessionId});
  };

  return (
    <>
      {dialog === "archive" && <ArchiveChatDialog onArchive={handleArchive} onCancel={handleClose} terminals={terminals} disabled={disabled} />}
      {dialog === "delete" && (
        <DeleteChatDialog sessionId={sessionId} projectPath={projectPath} title={sessionTitle} archived={false} worktree={worktree} terminals={terminals} onClose={handleClose} />
      )}
      <Menu
        onOpenChange={handleActionsMenuOpenChange}
        open={actionsMenuOpen}
        trigger={(triggerProps) => (
          <Button {...triggerProps} className={cn("size-7 text-ink-muted hover:text-ink", triggerClassName)} shape="icon" size="md" variant="ghost">
            <Icon name="more-horizontal" size="xs" />
          </Button>
        )}
        triggerLabel={`Chat actions for ${sessionTitle}`}
        sideOffset={2}
        align="start"
      >
        <MenuItem icon={<Icon name="pin" size="xs" />} onClick={handleToggleSessionPinned}>
          {pinned ? "Unpin chat" : "Pin chat"}
        </MenuItem>
        <MenuItem icon={<Icon name="edit" size="xs" />} onClick={onRename}>
          Rename chat
        </MenuItem>
        <MenuItem disabled={disabled} icon={<Icon name="archive" size="xs" />} onClick={() => (terminals ? setDialog("archive") : handleArchive())}>
          Archive chat
        </MenuItem>
        <MenuItem disabled={disabled} className="text-danger-ink" icon={<Icon name="trash" size="xs" />} onClick={() => setDialog("delete")}>
          Delete chat…
        </MenuItem>
      </Menu>
    </>
  );
}
