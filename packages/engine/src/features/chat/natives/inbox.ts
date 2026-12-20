import {type Context, withCancel} from "@earendil-works/chord/context";
import {copyJson} from "@earendil-works/chord/json";
import {
  AgentDoc,
  configure,
  defineExtension,
  GenerationTask,
  hook,
  InboxDoc,
  LiveDoc,
  type ConversationId,
  type Extension,
  type Harness,
  type InboxItem,
  type Tx,
} from "@earendil-works/pi-durable";
import {
  SendCancelledError,
  type EditMessagePayload,
  type PendingMessageTarget,
  type ReorderQueuePayload,
  type SendMessagePayload,
} from "@supernova/contracts/services/chat/procedures";
import {STEER_ENTRY_KIND, USER_ENTRY_KIND, userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {ModelReference} from "@supernova/contracts/services/providers/schemas";
import {getValidatedSession, mainSession, SessionBusy} from "@supernova/engine/features/chat/lib/active-work";
import {agentFor} from "@supernova/engine/features/chat/lib/model-selection";
import {getConversation, getLastTurnIn} from "@supernova/engine/features/chat/lib/storage/reads";
import {dropRedo} from "@supernova/engine/features/chat/lib/storage/writes";
import {editableContent, indexPending, isPendingInput, retainAttachments} from "@supernova/engine/features/chat/lib/turns/pending";
import {type MessagePreparation, prepareMessage} from "@supernova/engine/features/chat/lib/user-message/prepare";

interface InboxSetup extends MessagePreparation {
  readonly codemode: readonly Extension[];
  readonly settings: () => {readonly imageAutoResize: boolean; readonly codemode: boolean};
}

async function nextTurn(tx: Tx, id: ConversationId) {
  return (userEntryData(await getLastTurnIn(tx, id))?.turnIndex ?? -1) + 1;
}

function find(items: readonly InboxItem[], target: PendingMessageTarget) {
  const item = items.find((row) => row.id === target.id);
  if (!item || !isPendingInput(item)) throw new Error("This message is no longer queued.");
  if ((item.revision ?? 0) !== target.revision) throw new Error("This message changed elsewhere. Reopen it to edit the latest version.");

  return item;
}

async function pending(tx: Tx, id: ConversationId) {
  await mainSession(tx, id);

  const {run, compactions} = await tx.doc(LiveDoc, id);
  if (compactions?.some((c) => c.trigger === "manual") || (run && (await tx.task(run.taskId))?.abortRequested)) throw new SessionBusy();

  const {items} = await tx.doc(InboxDoc, id);
  if (!run && items.some(isPendingInput)) throw new SessionBusy();

  return {run, items};
}

export class Inbox {
  private readonly harness: Harness;
  private readonly setup: InboxSetup;

  private preparing: {id: ConversationId; cancel: () => void} | undefined;

  public constructor(harness: Harness, setup: InboxSetup) {
    this.harness = harness;
    this.setup = setup;
  }

  public delivery() {
    return defineExtension({
      name: "supernova-inbox",
      hooks: [
        hook(GenerationTask, {
          afterRun: async (_, api, ctx) => {
            const id = api.conversationId;

            await this.harness.commit(async (tx) => {
              const {items} = await tx.doc(InboxDoc, id);
              if (!items.some((item) => isPendingInput(item) && item.mode === "steer")) return;
              if ((await tx.doc(LiveDoc, id)).run?.taskId !== api.taskId) return;

              indexPending(items, await nextTurn(tx, id), true);
            }, ctx);

            return undefined;
          },

          onRunEnd: async (end, api, ctx) => {
            if (end.kind === "unanswered" || end.cut) await this.recover(api.conversationId, ctx);
          },
        }),
      ],
    });
  }

  /** A fault or orphan can bypass Pi's normal failure policy. Don't replay its queue on the next send. */
  public async recover(id: ConversationId, ctx: Context) {
    await this.harness.commit(async (tx) => {
      if ((await tx.doc(LiveDoc, id)).run) return;

      const inbox = await tx.doc(InboxDoc, id);
      for (let index = inbox.items.length - 1; index >= 0; index--) {
        const item = inbox.items[index]!;
        if (!isPendingInput(item)) continue;

        tx.settleSubmission(item.id, {status: "unanswered", reason: "run_failed"});
        inbox.items.splice(index, 1);
      }
    }, ctx);
  }

  public assertNotPreparing() {
    if (this.preparing) throw new SessionBusy();
  }

  public cancelPreparation(id?: ConversationId) {
    if (id === undefined || this.preparing?.id === id) this.preparing?.cancel();
  }

  public send(id: ConversationId, input: SendMessagePayload, context: Context) {
    return this.prepare(id, "send", context, async (ctx) => {
      const modelReference = await this.modelForInput(id, input, ctx);
      const {model, content, data} = await prepareMessage(this.setup, {contentParts: input.contentParts, modelReference}, ctx);
      const conversation = await getConversation(this.harness, id, ctx);

      return conversation.commit(async (tx) => {
        const {items, run} = await pending(tx, id);
        const next = await nextTurn(tx, id);

        if (run && "whenBusy" in input) {
          const steer = input.whenBusy === "steer";
          if (steer && run.first !== input.first) throw new Error("A different run has started. Review your correction and send it again.");

          ctx.abortSignal?.throwIfAborted();
          const submission = await conversation.admit(tx, {type: "input", content, entry: {kind: steer ? STEER_ENTRY_KIND : USER_ENTRY_KIND, data}, whenBusy: input.whenBusy});
          retainAttachments(find(items, {id: submission, revision: 0}), input.contentParts);

          // A send can commit after the hook already promoted this run's late corrections.
          indexPending(items, next, run.afterRun !== undefined);
          return;
        }

        const state = await getValidatedSession(tx, id);
        await dropRedo(tx, state);
        await configure(tx, id, {...agentFor(model, modelReference.thinkingLevel), extensions: this.setup.settings().codemode ? null : {remove: this.setup.codemode}});

        ctx.abortSignal?.throwIfAborted();
        await conversation.admit(tx, {type: "input", content, entry: {kind: USER_ENTRY_KIND, data: {...data, turnIndex: next}}, whenBusy: "reject"});

        return model;
      }, ctx);
    });
  }

  public read(id: ConversationId, input: PendingMessageTarget, ctx: Context) {
    return this.harness.commit(async (tx) => editableContent(find((await pending(tx, id)).items, input)), ctx);
  }

  public edit(id: ConversationId, input: EditMessagePayload, context: Context) {
    return this.prepare(id, "edit", context, async (ctx) => {
      const modelReference = await this.modelForInput(id, input, ctx);
      const {content, data} = await prepareMessage(this.setup, {contentParts: input.contentParts, modelReference}, ctx);

      await this.harness.commit(async (tx) => {
        const item = find((await pending(tx, id)).items, input);
        ctx.abortSignal?.throwIfAborted();

        item.content = copyJson(content) as typeof item.content;
        item.entry.data.contentParts = data.contentParts;
        retainAttachments(item, input.contentParts);
        item.revision = input.revision + 1;
      }, ctx);
    });
  }

  public remove(id: ConversationId, input: PendingMessageTarget, ctx: Context) {
    return this.harness.commit(async (tx) => {
      const {items, run} = await pending(tx, id);
      const item = find(items, input);

      items.splice(items.indexOf(item), 1);
      indexPending(items, await nextTurn(tx, id), run?.afterRun !== undefined);
      tx.settleSubmission(item.id, {status: "unanswered", reason: "aborted"});
    }, ctx);
  }

  public reorder(id: ConversationId, {before, after}: ReorderQueuePayload, ctx: Context) {
    return this.harness.commit(async (tx) => {
      const {items, run} = await pending(tx, id);
      const slots = items.flatMap((item, i) => (isPendingInput(item) && item.mode === "followUp" ? [i] : []));
      const ordered = new Map<number, InboxItem>(slots.map((slot) => [items[slot]!.id, items[slot]!]));

      if (
        before.length !== slots.length ||
        slots.some((slot, i) => items[slot]!.id !== before[i]) ||
        after.length !== slots.length ||
        new Set(after).size !== slots.length ||
        after.some((key) => !ordered.has(key))
      )
        throw new Error("The queue changed. Try moving the message again.");

      // Pi 1.12 selects by array position despite documenting submission order. Leave other slots alone.
      slots.forEach((slot, i) => {
        items[slot] = ordered.get(after[i]!)!;
      });

      indexPending(items, await nextTurn(tx, id), run?.afterRun !== undefined);
    }, ctx);
  }

  private modelForInput(id: ConversationId, input: SendMessagePayload | EditMessagePayload, ctx: Context): Promise<ModelReference> {
    return this.harness.commit(async (tx) => {
      if ("modelReference" in input) {
        await getValidatedSession(tx, id);
        return input.modelReference;
      }

      const {items} = await pending(tx, id);
      if ("revision" in input) find(items, input);

      const {model, thinkingLevel} = await tx.doc(AgentDoc, id);
      if (!model) throw new Error("No model selected.");

      return {id: model.modelId, providerId: model.provider, thinkingLevel: thinkingLevel ?? "off"};
    }, ctx);
  }

  private async prepare<T>(id: ConversationId, action: "send" | "edit", context: Context, work: (ctx: Context) => Promise<T>) {
    this.assertNotPreparing();

    const preparation = withCancel(context);
    this.preparing = {id, cancel: preparation.cancel};

    try {
      return await work(preparation.context);
    } catch (error) {
      if (action === "send" && preparation.context.abortSignal?.aborted) throw new SendCancelledError();
      throw error;
    } finally {
      this.preparing = undefined;
      preparation.cancel();
    }
  }
}
