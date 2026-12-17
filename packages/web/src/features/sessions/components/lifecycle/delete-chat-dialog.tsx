import {useState} from "react";
import Button from "@/components/ui/button";
import Dialog from "@/components/ui/dialog";
import {useDeleteSession} from "@/features/sessions/api/archives/delete-session";
import {useSessionRecord, useSessionStatus} from "@/features/sessions/hooks/use-session";
import {useSettingsStore} from "@/stores/settings-store";

interface DeleteChatDialogProps {
  readonly sessionId: string;
  readonly projectPath: string;
  readonly title: string;
  readonly archived: boolean;
  readonly worktree: boolean;
  readonly sharedWorktree?: boolean;
  readonly terminals?: number;
  readonly onClose: () => void;
  readonly onDeleted?: () => void;
}

export default function DeleteChatDialog(props: DeleteChatDialogProps) {
  const {sessionId, projectPath, title, archived, worktree, terminals, onClose, onDeleted} = props;
  const record = useSessionRecord(sessionId);
  const shared = props.sharedWorktree ?? record?.sharedWorktree;
  const [removeWorktree, setRemoveWorktree] = useState(() => worktree && !shared && useSettingsStore.getState().deleteWorktreeByDefault);
  const deletion = useDeleteSession(projectPath);
  const {status} = useSessionStatus(sessionId);
  const handleDelete = () =>
    deletion.mutate(
      {sessionId, archived, removeWorktree: removeWorktree && !shared},
      {
        onSuccess: () => {
          onClose();
          onDeleted?.();
        },
      }
    );
  return (
    <Dialog
      open
      title="Delete chat?"
      containerClassName="h-auto max-w-md"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className="flex flex-col gap-4 py-4 text-sm text-ink-muted">
        <p className="break-words">This permanently deletes “{title}” and its checkpoints. This cannot be undone.</p>
        {!!terminals && (
          <p>
            This will stop {terminals} open {terminals === 1 ? "terminal" : "terminals"}.
          </p>
        )}
        {shared && <p>The worktree will be kept because another chat uses it.</p>}
        {worktree && !shared && (
          <label className="flex cursor-pointer items-start gap-2">
            <input type="checkbox" className="mt-1" checked={removeWorktree} onChange={(event) => setRemoveWorktree(event.currentTarget.checked)} />
            <span>
              <span className="block font-medium text-ink">Also delete worktree</span>
              <span className="text-xs">Deletes the worktree and local branch, including uncommitted changes, ignored files and unpushed commits.</span>
            </span>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button className="w-auto px-3 py-1.5" variant="primary" onClick={onClose}>
            Cancel
          </Button>
          <Button className="w-auto px-3 py-1.5 text-danger-ink" variant="primary" disabled={deletion.isPending || status !== "idle"} onClick={handleDelete}>
            Delete chat
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
