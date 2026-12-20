import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {InboxService} from "@supernova/contracts/services/chat/services";
import type {PendingMessage, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import {useEffectEvent, useState} from "react";
import type {ChatHistory, ChatHistorySnapshot} from "@/features/sessions/api/chat-history";
import type {ReorderQueuePayload} from "@supernova/contracts/services/chat/procedures";
import type {ComposerDraft} from "@/features/sessions/hooks/composer/use-composer-draft";
import {attachmentComposerContentParts, editableComposerContentParts} from "@/features/sessions/lib/composer/editor/composer-content-parts";
import {useMountEffect} from "@/hooks/use-mount-effect";
import {showToast} from "@/lib/toast";
import {useRuntime} from "@/runtime/hooks/use-runtime";
import {withReference} from "@/runtime/references";

interface Edit {
  readonly row: PendingMessage;
  readonly original: UserMessageContentPart[];
  readonly content: readonly UserMessageContentPart[];
}

function target({id, revision}: PendingMessage) {
  return {id, revision};
}

function ordered(messages: readonly PendingMessage[], order: ReorderQueuePayload) {
  const queue = messages.filter((row) => row.mode === "followUp");
  if (queue.length !== order.before.length || queue.some((row, i) => row.id !== order.before[i])) return;

  const byId = new Map(queue.map((row) => [row.id, row]));
  return [...messages.filter((row) => row.mode === "steer"), ...order.after.map((id) => byId.get(id)!)];
}

interface InboxView {
  readonly conversationId?: number;
  readonly history: ChatHistory;
  readonly session: ChatHistorySnapshot["document"];
}

export function useInbox(sessionId: string, {conversationId, history, session}: InboxView) {
  const runtime = useRuntime();
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);

  // A reply may precede the replicated drop. Any change to queue membership or order supersedes our intent.
  const [order, setOrder] = useState<ReorderQueuePayload>();
  const pending = session?.pending ?? [];
  const preview = order && ordered(pending, order);
  if (order && !preview) setOrder(undefined);

  const open = () => runtime.host.get(InboxService, {sessionId, conversationId: conversationId!}, ctx);
  const present = (row: PendingMessage) => history.read().document?.pending?.some((item) => item.id === row.id);

  const discard = () => {
    if (edit && JSON.stringify(edit.original) !== JSON.stringify(edit.content)) showToast("Queued message is no longer queued", "Your unsaved edit was discarded.", {sessionId});
    setEdit(undefined);
  };

  // Delivery can win during Save. Wait for its reply before deciding whether anything was lost.
  const handleDelivery = useEffectEvent(() => {
    if (edit && !busy && !present(edit.row)) discard();
  });
  // eslint-disable-next-line react-hooks/rules-of-hooks -- useMountEffect is the project's mount-only effect. The listener needs the latest edit, not the initial one.
  useMountEffect(() => history.subscribe(handleDelivery));

  const run = async (action: string, work: () => Promise<void>) => {
    setBusy(true);

    try {
      await work();
    } catch (error) {
      setOrder(undefined);
      if (edit && !present(edit.row)) discard();
      else showToast(`Unable to ${action}`, error instanceof Error ? error.message : String(error), {sessionId, type: "error"});
    } finally {
      setBusy(false);
    }
  };

  const actions = {
    disabled: busy || !!order || !!edit || conversationId === undefined,

    edit: (row: PendingMessage) =>
      run("edit message", async () => {
        const original = await withReference(open(), (ref) => ref.read(target(row), ctx));
        if (present(row)) setEdit({row, original, content: original});
      }),

    remove: (row: PendingMessage) =>
      run("remove message", async () => {
        await withReference(open(), (ref) => ref.remove(target(row), ctx));
      }),

    reorder: (before: number[], after: number[]) =>
      run("reorder messages", async () => {
        setOrder({before, after});
        await withReference(open(), (ref) => ref.reorder({before, after}, ctx));
      }),
  };

  const setEditableContentParts: ComposerDraft["setEditableContentParts"] = (parts) =>
    setEdit((current) => current && {...current, content: [...parts, ...attachmentComposerContentParts(current.content)]});

  const setAttachments: ComposerDraft["setAttachments"] = (update) =>
    setEdit((current) => {
      if (!current) return;

      const next = typeof update === "function" ? update(attachmentComposerContentParts(current.content)) : update;
      return {...current, content: [...editableComposerContentParts(current.content), ...next]};
    });

  const editing = edit && {
    id: edit.row.id,
    draft: {contentParts: edit.content, attachments: attachmentComposerContentParts(edit.content), setEditableContentParts, setAttachments},
    saving: busy,
    cancel: () => setEdit(undefined),
    save: (parts: readonly UserMessageContentPart[]) =>
      run("save message", async () => {
        await withReference(open(), (ref) => ref.edit({...target(edit.row), contentParts: [...parts]}, ctx));
        setEdit(undefined);
      }),
  };

  return {actions, editing, messages: preview ?? pending};
}
