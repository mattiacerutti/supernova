import type {Ctx} from "@earendil-works/chord";
import {SessionService} from "@supernova/contracts/services/chat/services";
import type {ForkSessionPayload} from "@supernova/contracts/services/catalog/procedures";
import {ForkSessionError} from "@supernova/contracts/services/catalog/procedures";
import type {SessionSummary} from "@supernova/contracts/services/catalog/schemas";
import type {OperationDeps} from "@supernova/engine/features/catalog/operations/deps";
import {releaseSession} from "@supernova/engine/features/catalog/operations/release";
import {errorMessage} from "@supernova/engine/lib/errors";

export async function forkSession(input: ForkSessionPayload, deps: OperationDeps, ctx: Ctx): Promise<SessionSummary> {
  const source = deps.catalog().find(input.sessionId);
  if (!source || source.archivedAt !== undefined) throw new ForkSessionError({message: "Session not found."});

  try {
    const session = await ctx.get(SessionService, {sessionId: input.sessionId});
    const seed = await session.history({turnId: input.turnId}, ctx);

    const id = crypto.randomUUID();
    await deps.catalog().create({
      id,
      projectPath: source.projectPath,
      ...(source.worktree ? {worktree: source.worktree} : {}),
      forkedFrom: source.id,
      ...(source.title ? {title: source.title} : {}),
    });

    try {
      const fork = await ctx.get(SessionService, {sessionId: id});
      await fork.seed(seed, ctx);
    } catch (error) {
      await releaseSession(id, deps).catch(() => undefined);
      await deps.catalog().delete({sessionId: id});
      throw error;
    }

    return deps.catalog().summary(id)!;
  } catch (cause) {
    throw new ForkSessionError({cause, message: errorMessage(cause, "Failed to fork session.")});
  }
}
