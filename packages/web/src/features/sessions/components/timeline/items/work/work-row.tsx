import {useContext, useState} from "react";
import type {CSSProperties, ReactNode} from "react";
import Icon from "@/components/ui/icon";
import type {IconName} from "@/components/ui/icon";
import ToolTitle from "@/features/sessions/components/timeline/items/work/tool-title";
import OpenSubagentButton from "@/features/workspace/components/open-subagent-button";
import {TimelineSessionContext, useWorkExpansion} from "@/features/sessions/hooks/use-work-expansion";
import {toolIcon, type ToolView} from "@/features/sessions/lib/timeline/work/tool-details";
import type {SessionToolCall} from "@/features/sessions/types/session-turn";
import {cn} from "@/lib/cn";

/** Row geometry (px); the rail is drawn from these so trunk, elbow, and icon line up at any row height. */
const ROW_HEIGHT = 32;
const TRUNK_X = 4;
const BEND_RADIUS = 6;
const BRANCH_END_X = 26;
const ICON_LEFT = 30;
const ICON_SIZE = 14;
const GUTTER_WIDTH = 54;
/** Half-pixel so the 1px horizontal leg lands on one pixel row, like the trunk. */
const BEND_Y = ROW_HEIGHT / 2 - BEND_RADIUS + 0.5;
const BRANCH_LENGTH = (Math.PI / 2) * BEND_RADIUS + (BRANCH_END_X - TRUNK_X - BEND_RADIUS);

/** The first trunk has no continuation above it, but all elbows and titles reveal together. */
const CONTINUATION_DURATION = 55;
const FIRST_TRUNK = [0, 107] as const;
const NEXT_TRUNK = [CONTINUATION_DURATION, 52] as const;
const BRANCH = [97, 383] as const;

function phase(delay: number | undefined, [offset, duration]: readonly [number, number]): CSSProperties | undefined {
  if (delay === undefined) return undefined;
  return {animationDelay: `${delay + offset}ms`, animationDuration: `${duration}ms`};
}

interface RailProps {
  readonly continues: boolean;
  readonly continuationDelay: number | undefined;
  readonly error: boolean;
  readonly hasPredecessor: boolean;
  readonly icon: IconName;
  readonly revealDelay: number | undefined;
}

function Rail(props: RailProps) {
  const {continues, continuationDelay, error, hasPredecessor, icon, revealDelay} = props;
  const animate = revealDelay !== undefined;

  // Translucency on the SVG as a whole, so overlapping strokes at the elbow do not sum brighter.
  return (
    <div aria-hidden="true" className="relative shrink-0 self-stretch" style={{width: GUTTER_WIDTH}}>
      <svg
        className="absolute inset-0 size-full overflow-visible text-ink opacity-12 [transform-box:view-box] *:motion-reduce:animate-none"
        fill="none"
        preserveAspectRatio="none"
        stroke="currentColor"
        strokeWidth={1}
      >
        <line
          className={cn(animate && "animate-work-rail-grow")}
          style={{...phase(revealDelay, hasPredecessor ? NEXT_TRUNK : FIRST_TRUNK), transformOrigin: `${TRUNK_X}px 0`}}
          x1={TRUNK_X}
          x2={TRUNK_X}
          y1={0}
          y2={BEND_Y}
        />
        {continues && (
          <line
            className={cn(continuationDelay !== undefined && "animate-work-rail-grow")}
            style={{...phase(continuationDelay, [0, CONTINUATION_DURATION]), transformOrigin: `${TRUNK_X}px ${BEND_Y}px`}}
            x1={TRUNK_X}
            x2={TRUNK_X}
            y1={BEND_Y}
            y2="100%"
          />
        )}
        <path
          className={cn(animate && "animate-work-rail-draw")}
          d={`M${TRUNK_X} ${BEND_Y} A${BEND_RADIUS} ${BEND_RADIUS} 0 0 0 ${TRUNK_X + BEND_RADIUS} ${BEND_Y + BEND_RADIUS} H${BRANCH_END_X}`}
          strokeDasharray={BRANCH_LENGTH}
          style={{...phase(revealDelay, BRANCH), ["--rail-length" as string]: BRANCH_LENGTH}}
        />
      </svg>
      <Icon
        className={cn("absolute motion-reduce:animate-none", animate && "animate-work-reveal", error ? "text-danger-ink" : "text-ink-muted")}
        name={icon}
        style={{...phase(revealDelay, BRANCH), height: ICON_SIZE, left: ICON_LEFT, top: ROW_HEIGHT / 2 - ICON_SIZE / 2, width: ICON_SIZE}}
      />
    </div>
  );
}

interface WorkRowProps {
  readonly continuationDelay: number | undefined;
  readonly continues: boolean;
  readonly id: string;
  readonly tool: SessionToolCall;
  readonly view: ToolView;
  readonly children?: ReactNode;
  readonly annotation?: ReactNode;
  readonly hasPredecessor: boolean;
  readonly revealDelay: number | undefined;
}

export default function WorkRow(props: WorkRowProps) {
  const {continuationDelay, continues, id, tool, view, hasPredecessor, revealDelay, children, annotation} = props;
  const error = tool.status === "error";
  const expandable = Boolean(children);
  const sessionId = useContext(TimelineSessionContext);
  // Forks copy tool results, not the source session's conversations.
  const target = view.kind === "subagent" && view.sessionId === sessionId ? view : undefined;
  const {expanded, toggle} = useWorkExpansion(id, view.kind === "script" && tool.status === "pending" && Boolean(tool.calls?.length));
  // Details are expensive: mounted on first request, then kept so collapsing can animate.
  const [detailsRequested, setDetailsRequested] = useState(false);
  const open = expandable && expanded;

  const icon = toolIcon(view);

  const handleToggle = (): void => {
    toggle();
    setDetailsRequested(true);
  };

  const detailBody = (open || detailsRequested) && children;

  const header = (
    <div className={cn("flex min-w-0 items-baseline gap-3 text-sm leading-8", error ? "text-danger-ink" : "text-ink-muted")} style={{height: ROW_HEIGHT}}>
      <ToolTitle tool={tool} view={view} />
      {annotation}
      {expandable && (
        <Icon
          className={cn(
            "shrink-0 self-center opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none",
            !annotation && "ml-auto",
            open && "rotate-90"
          )}
          name="chevron-right"
          size="xs"
        />
      )}
    </div>
  );

  return (
    <div className="flex min-w-0">
      <Rail continuationDelay={continuationDelay} continues={continues} error={error} hasPredecessor={hasPredecessor} icon={icon} revealDelay={revealDelay} />
      <div className={cn("min-w-0 flex-1 motion-reduce:animate-none", revealDelay !== undefined && "animate-work-reveal")} style={phase(revealDelay, BRANCH)}>
        {/* Keep the title mounted when arguments or results make the row expandable. */}
        {target ? (
          <OpenSubagentButton sessionId={target.sessionId} conversationId={target.conversationId} label={target.label}>
            {header}
          </OpenSubagentButton>
        ) : (
          <button
            aria-expanded={expandable ? open : undefined}
            className={cn("block w-full text-left", expandable && "group/row cursor-pointer")}
            disabled={!expandable}
            onClick={handleToggle}
            type="button"
          >
            {header}
          </button>
        )}
        {expandable && (
          <div
            className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none data-[expanded=true]:grid-rows-[1fr] data-[expanded=true]:opacity-100"
            data-expanded={open}
            inert={!open}
          >
            <div className="min-h-0 min-w-0 overflow-hidden">
              <div className="min-w-0 pb-3 pr-1">{detailBody}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
