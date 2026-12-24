import type {ModelDefaults} from "@supernova/contracts/services/settings/schemas";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {createContext, use} from "react";
import {type ComposerSource, useComposerService} from "@/features/sessions/api/composer/service";
import type {ComposerAttachments} from "@/features/sessions/hooks/composer/use-composer-attachments";
import {useComposerAttachments} from "@/features/sessions/hooks/composer/use-composer-attachments";
import type {ComposerDraft} from "@/features/sessions/hooks/composer/use-composer-draft";
import {useComposerDraft} from "@/features/sessions/hooks/composer/use-composer-draft";
import type {ModelSelection} from "@/features/sessions/hooks/composer/use-model-selection";
import {useModelSelection} from "@/features/sessions/hooks/composer/use-model-selection";

interface UseComposerOptions {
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
  readonly models: ModelSelection;
  readonly source: ComposerSource;
  readonly selectModel: (key: string) => void;
}

export function useComposer(options: UseComposerOptions): Composer {
  const {disabled: externallyDisabled = false, initialModelReference, modelDefaults, projectPath, sessionId} = options;

  const source = useComposerService(projectPath, options.worktreePath);
  const models = useModelSelection({defaults: modelDefaults, initialSelection: initialModelReference, source, sessionId});
  const draft = useComposerDraft(sessionId);
  const disabled = externallyDisabled || models.isPending || !models.modelReference;
  const attachments = useComposerAttachments({
    attachments: draft.attachments,
    disabled,
    imageSupported: models.selectedModelDetails?.capabilities.images === true,
    onAttachmentsChange: draft.setAttachments,
  });

  const selectModel = (key: string): void => {
    const nextModel = models.findModel(key);
    if (!nextModel) return;

    if (!nextModel.capabilities.images) attachments.removeUnsupportedImages();
    models.selectModel(key);
  };

  return {attachments, disabled, draft, isPending: models.isPending, models, source, selectModel};
}

export const ComposerContext = createContext<Composer | null>(null);

export function useComposerContext(): Composer {
  const composer = use(ComposerContext);
  if (!composer) throw new Error("ComposerContext is not available.");
  return composer;
}
