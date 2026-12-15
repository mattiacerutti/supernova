import type {Ctx} from "@earendil-works/chord";
import {failureOf} from "@supernova/contracts/lib/errors";
import {ChatErrors, ChatService} from "@supernova/contracts/services/chat/services";
import {SendCancelledError} from "@supernova/contracts/services/chat/procedures";
import type {CreateSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import {CreateSessionError} from "@supernova/contracts/services/sessions/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {releaseSession} from "@supernova/agent-runtime/features/sessions/operations/release-session";
import {createWorktree, removeWorktree} from "@supernova/agent-runtime/features/sessions/lib/worktrees";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";

export async function createSession(payload: CreateSessionPayload, deps: OperationDeps, ctx: Ctx): Promise<void> {
  const {id, message, projectPath, workspace: selection} = payload;
  const undos: Array<() => Promise<unknown>> = [];
  if (deps.creating.has(id)) throw new CreateSessionError({message: "A session with this id already exists."});
  // Stop during setup must let Git finish so the worktree can be removed safely.
  let cancelled = false;
  if (message)
    deps.creating.set(id, () => {
      cancelled = true;
    });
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
      if (cancelled) throw new SendCancelledError();
    }

    await deps.sessions().create({id, projectPath, ...(worktree ? {worktree} : {})});
    undos.push(() => deps.sessions().delete({sessionId: id}));
    undos.push(() => releaseSession({sessionId: id, projectRoot: worktree?.path ?? projectPath}, deps));

    try {
      const chat = expectGranted(await ctx.get(ChatService, {sessionId: id}), "server");
      if (cancelled) throw new SendCancelledError();
      if (message) {
        deps.creating.set(id, () => chat.abort(ctx));
        await chat.sendMessage(message, ctx);
      }
    } catch (cause) {
      if (failureOf(cause, ChatErrors.sendMessage)) throw new SendCancelledError();
      throw new CreateSessionError({cause, message: errorMessage(cause, "Failed to start the session.")});
    }
  } catch (cause) {
    // Undo failures must not hide the creation failure.
    while (undos.length > 0) {
      await undos.pop()!().catch(() => undefined);
    }
    throw cause;
  } finally {
    if (message) deps.creating.delete(id);
  }
}
