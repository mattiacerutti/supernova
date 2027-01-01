import {AnimatePresence, motion} from "framer-motion";
import {Activity, useRef, useState} from "react";
import type {CSSProperties, ReactNode} from "react";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import Menu, {MenuItem} from "@/components/ui/menu";
import SubagentTab from "@/features/sessions/components/conversation/subagent-tab";
import FileIcon from "@/features/workspace/components/file-tree/file-icon";
import ChangesTab from "@/features/workspace/components/tabs/changes-tab";
import FilesTab from "@/features/workspace/components/tabs/files-tab";
import AttachTerminalItems from "@/features/workspace/components/terminal/attach-terminal-items";
import CloseTerminalDialog from "@/features/workspace/components/terminal/close-terminal-dialog";
import TerminalTab from "@/features/workspace/components/terminal/terminal-tab";
import {useCloseTerminal} from "@/features/workspace/api/terminal/terminal-session";
import {EMPTY_LAYOUT, MIN_WORKSPACE_PANEL_WIDTH, tabKind, terminalLabel, useWorkspacePanelStore, WORKSPACE_TAB_KINDS} from "@/features/workspace/stores/workspace-panel-store";
import type {AddableTabKind, WorkspacePanelTab, WorkspaceTerminalTab} from "@/features/workspace/types/workspace-panel";
import {useDragResize} from "@/hooks/use-drag-resize";
import {cn} from "@/lib/cn";
import {clampedPanelWidth, maxPanelWidth, observePanelWidth, panelTransition} from "@/components/layouts/panel-layout";

const WORKSPACE_TAB_KIND_NAMES = (Object.keys(WORKSPACE_TAB_KINDS) as WorkspacePanelTab["kind"][]).filter((kind): kind is AddableTabKind => "create" in WORKSPACE_TAB_KINDS[kind]);

function renderTab(tab: WorkspacePanelTab, projectPath: string, sessionId: string): ReactNode {
  switch (tab.kind) {
    case "subagent":
      return <SubagentTab key={sessionId} sessionId={sessionId} conversationId={tab.conversationId} label={tab.label} />;
    case "changes":
      return <ChangesTab projectPath={projectPath} sessionId={sessionId} tab={tab} />;
    case "files":
      return <FilesTab projectPath={projectPath} sessionId={sessionId} tab={tab} />;
    case "terminal":
      return <TerminalTab cwd={projectPath} sessionId={sessionId} tab={tab} />;
  }
}

interface PanelTabProps {
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly onClose: () => void;
  readonly onPin: () => void;
  readonly tab: WorkspacePanelTab;
}

function PanelTab(props: PanelTabProps) {
  const {active, onActivate, onClose, onPin, tab} = props;
  const {icon, label, preview} = tabKind(tab).present(tab);
  const name = tab.kind === "subagent" ? `Subagent ${label}` : label;

  return (
    <div
      className={cn(
        // Mirrors Button's primary variant; a div because the tab holds two buttons.
        "group/tab relative flex h-7 min-w-0 shrink-0 items-center rounded-xl text-sm text-ink-muted corner-superellipse/1.3 transition-colors hover:bg-overlay-hover hover:text-ink-strong",
        active && "bg-overlay-pressed text-ink-strong"
      )}
    >
      <Button aria-label={`Close ${name}`} className="group/close relative grid h-full shrink-0 place-items-center pl-2" onClick={onClose}>
        {typeof icon === "string" ? (
          <Icon className="col-start-1 row-start-1 transition-opacity duration-160 ease-out group-focus-visible/close:opacity-0 group-hover/tab:opacity-0" name={icon} size="xs" />
        ) : (
          <FileIcon className="col-start-1 row-start-1 transition-opacity duration-160 ease-out group-focus-visible/close:opacity-0 group-hover/tab:opacity-0" path={icon.file} />
        )}
        <Icon
          className="col-start-1 row-start-1 opacity-0 transition-opacity duration-160 ease-out hover:text-ink-strong group-focus-visible/close:opacity-100 group-hover/tab:opacity-100"
          name="x"
          size="xs"
        />
      </Button>
      <Button
        aria-label={name}
        aria-selected={active}
        className="flex h-full min-w-0 max-w-40 flex-1 items-center pl-1.5 pr-2"
        onClick={onActivate}
        onDoubleClick={onPin}
        role="tab"
        title={preview ? `${label} (preview, double-click to keep)` : label}
      >
        <span className={cn("truncate", preview && "italic")}>{label}</span>
      </Button>
    </div>
  );
}

