import type {ArchivedSession} from "@supernova/contracts/services/sessions/procedures";
import Button from "@/components/ui/button";
import Dialog from "@/components/ui/dialog";
import {useReadArchive} from "@/features/sessions/api/archives/read-archive";
import SessionTimeline from "@/features/sessions/components/timeline/session-timeline";
import {buildSessionTurns} from "@/features/sessions/lib/timeline/turns/build-turns";
import {buildCommittedTimelineItems} from "@/features/sessions/lib/timeline/rows/build-session-timeline";

interface ArchivedConversationProps {
  readonly session: ArchivedSession;
  readonly onClose: () => void;
  readonly onRestore: () => void;
  readonly onDelete: () => void;
}

export default function ArchivedConversation(props: ArchivedConversationProps) {
  const {session, onClose, onRestore, onDelete} = props;
  const history = useReadArchive(session.id);
  const pages = history.data?.pages;
  const count = pages?.at(-1)?.remaining ?? 0;
  const items = pages?.toReversed().flatMap((entries) => buildCommittedTimelineItems(buildSessionTurns({entries, live: {}}).turns)) ?? [];
  const handleLoad = () => {
    if (!history.isFetching && history.hasNextPage) void history.fetchNextPage();
  };
  return (
    <Dialog
      open
      title={<span className="line-clamp-1 break-all">{session.title}</span>}
      containerClassName="h-5/6 w-11/12 max-w-4xl"
      className="h-full"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {history.isPending ? (
        <p className="m-auto text-sm text-ink-muted">Loading conversation…</p>
      ) : !pages ? (
        <p role="alert" className="m-auto text-sm text-danger-ink">
          Couldn't read this chat. {history.error?.message}
        </p>
      ) : (
        <SessionTimeline
          sessionId={session.id}
          items={items}
          liveItems={[]}
          isStreaming={false}
          compacting={false}
          streamError={null}
          earlierHistory={{count, load: handleLoad, retry: handleLoad, failed: history.isFetchNextPageError}}
        />
      )}
      <div className="flex shrink-0 items-center gap-2 border-t border-border-muted py-3 text-sm text-ink-muted">
        <span className="mr-auto">Archived · Read only</span>
        <Button variant="ghost" className="w-auto px-3 text-danger-ink" onClick={onDelete}>
          Delete chat
        </Button>
        <Button className="w-auto px-3" variant="filled" onClick={onRestore}>
          Restore chat
        </Button>
      </div>
    </Dialog>
  );
}
