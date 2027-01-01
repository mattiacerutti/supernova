import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import {useSubagent} from "@/features/sessions/api/conversation/subagent";
import SessionTimeline from "@/features/sessions/components/timeline/session-timeline";
import {useComposerContext} from "@/features/sessions/hooks/composer/use-composer";
import {buildCommittedTimelineItems, buildLiveTimelineItems} from "@/features/sessions/lib/timeline/rows/build-session-timeline";

interface SubagentTabProps {
  readonly sessionId: string;
  readonly conversationId: number;
  readonly label: string;
}

export default function SubagentTab(props: SubagentTabProps) {
  const {sessionId, conversationId, label} = props;
  const {session, turns, liveTurn, status, earlier, stop, loadError} = useSubagent(sessionId, conversationId);
  const {models} = useComposerContext();
  if (!session)
    return (
      <p role="status" className="m-auto p-4 text-sm text-ink-muted">
        {loadError ?? "Loading subagent…"}
      </p>
    );
  const active = status !== "idle";
  const {model, thinkingLevel} = session.agent;
  const selected = models.availableModels.find((entry) => entry.id === model?.modelId && entry.providerId === model.provider);
  const fields = [
    ["Model", selected?.name ?? model?.modelId ?? "—"],
    ["Provider", selected?.providerName ?? model?.provider ?? "—"],
    ["Thinking", thinkingLevel ?? "off"],
  ] as const;
  return (
    <section aria-label={`Subagent ${label}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SessionTimeline
        sessionId={sessionId}
        subagentId={conversationId}
        compacting={status === "compacting"}
        earlierHistory={{count: session.entries.remaining, ...earlier}}
        isStreaming={active}
        items={buildCommittedTimelineItems(turns)}
        liveItems={buildLiveTimelineItems({live: active, liveTurn: liveTurn ?? null})}
        streamError={loadError ?? null}
      />
      <footer className="mx-auto mb-11 flex h-23 w-full max-w-conversation shrink-0 flex-col justify-center gap-2 px-5 md:px-8">
        <dl className="flex justify-center gap-x-[min(6%,2rem)] text-xs">
          {fields.map(([title, value]) => (
            <div key={title} className="min-w-0">
              <dt className="text-ink-faint">{title}</dt>
              <dd className="truncate text-ink-muted" title={value}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {active && (
          <IconButton
            label="Stop subagent"
            className="grid size-9 place-items-center self-center rounded-full bg-ink text-ink-inverse transition hover:bg-ink-strong disabled:cursor-default disabled:bg-overlay-pressed disabled:text-ink-muted"
            size="none"
            variant="bare"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            <Icon name="stop" size="md" />
          </IconButton>
        )}
      </footer>
    </section>
  );
}
