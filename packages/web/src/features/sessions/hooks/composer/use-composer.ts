import type {UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {ModelDefaults} from "@supernova/contracts/services/settings/schemas";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {createContext, use} from "react";
import type {ComposerAttachments} from "@/features/sessions/hooks/composer/use-composer-attachments";
import {useComposerAttachments} from "@/features/sessions/hooks/composer/use-composer-attachments";
import type {ComposerDraft} from "@/features/sessions/hooks/composer/use-composer-draft";
import {useComposerDraft} from "@/features/sessions/hooks/composer/use-composer-draft";
import type {ModelSelection} from "@/features/sessions/hooks/composer/use-model-selection";
import {useModelSelection} from "@/features/sessions/hooks/composer/use-model-selection";

interface PendingEdit {
  readonly id: number;
  readonly saving: boolean;
  readonly draft: Pick<ComposerDraft, "contentParts" | "attachments" | "setAttachments" | "setEditableContentParts">;
  readonly cancel: () => void;
  readonly save: (parts: readonly UserMessageContentPart[]) => void;
}

interface UseComposerOptions {
  readonly editing?: PendingEdit;
  readonly onSelectModel?: (model: ModelReference) => Promise<boolean>;
  readonly disabled?: boolean;
  readonly modelDefaults?: ModelDefaults;
  readonly initialModelReference?: ModelReference;
  readonly projectPath: string;
  readonly worktreePath?: string;
  readonly sessionId: string;
}

interface Composer {
  readonly attachments: ComposerAttachments;
  readonly isPending: boolean;
  readonly disabled: boolean;
  readonly draft: ComposerDraft;
  readonly editing?: PendingEdit;
  readonly editorKey: number | string;
  readonly activeDraft: PendingEdit["draft"];
  readonly models: ModelSelection;
  readonly projectPath: string;
  readonly cwd: string;
  readonly selectModel: (key: string) => void;
}

export function useComposer(options: UseComposerOptions): Composer {
  const {disabled: externallyDisabled = false, initialModelReference, modelDefaults, projectPath, sessionId} = options;

  const models = useModelSelection({defaults: modelDefaults, initialSelection: initialModelReference, projectPath, sessionId, onSelect: options.onSelectModel});
  const draft = useComposerDraft(sessionId);

  const {editing} = options;
  const active = editing?.draft ?? draft;
  const editorKey = editing ? `edit-${editing.id}` : draft.revision;

  const disabled = externallyDisabled || models.isPending || !models.modelReference || !!editing?.saving;
  const attachments = useComposerAttachments({
    attachments: active.attachments,
    disabled,
    imageSupported: models.selectedModelDetails?.capabilities.images === true,
    onAttachmentsChange: active.setAttachments,
  });

  const selectModel = (key: string): void => {
    const nextModel = models.findModel(key);
    if (!nextModel) return;

    void models.selectModel(key).then((changed) => {
      if (changed && !nextModel.capabilities.images) attachments.removeUnsupportedImages();
    });
  };

  return {
    attachments,
    disabled,
    draft,
    editing,
    editorKey,
    activeDraft: active,
    isPending: models.isPending,
    models,
    projectPath,
    cwd: options.worktreePath ?? projectPath,
    selectModel,
  };
}

export const ComposerContext = createContext<Composer | null>(null);

export function useComposerContext(): Composer {
  const composer = use(ComposerContext);
  if (!composer) throw new Error("ComposerContext is not available.");
  return composer;
}
