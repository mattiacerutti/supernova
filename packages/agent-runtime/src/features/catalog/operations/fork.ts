import type {Ctx} from "@earendil-works/chord";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {ForkSessionPayload} from "@supernova/contracts/services/catalog/procedures";
import {ForkSessionError} from "@supernova/contracts/services/catalog/procedures";
import type {ListedSession} from "@supernova/contracts/services/catalog/services";
import type {OperationDeps} from "@supernova/agent-runtime/features/catalog/operations/deps";
import {releaseSession} from "@supernova/agent-runtime/features/catalog/operations/release";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";

export async function forkSession(input: ForkSessionPayload, deps: OperationDeps, ctx: Ctx): Promise<ListedSession> {
  const source = deps.catalog().find(input.sessionId);
  if (!source || source.archivedAt !== undefined) throw new ForkSessionError({message: "Session not found."});

  try {
    const seed = await expectGranted(await ctx.get(ChatService, {sessionId: input.sessionId}), "server").historyUntil({turnId: input.turnId}, ctx);

    const id = crypto.randomUUID();
    await deps.catalog().create({
      id,
      projectPath: source.projectPath,
      ...(source.worktree ? {worktree: source.worktree} : {}),
      forkedFrom: source.id,
      ...(source.title ? {title: source.title} : {}),
    });

    try {
      await expectGranted(await ctx.get(ChatService, {sessionId: id}), "server").importHistory(seed, ctx);
    } catch (error) {
      await releaseSession(id, deps).catch(() => undefined);
      await deps.catalog().delete({sessionId: id});
      throw error;
    }

    return (await deps.catalog().record({sessionId: id}))!;
  } catch (cause) {
    throw new ForkSessionError({cause, message: errorMessage(cause, "Failed to fork session.")});
  }
}
