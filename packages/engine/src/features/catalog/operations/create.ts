import type {Ctx} from "@earendil-works/chord";
import {awaitWithContext, withCancel} from "@earendil-works/chord/context";
import {failureOf} from "@supernova/contracts/lib/errors";
import {ChatErrors, ChatService} from "@supernova/contracts/services/chat/services";
import {SendCancelledError} from "@supernova/contracts/services/chat/procedures";
import type {CreateSessionPayload} from "@supernova/contracts/services/catalog/procedures";
import {CreateSessionError} from "@supernova/contracts/services/catalog/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/catalog/schemas";
import type {OperationDeps} from "@supernova/engine/features/catalog/operations/deps";
import {releaseSession} from "@supernova/engine/features/catalog/operations/release";
import {createWorktree, removeWorktree} from "@supernova/engine/features/workspace/contract";
import {expectGranted} from "@supernova/engine/lib/chord/principals";
import {errorMessage} from "@supernova/engine/lib/errors";

export async function createSession(payload: CreateSessionPayload, deps: OperationDeps, ctx: Ctx): Promise<void> {
  const {id, message, projectPath, workspace: selection} = payload;
  const undos: Array<() => Promise<unknown>> = [];
  const starting = deps.starting();
  if (starting.has(id) || deps.catalog().find(id)) throw new CreateSessionError({message: "A session with this id already exists."});
  const setup = withCancel(ctx);
  if (message) starting.set(id, setup.cancel);
  try {
    let worktree: SessionWorktree | undefined;

    if (selection?.mode === "worktree") {
      deps.status().change(id, {kind: "setup", step: "worktree"});

      try {
        worktree = await createWorktree({baseRef: selection.baseRef, projectPath, storageRoot: deps.worktreesRoot()});
      } finally {
        deps.status().change(id, {kind: "setup", step: null});
      }

      const created = worktree;
      undos.push(() => removeWorktree({projectPath, worktree: created}));
      // Let Git finish before acting on Stop so rollback can remove the worktree.
      if (setup.context.abortSignal?.aborted) throw new SendCancelledError();
    }

    const record = await deps.catalog().create({id, projectPath, ...(worktree ? {worktree} : {})});
    undos.push(() => deps.catalog().delete({sessionId: id}));
    undos.push(() => releaseSession(id, deps));

    if (setup.context.abortSignal?.aborted) throw new SendCancelledError();
    try {
      const chat = expectGranted(await awaitWithContext(ctx.get(ChatService, {sessionId: id, conversationId: record.conversation}), setup.context), "server");
      setup.context.abortSignal?.throwIfAborted();
      if (message) {
        // Dispatch before handing Stop to the chat, without yielding between the two.
        const sent = chat.send(message, ctx);
        starting.delete(id);
        await sent;
      }
    } catch (cause) {
      // The chat's error arrives as a plain PluginError; the sessions contract declares its own.
      if (setup.context.abortSignal?.aborted || failureOf(cause, ChatErrors.send) === "SendCancelledError") throw new SendCancelledError();
      throw new CreateSessionError({cause, message: errorMessage(cause, "Failed to start the session.")});
    }
  } catch (cause) {
    // Undo failures must not hide the creation failure.
    while (undos.length > 0) {
      await undos.pop()!().catch(() => undefined);
    }
    throw cause;
  } finally {
    if (starting.get(id) === setup.cancel) starting.delete(id);
    setup.cancel();
  }
}
