import {useState} from "react";
import type {CleanupPolicy, CleanupPreview} from "@supernova/contracts/services/sessions/procedures";
import Button from "@/components/ui/button";
import Dialog from "@/components/ui/dialog";

interface CleanupDialogProps {
  readonly impact: CleanupPreview;
  readonly policy: CleanupPolicy;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export default function CleanupDialog(props: CleanupDialogProps) {
  const {impact, policy, onCancel, onConfirm} = props;
  const {destructive, archives, deletions, worktrees, terminals} = impact;
  const [final, setFinal] = useState(false);
  const handleContinue = () => {
    if (destructive && !final) setFinal(true);
    else onConfirm();
  };
  const days = destructive ? policy.autoDeleteAfterDays : policy.autoArchiveAfterDays;
  const period = days === 1 ? "1 day" : `${days} days`;
  const action = destructive
    ? policy.autoDeleteFrom === "archived"
      ? `Permanently delete chats after ${period} in the archive.`
      : `Permanently delete unpinned, unarchived chats after ${period} of inactivity.`
    : `Archive unpinned chats after ${period} of inactivity.`;
  return (
    <Dialog
      open
      title={final ? "Confirm permanent deletion" : "Apply automatic cleanup?"}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      containerClassName="h-auto max-w-md"
    >
      <div className="flex flex-col gap-3 py-4 text-sm text-ink-muted" aria-live="polite">
        <p>{action}</p>
        {final ? (
          <p className="text-ink">Conversations and checkpoints will be permanently deleted. This cannot be undone.</p>
        ) : (
          <p>This applies immediately and continues automatically on the server.</p>
        )}
        <div className="space-y-1 text-ink">
          <p>{destructive ? `Chats to delete now: ${deletions}` : `Chats to archive now: ${archives}`}</p>
          {worktrees > 0 && <p>Worktrees and branches to remove: {worktrees}</p>}
          {terminals > 0 && <p>Open terminals to stop: {terminals}</p>}
        </div>
        {destructive && policy.autoDeleteWorktrees && (
          <p className="text-danger-ink">Associated worktrees and local branches will be deleted, including uncommitted changes and unpushed commits. Shared worktrees are kept.</p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button className="w-auto px-3 py-1.5" variant="primary" onClick={onCancel}>
            Cancel
          </Button>
          <Button key={String(final)} className={final ? "w-auto px-3 py-1.5 text-danger-ink" : "w-auto px-3 py-1.5"} variant="primary" onClick={handleContinue}>
            {final ? (deletions ? "Delete and enable" : "Enable automatic deletion") : destructive ? "Continue" : "Enable automatic archiving"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