function mayBeRunning(tab: WorkspaceTerminalTab): boolean {
  return tab.number !== undefined && tab.exitCode === undefined && !tab.closed;
}

interface WorkspacePanelContentProps {
  readonly projectPath: string;
  readonly sessionId: string;
}

function WorkspacePanelContent(props: WorkspacePanelContentProps) {
  const {projectPath, sessionId} = props;
  const {activeTabId, tabs, open} = useWorkspacePanelStore((state) => state.layouts[sessionId] ?? EMPTY_LAYOUT);
  const closeTab = useWorkspacePanelStore((state) => state.closeTab);
  const closeTerminal = useCloseTerminal();
  const openTab = useWorkspacePanelStore((state) => state.openTab);
  const pinTab = useWorkspacePanelStore((state) => state.pinTab);
  const setActiveTab = useWorkspacePanelStore((state) => state.setActiveTab);
  const [closing, setClosing] = useState<WorkspaceTerminalTab>();
  // Kept apart from `closing` so the dialog keeps its title while it animates out.
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);

  const addableKinds = WORKSPACE_TAB_KIND_NAMES.filter((kind) => !(WORKSPACE_TAB_KINDS[kind].singleton && tabs.some((tab) => tab.kind === kind)));

  const handleClose = (tab: WorkspacePanelTab): void => {
    if (tab.kind === "terminal" && mayBeRunning(tab)) {
      setClosing(tab);
      setCloseDialogOpen(true);
      return;
    }
    // A shell that exited or never started has nothing to keep; one already closed elsewhere has nothing to end.
    if (tab.kind === "terminal" && !tab.closed) closeTerminal(tab.id);
    closeTab(sessionId, tab.id);
  };
  const handleDetach = (): void => {
    setCloseDialogOpen(false);
    if (closing) closeTab(sessionId, closing.id);
  };
  const handleKill = (): void => {
    setCloseDialogOpen(false);
    if (!closing) return;
    closeTerminal(closing.id);
    closeTab(sessionId, closing.id);
  };

  return (
    <section aria-label="Project workspace" className="flex h-full min-h-0 w-full flex-col bg-surface">
      {/* Right padding clears the floating workspace toggle. */}
      <header className="relative z-20 flex h-12 shrink-0 items-center gap-1 pl-2 pr-[calc(--spacing(11)+var(--window-controls-right-inset))]">
        {/* Outside the titlebar drag region, or the gaps between tabs swallow wheel events. */}
        <div aria-label="Workspace tabs" className="no-scrollbar scroll-fade-x flex h-full min-w-0 flex-1 items-center overflow-x-auto [-webkit-app-region:no-drag]" role="tablist">
          <AnimatePresence initial={false}>
            {tabs.map((tab) => (
              <motion.div
                animate={{marginRight: 4, opacity: 1, width: "auto"}}
                className="shrink-0 overflow-hidden"
                exit={{marginRight: 0, opacity: 0, width: 0}}
                initial={{marginRight: 0, opacity: 0, width: 0}}
                key={tab.id}
                transition={{duration: 0.2, ease: "easeOut"}}
              >
                <PanelTab
                  active={tab.id === activeTabId}
                  onActivate={() => setActiveTab(sessionId, tab.id)}
                  onClose={() => handleClose(tab)}
                  onPin={() => pinTab(sessionId, tab.id)}
                  tab={tab}
                />
              </motion.div>
            ))}
          </AnimatePresence>
          <Menu
            align="start"
            trigger={(triggerProps) => (
              <IconButton {...triggerProps} className="size-7 shrink-0 text-ink-muted" label="Open a workspace view" variant="primary">
                <Icon name="plus" size="sm" />
              </IconButton>
            )}
            triggerLabel="Open a workspace view"
            sideOffset={4}
          >
            {addableKinds.map((kind) => (
              <MenuItem icon={<Icon name={WORKSPACE_TAB_KINDS[kind].icon} size="xs" />} key={kind} onClick={() => openTab(sessionId, kind)}>
                {WORKSPACE_TAB_KINDS[kind].label}
              </MenuItem>
            ))}
            <AttachTerminalItems sessionId={sessionId} tabs={tabs} />
          </Menu>
        </div>
      </header>

      <CloseTerminalDialog label={terminalLabel(closing?.number)} onCancel={() => setCloseDialogOpen(false)} onDetach={handleDetach} onKill={handleKill} open={closeDialogOpen} />

      {tabs.length === 0 && (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <p className="px-6 text-center text-sm text-ink-faint">Open a view with the + button above.</p>
        </div>
      )}
      {/* Hidden tabs stay mounted so their local state survives switching. */}
      {tabs.map((tab) => (
        <Activity key={tab.id} mode={tab.id === activeTabId && (open || tab.kind !== "subagent") ? "visible" : "hidden"}>
          {renderTab(tab, projectPath, sessionId)}
        </Activity>
      ))}
    </section>
  );
}

