import type {KeyboardEvent, ReactNode} from "react";
import {useState} from "react";
import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import {MenuLabel} from "@/components/ui/menu";
import type {ComposerSuggestionItem} from "@/features/sessions/types/composer-suggestion";
import {cn} from "@/lib/cn";

const LABELS = {file: "Files", skill: "Skills", "slash-command": "Commands"};

interface SuggestionIconProps {
  readonly item: ComposerSuggestionItem;
}

function SuggestionIcon(props: SuggestionIconProps) {
  const {item} = props;

  if (item.kind === "file") return <Icon className="shrink-0 text-ink-muted" name={item.path.endsWith("/") ? "folder" : "file"} size="xs" />;
  if (item.kind === "skill") return <Icon className="shrink-0 text-ink-muted" name="skill" size="xs" />;
  if (item.kind === "slash-command" && item.icon) return <Icon className="shrink-0 text-ink-muted" name={item.icon} size="xs" />;

  return <span className="w-3 shrink-0 text-center text-xs font-medium text-ink-muted">{item.kind.slice(0, 1).toUpperCase()}</span>;
}

interface SuggestionPanelProps {
  readonly children: ReactNode;
  readonly className?: string;
}

function SuggestionPanel(props: SuggestionPanelProps) {
  const {children, className} = props;

  return (
    <div className={cn("absolute -inset-x-3 bottom-full z-40 mb-4", className)}>
      <div className="overflow-hidden rounded-2xl corner-superellipse/1.3 border border-border bg-surface-drawer text-ink">
        <div className="scroll-fade-y max-h-64 overflow-y-auto p-1">{children}</div>
      </div>
    </div>
  );
}

interface ComposerSuggestionItemRowProps {
  readonly highlighted: boolean;
  readonly item: ComposerSuggestionItem;
  readonly onHoverEnd: () => void;
  readonly onPointerHover: () => void;
  readonly onSelect: () => void;
  readonly shouldScrollIntoView: boolean;
}

function ComposerSuggestionItemRow(props: ComposerSuggestionItemRowProps) {
  const {highlighted, item, onHoverEnd, onPointerHover, onSelect, shouldScrollIntoView} = props;
  const detail = item.subtitle;

  return (
    <div
      className={cn("group flex items-center gap-1 rounded-xl corner-superellipse/1.3", highlighted && "bg-overlay-pressed")}
      onMouseLeave={onHoverEnd}
      onPointerMove={onPointerHover}
      ref={(element) => {
        if (shouldScrollIntoView && element) {
          element.scrollIntoView({block: "center"});
        }
      }}
    >
      <Button
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left"
        onClick={onSelect}
        onPointerDown={(event) => event.preventDefault()}
        variant="bare"
      >
        <SuggestionIcon item={item} />
        <span className="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
          <span className="shrink-0 font-medium text-ink">{item.title}</span>
          {detail && <span className="min-w-0 flex-1 truncate text-ink-muted">{detail}</span>}
        </span>
      </Button>
    </div>
  );
}

interface ComposerSuggestionMenuProps {
  readonly children: ReactNode;
  readonly onSelect: (item: ComposerSuggestionItem) => void;
  readonly onSubmit: (altKey: boolean) => void;
  readonly open: boolean;
  readonly items: readonly ComposerSuggestionItem[] | undefined;
  readonly error?: Error | null;
}

export default function ComposerSuggestionMenu(props: ComposerSuggestionMenuProps) {
  const {children, onSelect, onSubmit, open, error} = props;
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [hoveredSuggestionIndex, setHoveredSuggestionIndex] = useState<number | null>(null);
  const [selectionSource, setSelectionSource] = useState<"keyboard" | "mouse">("keyboard");
  const [previousOpen, setPreviousOpen] = useState(open);

  if (open !== previousOpen) {
    setPreviousOpen(open);
    setActiveSuggestionIndex(0);
    setHoveredSuggestionIndex(null);
    setSelectionSource("keyboard");
  }

  const items = error ? [] : (props.items ?? []);
  const loading = props.items === undefined && !error;
  const highlightedIndex = items.length === 0 ? -1 : Math.min(activeSuggestionIndex, items.length - 1);
  const activeSuggestion = highlightedIndex >= 0 ? items[highlightedIndex] : undefined;
  const visibleHighlightIndex = hoveredSuggestionIndex !== null && items[hoveredSuggestionIndex] ? hoveredSuggestionIndex : highlightedIndex;

  const handleSuggestionHoverStart = (index: number): void => {
    setHoveredSuggestionIndex(index);
    setSelectionSource("mouse");
    setActiveSuggestionIndex(index);
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (open && items.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      event.stopPropagation();
      setHoveredSuggestionIndex(null);
      setSelectionSource("keyboard");
      setActiveSuggestionIndex((current) => {
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const selectedIndex = Math.max(0, Math.min(current, items.length - 1));
        return (selectedIndex + delta + items.length) % items.length;
      });
      return;
    }

    if (open && activeSuggestion && (event.key === "Tab" || event.key === "Enter")) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(activeSuggestion);
      return;
    }

    if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey) return;

    event.preventDefault();
    event.stopPropagation();
    onSubmit(event.altKey);
  };

  return (
    <div className="relative" onKeyDownCapture={handleKeyDownCapture}>
      {open && loading && (
        <SuggestionPanel className="opacity-100 delay-200 starting:opacity-0">
          <p className="px-3 py-2 text-sm text-ink-faint">Loading suggestions...</p>
        </SuggestionPanel>
      )}
      {open && !loading && (
        <SuggestionPanel>
          {error && <p className="px-3 py-2 text-sm text-danger-ink">{error.message || "Unable to load suggestions."}</p>}
          {!error && items.length === 0 && <p className="px-3 py-2 text-sm text-ink-faint">No items</p>}
          {items[0] && <MenuLabel>{LABELS[items[0].kind]}</MenuLabel>}
          {items.map((item, index) => (
            <ComposerSuggestionItemRow
              highlighted={index === visibleHighlightIndex}
              item={item}
              key={`${item.kind}-${item.id}`}
              onHoverEnd={() => setHoveredSuggestionIndex(null)}
              onPointerHover={() => handleSuggestionHoverStart(index)}
              onSelect={() => onSelect(item)}
              shouldScrollIntoView={selectionSource === "keyboard" && hoveredSuggestionIndex === null && index === highlightedIndex}
            />
          ))}
        </SuggestionPanel>
      )}
      {children}
    </div>
  );
}
