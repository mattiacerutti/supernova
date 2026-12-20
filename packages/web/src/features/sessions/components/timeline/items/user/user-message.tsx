import type {UserMessageReferencePart} from "@supernova/contracts/services/chat/schemas";
import type {SessionUserMessage} from "@/features/sessions/types/session-turn";
import Icon from "@/components/ui/icon";
import MessageAttachmentPreview from "@/features/sessions/components/timeline/items/user/message-attachment-preview";
import MessageActions from "@/features/sessions/components/timeline/items/message-actions";
import {textFromComposerContentParts} from "@/features/sessions/lib/composer/editor/composer-content-parts";
import {cn} from "@/lib/cn";

interface UserMessageContentProps {
  readonly children: string;
}

function UserMessageContent(props: UserMessageContentProps) {
  const {children} = props;
  const parts = children.split(/(`[^`]+`)/g);
  const partOccurrences = new Map<string, number>();

  return (
    <span className="whitespace-pre-wrap">
      {parts.map((part) => {
        const occurrence = partOccurrences.get(part) ?? 0;
        partOccurrences.set(part, occurrence + 1);
        const key = `${part}:${occurrence}`;

        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code className="rounded bg-overlay-pressed px-1 py-0.5 font-mono text-xs text-ink" key={key}>
              {part.slice(1, -1)}
            </code>
          );
        }

        return <span key={key}>{part}</span>;
      })}
    </span>
  );
}

interface ReferenceContentPartProps {
  readonly part: UserMessageReferencePart;
}

function ReferenceContentPart(props: ReferenceContentPartProps) {
  const {part} = props;
  const iconName = part.kind === "skill" ? "skill" : part.value.endsWith("/") ? "folder" : "file";

  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap align-baseline leading-[inherit] text-accent-ink">
      <Icon className="relative top-px size-[1em] text-accent-ink" name={iconName} size="xs" />
      <span>{part.name}</span>
    </span>
  );
}

interface UserMessageStructuredContentProps {
  readonly message: SessionUserMessage;
}

function UserMessageStructuredContent(props: UserMessageStructuredContentProps) {
  const {message} = props;
  const textPartOccurrences = new Map<string, number>();

  return (
    <span className="whitespace-pre-wrap">
      {message.contentParts.map((part) => {
        if (part.type === "text") {
          const occurrence = textPartOccurrences.get(part.text) ?? 0;
          textPartOccurrences.set(part.text, occurrence + 1);
          return <UserMessageContent key={`text:${part.text}:${occurrence}`}>{part.text}</UserMessageContent>;
        }

        if (part.type === "attachment") return null;
        return <ReferenceContentPart key={part.id} part={part} />;
      })}
    </span>
  );
}

interface UserMessageProps {
  readonly message: SessionUserMessage;
  readonly onRevertToMessage?: (turnId: string) => void;
  readonly steered?: boolean;
  /** Number of messages behind this bubble. Expanded stacks keep inline actions at depth zero. */
  readonly stackDepth?: number;
}

export default function UserMessage(props: UserMessageProps) {
  const {message, onRevertToMessage, steered, stackDepth} = props;
  const inline = stackDepth !== undefined;
  const depth = stackDepth ?? 0;
  const attachments = message.contentParts.filter((part) => part.type === "attachment");
  const hasContent = message.contentParts.some((part) => part.type !== "attachment" && (part.type === "reference" || part.text.trim().length > 0));
  const copyText = textFromComposerContentParts(message.contentParts);

  const handleRevert = (): void => {
    onRevertToMessage?.(message.id);
  };

  const actions = <MessageActions align="end" inline={inline} copyText={copyText} onRevert={onRevertToMessage ? handleRevert : undefined} timestamp={message.timestamp} />;

  return (
    <article
      className={cn(
        "group/message flex items-center justify-end gap-2",
        inline && "motion-safe:transition-[padding-top] motion-safe:duration-200 motion-safe:ease-out",
        depth === 1 && "pt-1.5",
        depth > 1 && "pt-3"
      )}
    >
      {inline && actions}
      <div className="flex max-w-lg min-w-0 flex-col items-end gap-2">
        {steered && (
          <span className="flex items-center gap-1 px-1 text-xs text-ink-muted">
            <Icon name="corner-left-up" size="xs" />
            Steered
          </span>
        )}

        {attachments.length > 0 && (
          <div className="flex flex-wrap items-end justify-end gap-2">
            {attachments.map((attachment) => (
              <MessageAttachmentPreview attachment={attachment} key={attachment.id} />
            ))}
          </div>
        )}

        <div className="relative max-w-full">
          {depth > 1 && <div aria-hidden className="absolute inset-x-4 -top-3 h-8 rounded-2xl corner-superellipse/1.3 bg-surface-recessed" />}
          {depth > 0 && <div aria-hidden className="absolute inset-x-2 -top-1.5 h-8 rounded-2xl corner-superellipse/1.3 bg-surface-drawer ring-2 ring-surface" />}
          <div
            className={cn(
              "relative rounded-2xl corner-superellipse/1.3 px-3.5 py-2 text-sm leading-relaxed wrap-break-word text-ink",
              depth > 0 ? "bg-surface-recessed ring-2 ring-surface" : "bg-surface-raised",
              !hasContent && "text-ink-muted"
            )}
          >
            {hasContent ? <UserMessageStructuredContent message={message} /> : "(No content)"}
          </div>
        </div>

        {!inline && actions}
      </div>
    </article>
  );
}
