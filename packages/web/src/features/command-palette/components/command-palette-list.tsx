import type {KeyboardEvent, ReactNode, RefCallback, RefObject} from "react";
import {createContext, use, useCallback, useRef, useState} from "react";
import SearchableList from "@/components/searchable-list";
import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import Kbd from "@/components/ui/kbd";
import {MenuLabel} from "@/components/ui/menu";
import SearchField from "@/components/ui/search-field";
import type {CommandPaletteItemState} from "@/features/command-palette/components/command-palette-item";
import type {CommandPaletteHeaderRow, CommandPaletteHint} from "@/features/command-palette/types/command-palette";
import {cn} from "@/lib/cn";

const HEADER_ROW_HEIGHT = 28;
const ITEM_ROW_HEIGHT = 32;
const CommandPaletteInputRef = createContext<RefCallback<HTMLInputElement> | undefined>(undefined);

function isHeaderRow(row: object): row is CommandPaletteHeaderRow {
  return "type" in row && row.type === "header";
}

interface CommandPaletteInputProps {
  readonly onBack: (() => void) | undefined;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly placeholder: string;
  readonly trailing: ReactNode;
  readonly value: string;
}

function CommandPaletteInput(props: CommandPaletteInputProps) {
  const {onBack, onChange, onKeyDown, placeholder, trailing, value} = props;
  const inputRef = use(CommandPaletteInputRef);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // A held Backspace that just cleared the query should not keep going and leave the page.
    if (onBack && event.key === "Backspace" && value.length === 0 && !event.repeat) {
      event.preventDefault();
      onBack();
      return;
    }

    onKeyDown(event);
  };

  return (
    // The leading slot is one fixed box so every page's row is the same height; trailing controls must fit `size-6`.
    <SearchField
      aria-label={placeholder}
      ref={inputRef}
      className="-mx-5 h-12 px-5 py-0"
      leading={
        <span className="-ml-1 grid size-6 shrink-0 place-items-center">
          {onBack ? (
            <IconButton className="size-6" label="Back" onClick={onBack}>
              <Icon name="arrow-left" size="sm" />
            </IconButton>
          ) : (
            <Icon name="search" size="sm" />
          )}
        </span>
      }
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      trailing={trailing}
      value={value}
    />
  );
}

interface CommandPaletteFooterProps {
  readonly canGoBack: boolean;
  readonly hints: readonly CommandPaletteHint[];
}

function CommandPaletteFooter(props: CommandPaletteFooterProps) {
  const {canGoBack, hints} = props;
  const allHints: readonly CommandPaletteHint[] = [
    {hotkeys: ["ArrowUp", "ArrowDown"], label: "Navigate"},
    ...hints,
    ...(canGoBack ? [{hotkeys: ["Backspace"], label: "Back"} satisfies CommandPaletteHint] : []),
    {hotkeys: ["Escape"], label: "Close"},
  ];

  return (
    <div className="-mx-5 flex shrink-0 items-center gap-4 border-t border-border-muted px-5 py-2.5 text-xs text-ink-faint">
      {allHints.map((hint) => (
        <span className="flex items-center gap-1.5" key={hint.label}>
          <Kbd hotkeys={hint.hotkeys} />
          <span>{hint.label}</span>
        </span>
      ))}
    </div>
  );
}

interface CommandPaletteFocusProps {
  readonly children: ReactNode;
  readonly inputRef: RefObject<HTMLInputElement | null>;
}

export function CommandPaletteFocus(props: CommandPaletteFocusProps) {
  const {children, inputRef} = props;
  const previousInput = useRef<HTMLInputElement | null>(null);

  // eslint-disable-next-line supernova/manual-memo -- a new ref callback would detach and reattach the input on every render, refocusing it.
  const registerInput = useCallback(
    (input: HTMLInputElement | null) => {
      inputRef.current = input;
      if (!input) return;
      // Base UI owns initial focus; only subsequent page mounts need our help.
      if (previousInput.current && previousInput.current !== input) input.focus();
      previousInput.current = input;
    },
    [inputRef]
  );

  return <CommandPaletteInputRef value={registerInput}>{children}</CommandPaletteInputRef>;
}

interface CommandPaletteListProps<TRow extends object> {
  readonly getRowKey: (row: TRow) => string;
  readonly hints: readonly CommandPaletteHint[];
  readonly inputTrailing?: ReactNode;
  readonly onBack?: () => void;
  readonly onEndReached?: () => void;
  readonly onHighlight?: (row: TRow) => void;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (row: TRow) => void;
  readonly onSubmit?: () => void;
  readonly onTab?: (row: TRow) => void;
  readonly placeholder: string;
  readonly query: string;
  readonly renderRow: (row: TRow, itemState: CommandPaletteItemState) => ReactNode;
  readonly rows: readonly (CommandPaletteHeaderRow | TRow)[];
  readonly status?: ReactNode;
}

export default function CommandPaletteList<TRow extends object>(props: CommandPaletteListProps<TRow>) {
  const {getRowKey, hints, inputTrailing, onBack, onEndReached, onHighlight, onQueryChange, onSelect, onSubmit, onTab, placeholder, query, renderRow, rows, status} = props;
  // The highlight is remembered with the query it was set for, so a new query starts from the first row again.
  const [highlight, setHighlight] = useState({index: 0, query});
  const activeIndex = highlight.query === query ? highlight.index : 0;

  const handleActiveIndexChange = (updater: number | ((current: number) => number)): void => {
    const index = typeof updater === "function" ? updater(activeIndex) : updater;
    setHighlight({index, query});
    const row = rows[index];
    if (row && !isHeaderRow(row)) onHighlight?.(row);
  };

  const handleSelect = (row: CommandPaletteHeaderRow | TRow): void => {
    if (!isHeaderRow(row)) onSelect(row);
  };

  const handleTab = (row: CommandPaletteHeaderRow | TRow): void => {
    if (!isHeaderRow(row)) onTab?.(row);
  };

  return (
    <>
      <SearchableList
        activeIndex={activeIndex}
        // The list's padding spaces rows; a status line shown alone gets the same 12px above and below.
        className={cn("pt-1", rows.length === 0 && status ? "pb-1" : undefined)}
        estimateSize={(index) => (rows[index] && isHeaderRow(rows[index]) ? HEADER_ROW_HEIGHT : ITEM_ROW_HEIGHT)}
        getItemKey={(row) => (isHeaderRow(row) ? `header-${row.id}` : getRowKey(row))}
        isItemSelectable={(row) => !isHeaderRow(row)}
        items={[...rows]}
        listStatus={status}
        onActiveIndexChange={handleActiveIndexChange}
        onEndReached={onEndReached}
        onSelect={handleSelect}
        onSubmit={onSubmit}
        onTab={onTab && handleTab}
        renderInput={({onKeyDown}) => (
          <CommandPaletteInput onBack={onBack} onChange={onQueryChange} onKeyDown={onKeyDown} placeholder={placeholder} trailing={inputTrailing} value={query} />
        )}
        renderItem={(row, _index, renderProps) =>
          isHeaderRow(row) ? (
            <MenuLabel className="pb-1 text-xs">{row.title}</MenuLabel>
          ) : (
            renderRow(row, {highlighted: renderProps.highlighted, onSelect: renderProps.select, ref: renderProps.ref})
          )
        }
        virtualized
      />
      <CommandPaletteFooter canGoBack={onBack !== undefined} hints={hints} />
    </>
  );
}
