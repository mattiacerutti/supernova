import type {ReactNode} from "react";
import {useWorkspacePanelStore} from "@/features/workspace/stores/workspace-panel-store";

interface OpenSubagentButtonProps {
  readonly sessionId: string;
  readonly conversationId: number;
  readonly label: string;
  readonly children: ReactNode;
}

export default function OpenSubagentButton(props: OpenSubagentButtonProps) {
  const {sessionId, conversationId, label, children} = props;
  const open = useWorkspacePanelStore((state) => state.openSubagent);
  return (
    <button aria-label={`Open subagent ${label}`} className="group/row block w-full cursor-pointer text-left" onClick={() => open(sessionId, conversationId, label)} type="button">
      {children}
    </button>
  );
}
