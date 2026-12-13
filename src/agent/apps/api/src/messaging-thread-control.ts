import type { Actor } from "@mycellios/contracts";
import { resetThreadContext, runAsTenant, ThreadContextBusyError } from "@mycellios/db";
import type { RouterDeps } from "./router.js";
import { resolveThreadTarget, stopThreadRuns } from "./thread-target.js";
import { stopWorkForThread } from "./work-controls.js";

type Deps = Pick<RouterDeps, "prisma" | "sandbox" | "events" | "jobs">;

/**
 * /new and /stop from a chat app's command menu (Discord), acting on the linked Mico's main
 * conversation exactly as the New chat and Stop buttons do. Returns the private reply text.
 */
export function createMessagingThreadControl(deps: Deps) {
  return async (
    identity: { userId: string; spaceId: string; botId: string },
    command: "new" | "stop",
  ): Promise<string> => {
    const [user, bot] = await Promise.all([
      deps.prisma.user.findUnique({ where: { id: identity.userId }, select: { email: true } }),
      deps.prisma.bot.findFirst({
        where: {
          id: identity.botId,
          spaceId: identity.spaceId,
          userId: identity.userId,
          archivedAt: null,
        },
        select: { id: true, name: true },
      }),
    ]);
    if (!user || !bot) return "This Mico is not available any more.";
    const actor: Actor = {
      userId: identity.userId,
      spaceId: identity.spaceId,
      email: user.email,
      isDeploymentOwner: false,
    };
    return runAsTenant(actor, async () => {
      const target = await resolveThreadTarget(deps.prisma, actor, { botId: bot.id });
      if (command === "stop") {
        await stopThreadRuns(deps, actor, target);
        await stopWorkForThread(deps, actor, target.threadId);
        return `Stopped "${bot.name}".`;
      }
      try {
        const result = await resetThreadContext(deps.prisma, actor, {
          threadId: target.threadId,
          botId: bot.id,
          clientNonce: `chat-command:new:${Date.now()}`,
        });
        if (result.eventSeq !== null)
          await deps.events.notify(target.threadId, result.eventSeq).catch(() => undefined);
        return `Started a new conversation with "${bot.name}".`;
      } catch (error) {
        if (error instanceof ThreadContextBusyError)
          return `"${bot.name}" is still working. Run /stop first, then /new.`;
        throw error;
      }
    });
  };
}
