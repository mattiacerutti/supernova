import {useDeferredValue, useState} from "react";
import type {ArchivedSession} from "@supernova/contracts/services/sessions/procedures";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import Menu, {MenuItem} from "@/components/ui/menu";
import SearchField from "@/components/ui/search-field";
import {useListArchives} from "@/features/sessions/api/archives/list-archives";
import {useRestoreSession} from "@/features/sessions/api/archives/restore-session";
import ArchivedConversation from "@/features/sessions/components/archives/archived-conversation";
import DeleteChatDialog from "@/features/sessions/components/lifecycle/delete-chat-dialog";

export default function ArchivedChats() {
  const [text, setText] = useState("");
  const [project, setProject] = useState("");
  const [reading, setReading] = useState<ArchivedSession>();
  const [deleting, setDeleting] = useState<ArchivedSession>();
  const query = useListArchives(useDeferredValue(text.trim()), project);
  const pages = query.data?.pages;
  const sessions = pages?.flatMap((page) => page.sessions) ?? [];
  const restore = useRestoreSession();
  const handleRestore = (id: string) => restore.mutate(id, {onSuccess: () => setReading(undefined)});
  return (
    <div className="px-3 text-sm sm:px-4">
      <SearchField
        aria-label="Search archived chats"
        placeholder="Search by title…"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        trailing={
          <Menu
            triggerLabel="Filter by project"
            className="max-h-72 max-w-sm overflow-y-auto"
            trigger={(trigger) => (
              <Button {...trigger} variant="filled" size="sm" className="w-auto max-w-48 px-3 py-1.5 text-xs">
                <span className="truncate">{project || "All projects"}</span>
                <Icon name="chevron-down" size="xs" />
              </Button>
            )}
          >
            {["", ...(pages?.[0]?.projects ?? [])].map((path) => (
              <MenuItem key={path} onClick={() => setProject(path)} trailing={project === path && <Icon name="check" size="xs" />}>
                {path || "All projects"}
              </MenuItem>
            ))}
          </Menu>
        }
      />
      {query.isPending ? (
        <p className="py-5 text-ink-muted">Loading archives…</p>
      ) : query.isError ? (
        <div role="alert" className="flex items-center gap-3 py-4">
          Couldn't load archives.
          <Button className="w-auto px-3" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        sessions.length === 0 && <p className="py-5 text-ink-muted">{project || text ? "No matching chats." : "No archived chats yet."}</p>
      )}
      {sessions.map((session) => (
        <div key={session.id} className="flex items-center gap-2 border-b border-border-muted py-2">
          <Button className="min-w-0 flex-1 justify-start px-2 py-1.5 text-left" variant="ghost" onClick={() => setReading(session)}>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{session.title}</span>
              <span className="block truncate text-xs text-ink-muted">
                Archived {new Date(session.archivedAt).toLocaleDateString()} · {session.projectPath}
              </span>
            </span>
          </Button>
          <Button aria-label={`Restore ${session.title}`} title="Restore chat" shape="icon" variant="ghost" onClick={() => handleRestore(session.id)} disabled={restore.isPending}>
            <Icon name="undo" size="sm" />
          </Button>
          <Button aria-label={`Delete ${session.title}`} title="Delete chat" shape="icon" variant="ghost" onClick={() => setDeleting(session)}>
            <Icon name="trash" size="sm" />
          </Button>
        </div>
      ))}
      {query.hasNextPage && (
        <Button className="my-2 py-2" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
          Load more
        </Button>
      )}
      {reading && (
        <ArchivedConversation session={reading} onClose={() => setReading(undefined)} onRestore={() => handleRestore(reading.id)} onDelete={() => setDeleting(reading)} />
      )}
      {deleting && (
        <DeleteChatDialog
          sessionId={deleting.id}
          projectPath={deleting.projectPath}
          title={deleting.title}
          archived
          worktree={!!deleting.worktree}
          sharedWorktree={!!deleting.sharedWorktree}
          onClose={() => setDeleting(undefined)}
          onDeleted={() => setReading(undefined)}
        />
      )}
    </div>
  );
}
