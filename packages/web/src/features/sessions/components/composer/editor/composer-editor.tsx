import {EditorContent} from "@tiptap/react";
import type {Editor} from "@tiptap/core";
import type {ClipboardEvent} from "react";
import ComposerSuggestionMenu from "@/features/sessions/components/composer/editor/composer-suggestion-menu";
import {useComposerSuggestions} from "@/features/sessions/api/composer/get-composer-suggestions";
import {useComposerContext} from "@/features/sessions/hooks/composer/use-composer";
import type {ComposerSuggestionItem, ComposerSuggestionMatch} from "@/features/sessions/types/composer-suggestion";
import {cn} from "@/lib/cn";
import {createReferenceNode} from "@/features/sessions/lib/composer/editor/composer-content-parts";
import type {ClientSlashCommandActions} from "@/features/sessions/lib/composer/editor/client-slash-commands";

interface ComposerEditorProps {
  readonly className?: string;
  readonly editor: Editor | null;
  readonly suggestionMatch: ComposerSuggestionMatch | null;
  readonly onSuggestionMatchChange: (match: ComposerSuggestionMatch | null) => void;
  readonly onPaste: (event: ClipboardEvent<HTMLElement> | globalThis.ClipboardEvent) => void;
  readonly onSubmit: (altKey: boolean) => void;
  readonly placeholder: string;
  readonly slashCommandActions?: ClientSlashCommandActions;
  readonly value: string;
}

export default function ComposerEditor(props: ComposerEditorProps) {
  const {className, editor, onPaste, onSubmit, onSuggestionMatchChange, placeholder, slashCommandActions, suggestionMatch, value} = props;
  const {cwd} = useComposerContext();
  const suggestions = useComposerSuggestions(cwd, suggestionMatch, slashCommandActions);

  const handleSelect = (item: ComposerSuggestionItem): void => {
    if (!suggestionMatch || !editor) return;
    const {from, to} = suggestionMatch;
    if (item.kind === "slash-command") {
      editor.chain().focus().deleteRange({from, to}).run();
      item.onSelect();
    } else {
      const node = createReferenceNode({
        id: `part_${crypto.randomUUID()}`,
        kind: item.kind,
        name: item.title,
        type: "reference",
        value: item.kind === "file" ? item.path : item.name,
      });
      editor
        .chain()
        .focus()
        .insertContentAt({from, to}, [node, {text: " ", type: "text"}])
        .run();
    }
    onSuggestionMatchChange(null);
  };

  return (
    <div onPasteCapture={onPaste}>
      <ComposerSuggestionMenu onSelect={handleSelect} onSubmit={onSubmit} open={!!suggestionMatch} {...suggestions}>
        <div className="grid min-w-0">
          {/* Reserve the editor's real text height before TipTap finishes mounting so restored messages don't move the timeline. */}
          <div aria-hidden className="invisible col-start-1 row-start-1 max-h-48 min-h-10 min-w-0 overflow-hidden whitespace-pre-wrap wrap-anywhere p-1 text-sm leading-5">
            {value || "\u00a0"}
          </div>
          <EditorContent className={cn("relative z-10 col-start-1 row-start-1 min-h-10 min-w-0", className)} editor={editor} />
        </div>
        {value.length === 0 && <div className="pointer-events-none absolute inset-x-0 top-0 p-1 text-sm font-light leading-5 text-ink-strong/25">{placeholder}</div>}
      </ComposerSuggestionMenu>
    </div>
  );
}
