import type {Ctx} from "@earendil-works/chord";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {CreateSessionPayload} from "@supernova/contracts/services/sessions/procedures";
import {CreateSessionError} from "@supernova/contracts/services/sessions/procedures";
import type {SessionWorktree} from "@supernova/contracts/services/sessions/schemas";
import type {OperationDeps} from "@supernova/agent-runtime/features/sessions/operations/deps";
import {discardSession} from "@supernova/agent-runtime/features/sessions/operations/release-session";
import {createWorktree, removeWorktree, worktreeIdentity} from "@supernova/agent-runtime/features/sessions/lib/worktrees";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";

export async function createSession(payload: CreateSessionPayload, deps: OperationDeps, ctx: Ctx): Promise<void> {
  const {id, message, projectPath, workspace: selection} = payload;
  const undos: Array<() => Promise<unknown>> = [];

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
    }

    await deps.sessions().create({id, projectPath, ...(worktree ? {worktree, worktreeIdentity: await worktreeIdentity(projectPath, worktree, deps.worktreesRoot())} : {})});
    undos.push(() => deps.sessions().delete({sessionId: id}));
    undos.push(() => discardSession({sessionId: id, projectRoot: worktree?.path ?? projectPath}, deps));

    try {
      const chat = expectGranted(await ctx.get(ChatService, {sessionId: id}), "server");
      if (message) await chat.sendMessage(message, ctx);
    } catch (cause) {
      throw new CreateSessionError({cause, message: errorMessage(cause, "Failed to start the session.")});
    }
  } catch (cause) {
    // Undo failures must not hide the creation failure.
    while (undos.length > 0) {
      await undos.pop()!().catch(() => undefined);
    }

    throw cause;
  }
}
