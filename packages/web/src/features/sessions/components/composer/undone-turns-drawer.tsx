import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {SessionTurn} from "@/features/sessions/types/session-turn";
import MessageDrawer from "@/features/sessions/components/composer/message-drawer";
import type {UIEvent} from "react";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import {cn} from "@/lib/cn";

const SKELETON_TITLE_WIDTHS = ["w-3/5", "w-2/5", "w-1/2"];

function contentPartKey(part: UserMessageContentPart, index: number): string {
  if (part.type === "reference") return part.id;
  if (part.type === "attachment") return part.id;
  return `text-${part.text.slice(0, 20)}-${index}`;
}

interface UndoneTurnTitleProps {
  readonly contentParts: readonly UserMessageContentPart[];
}

function UndoneTurnTitle(props: UndoneTurnTitleProps) {
  const {contentParts} = props;
  const titleParts = contentParts.filter((part) => part.type === "text" || part.type === "reference");
  const hasTitle = titleParts.some((part) => part.type === "reference" || part.text.trim().length > 0);

  if (!hasTitle) return <span className="text-ink-muted">(No content)</span>;

  return (
    <span className="block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
      {titleParts.map((part, index) => {
        if (part.type === "text") return <span key={contentPartKey(part, index)}>{part.text}</span>;

        return (
          <span className="mx-1 inline-flex items-baseline gap-1 whitespace-nowrap align-baseline leading-[inherit] text-accent-ink" key={contentPartKey(part, index)}>
            <Icon className="relative top-px size-[1em] text-accent-ink" name={part.kind === "skill" ? "skill" : part.value.endsWith("/") ? "folder" : "file"} size="xs" />
            <span>{part.name}</span>
          </span>
        );
      })}
    </span>
  );
}

interface LaterUndoneTurns {
  readonly count: number;
  readonly failed: boolean;
  readonly load: () => void;
  readonly retry: () => void;
}

interface UndoneTurnsDrawerProps {
  readonly disabled?: boolean;
  readonly later: LaterUndoneTurns;
  readonly onHeightChange?: (height: number) => void;
  readonly onRevertToMessage: (turnId: string) => void;
  readonly turns: readonly SessionTurn[];
}

export default function UndoneTurnsDrawer(props: UndoneTurnsDrawerProps) {
  const {disabled = false, later, onHeightChange, onRevertToMessage, turns} = props;
  const preview = turns[0];

  const handleListScroll = (event: UIEvent<HTMLDivElement>): void => {
    const list = event.currentTarget;
    if (later.count > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < list.clientHeight) later.load();
  };

  return (
    <MessageDrawer
      kind="rolled back"
      count={turns.length + later.count}
      preview={preview && <UndoneTurnTitle contentParts={preview.userMessage.contentParts} />}
      onHeightChange={onHeightChange}
    >
      <div className="scroll-fade-y max-h-40 space-y-1 overflow-x-hidden overflow-y-auto pr-1 pb-0.5" onScroll={handleListScroll}>
        {turns.map((turn) => {
          const handleRevert = (): void => {
            onRevertToMessage(turn.id);
          };

          return (
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 overflow-hidden px-1 text-sm text-ink" key={turn.id}>
              <div className="min-w-0 flex-1 overflow-hidden truncate whitespace-nowrap leading-relaxed">
                <UndoneTurnTitle contentParts={turn.userMessage.contentParts} />
              </div>
              <Button
                aria-label="Restore rolled back message"
                className="w-auto shrink-0 whitespace-nowrap"
                disabled={disabled}
                onClick={handleRevert}
                size="sm"
                title="Restore this message"
                variant="primary"
              >
                Restore message
              </Button>
            </div>
          );
        })}

        {later.count > 0 &&
          (later.failed ? (
            <p className="flex items-center gap-2 px-1 text-sm text-ink-faint" role="alert">
              Unable to load more messages.
              <Button className="text-ink-muted underline-offset-2 hover:underline" onClick={later.retry} variant="ghost">
                Retry
              </Button>
            </p>
          ) : (
            <div aria-label="Loading more rolled back messages" className="space-y-1" role="status">
              {SKELETON_TITLE_WIDTHS.slice(0, later.count).map((width) => (
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-1 py-1" key={width}>
                  <span className={cn("block h-4 animate-pulse rounded-full bg-overlay-pressed", width)} />
                  <span className="h-4 w-28 animate-pulse rounded-full bg-overlay-pressed" />
                </div>
              ))}
            </div>
          ))}
      </div>
    </MessageDrawer>
  );
}