interface WorkspacePanelProps {
  readonly projectPath: string;
  readonly sessionId: string;
}

export default function WorkspacePanel(props: WorkspacePanelProps) {
  const {projectPath, sessionId} = props;
  const panelRef = useRef<HTMLDivElement>(null);
  const open = useWorkspacePanelStore((state) => (state.layouts[sessionId] ?? EMPTY_LAYOUT).open);
  const storedWidth = useWorkspacePanelStore((state) => state.width);
  const setWidth = useWorkspacePanelStore((state) => state.setWidth);

  const width = Math.max(storedWidth, MIN_WORKSPACE_PANEL_WIDTH);
  const panelWidth = clampedPanelWidth(width, MIN_WORKSPACE_PANEL_WIDTH);
  const handlePointerDown = useDragResize((_, deltaX) => {
    const rowWidth = panelRef.current?.parentElement?.clientWidth ?? window.innerWidth;
    setWidth(width - deltaX, MIN_WORKSPACE_PANEL_WIDTH, maxPanelWidth(rowWidth, MIN_WORKSPACE_PANEL_WIDTH));
  });

  return (
    <div
      className={cn(
        "relative h-full shrink-0 overflow-hidden w-[calc(var(--panel-width)*var(--panel-open))]",
        panelTransition(open),
        open ? "[--panel-open:1] border-l border-border-muted" : "[--panel-open:0]"
      )}
      inert={!open}
      ref={panelRef}
      style={{"--panel-width": panelWidth} as CSSProperties}
    >
      <div
        className="h-full w-(--panel-width)"
        ref={(element) => {
          if (element && open) return observePanelWidth(element, width, (fittedWidth) => setWidth(fittedWidth, MIN_WORKSPACE_PANEL_WIDTH, width));
        }}
      >
        <WorkspacePanelContent projectPath={projectPath} sessionId={sessionId} />
      </div>
      {open && (
        <div
          aria-label="Resize workspace panel"
          aria-orientation="vertical"
          className="absolute inset-y-0 left-0 w-1 cursor-col-resize"
          onPointerDown={handlePointerDown}
          role="separator"
        />
      )}
    </div>
  );
}
