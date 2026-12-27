import type {ReactNode} from "react";
import CodeBlock from "@/features/sessions/components/timeline/items/assistant/code-block";
import ContentPanel from "@/features/sessions/components/timeline/items/content-panel";
import WorkSection from "@/features/sessions/components/timeline/items/work/work-section";
import {useWorkExpansion} from "@/features/sessions/hooks/use-work-expansion";
import {toolOutputText} from "@/features/sessions/lib/timeline/work/tool-details";
import type {ScriptCall, SessionToolCall} from "@/features/sessions/types/session-turn";
import {cn} from "@/lib/cn";

interface ScriptCallProps {
  readonly call: ScriptCall;
}

export function ScriptCallStatus(props: ScriptCallProps) {
  const {call} = props;
  return (
    <>
      {call.preview && !call.subject && <span className="min-w-0 truncate font-mono text-code text-ink-faint">{call.preview}</span>}
      <span className="ml-auto shrink-0 text-xs tabular-nums">
        {call.status === "error" ? "Failed" : call.status === "cancelled" ? "Cancelled" : call.durationMs !== undefined ? `${call.durationMs} ms` : null}
      </span>
    </>
  );
}

export function ScriptCallDetails(props: ScriptCallProps) {
  const {call} = props;
  return (
    <ContentPanel className="font-mono text-code">
      <pre className="whitespace-pre-wrap wrap-break-word">{call.preview || JSON.stringify(call.arguments, null, 2)}</pre>
      {call.output && <pre className={cn("whitespace-pre-wrap wrap-break-word", call.status === "error" && "text-danger-ink")}>{call.output}</pre>}
    </ContentPanel>
  );
}

interface ScriptDetailsProps {
  readonly id: string;
  readonly tool: SessionToolCall;
  readonly code: string | undefined;
  readonly children: ReactNode;
}

export default function ScriptDetails(props: ScriptDetailsProps) {
  const {id, tool, code, children} = props;
  const output = toolOutputText(tool)?.replace(/^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n\n?/, "");
  const failed = tool.status === "error";
  const sourceExpansion = useWorkExpansion(`${id}:source`);
  const outputExpansion = useWorkExpansion(`${id}:output`, failed);
  return (
    <div className="text-sm text-ink-muted">
      {code && (
        <WorkSection expansion={sourceExpansion} title="JavaScript">
          <CodeBlock code={code} language="javascript" />
        </WorkSection>
      )}
      {children}
      {output && (
        <WorkSection expansion={outputExpansion} title="Output">
          <ContentPanel className="font-mono text-code">
            <pre className={cn("whitespace-pre-wrap wrap-break-word", failed && "text-danger-ink")}>{output}</pre>
          </ContentPanel>
        </WorkSection>
      )}
      {tool.result?.content.map(
        (part, index) =>
          part.type === "image" && (
            <img alt={`Script output ${index + 1}`} className="max-h-72 max-w-full rounded-xl" key={index} src={`data:${part.mimeType};base64,${part.data}`} />
          )
      )}
    </div>
  );
}
