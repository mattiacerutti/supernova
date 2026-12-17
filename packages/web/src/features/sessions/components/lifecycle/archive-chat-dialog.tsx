import Button from "@/components/ui/button";
import Dialog from "@/components/ui/dialog";

interface ArchiveChatDialogProps {
  readonly onArchive: () => void;
  readonly onCancel: () => void;
  readonly terminals: number;
  readonly disabled: boolean;
}

export default function ArchiveChatDialog(props: ArchiveChatDialogProps) {
  const {onArchive, onCancel, terminals, disabled} = props;
  return (
    <Dialog
      containerClassName="h-auto max-w-md"
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open
      title="Archive chat?"
    >
      <div className="flex flex-col gap-5 pb-5 pt-2">
        <p className="text-sm text-ink-muted">
          This will stop {terminals} open {terminals === 1 ? "terminal" : "terminals"}. Restoring the chat won’t restart them.
        </p>
        <div className="flex justify-end gap-2">
          <Button className="w-auto px-3 py-1.5 text-sm" onClick={onCancel} variant="primary">
            Cancel
          </Button>
          <Button className="w-auto px-3 py-1.5 text-sm" disabled={disabled} onClick={onArchive} variant="primary">
            Archive chat
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
