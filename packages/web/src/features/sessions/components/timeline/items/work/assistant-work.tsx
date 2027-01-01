import {useState} from "react";
import {ScriptCallDetails, ScriptCallStatus} from "@/features/sessions/components/timeline/items/work/script-details";
import ToolDetails from "@/features/sessions/components/timeline/items/work/tool-details";
import VirtualWorkList from "@/features/sessions/components/timeline/items/work/virtual-work-list";
import WorkRow from "@/features/sessions/components/timeline/items/work/work-row";
import WorkSection from "@/features/sessions/components/timeline/items/work/work-section";
import {useWorkExpansion} from "@/features/sessions/hooks/use-work-expansion";
import {hasToolDetails, toolView} from "@/features/sessions/lib/timeline/work/tool-details";
import {summarizeWork} from "@/features/sessions/lib/timeline/work/work-summary";
import type {SessionWorkEvent, WorkSessionTimelineItem} from "@/features/sessions/types/session-timeline-item";
import type {ScriptCall} from "@/features/sessions/types/session-turn";

/** Only the first batch waits for the header. */
const FIRST_BATCH_DELAY_MS = 90;

interface WorkRowsProps {
  readonly id: string;
  readonly live: boolean;
  readonly rows: readonly (SessionWorkEvent | ScriptCall)[];
  readonly entering?: boolean;
}

function WorkRows(props: WorkRowsProps) {
  const {id, live, rows, entering} = props;
  // Keep the live DOM through automatic closure; the next historical opening can virtualize it.
  const [liveAtMount] = useState(live);
  const [initialCount] = useState(rows.length);
  // Opening existing work reveals it together. Only new arrivals draw their branches.
  const revealDelayFor = (index: number) => (index >= initialCount ? 0 : entering ? FIRST_BATCH_DELAY_MS : undefined);
  const getKey = (index: number) => {
    const row = rows[index]!;
    return "tool" in row ? row.id : `${id}:${row.callId}`;
  };
  const renderRow = (index: number) => {
    const row = rows[index]!;
    const key = getKey(index);
    const nested = !("tool" in row);
    const tool = nested ? row : row.tool;
    const view = toolView(tool);
    return (
      <WorkRow
        annotation={nested && view.kind !== "subagent" && <ScriptCallStatus call={row} />}
        continuationDelay={index + 1 < rows.length ? revealDelayFor(index + 1) : undefined}
        continues={index + 1 < rows.length}
        hasPredecessor={index > 0}
        id={key}
        key={key}
        revealDelay={revealDelayFor(index)}
        tool={tool}
        view={view}
      >
        {nested
          ? view.kind !== "subagent" && <ScriptCallDetails call={row} />
          : hasToolDetails(tool, view) && (
              <ToolDetails id={key} tool={tool} view={view}>
                {view.kind === "script" && <WorkRows id={`${key}:calls`} live={tool.status === "pending"} rows={tool.calls ?? []} />}
              </ToolDetails>
            )}
      </WorkRow>
    );
  };
  return liveAtMount ? rows.map((_, index) => renderRow(index)) : <VirtualWorkList count={rows.length} estimateSize={() => 32} getKey={getKey} id={id} renderRow={renderRow} />;
}

interface AssistantWorkProps {
  readonly item: WorkSessionTimelineItem;
}

export default function AssistantWork(props: AssistantWorkProps) {
  const {item} = props;
  const expansion = useWorkExpansion(item.id, item.live);
  return (
    <WorkSection expansion={expansion} live={item.live} title={summarizeWork(item.events)}>
      <WorkRows id={item.id} live={item.live} rows={item.events} entering={item.live && expansion.automatic} />
    </WorkSection>
  );
}
