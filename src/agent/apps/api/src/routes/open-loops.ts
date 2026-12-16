import { ORPCError } from "@orpc/server";
import { runContinueJob } from "@mycellios/adapter-kit";
import { openLoopsStatus, updateOpenLoops } from "@mycellios/adapters";
import { OPEN_LOOPS_SOURCE, openLoopsEnabled } from "@mycellios/core";
import { getLogger } from "@mycellios/logging";
import { queueOpenLoopsRun } from "../routine-rerun.js";
import type { RouterContext } from "./context.js";

export const OPEN_LOOPS_REFUSALS = {
  off: ["BAD_REQUEST", "The evening check of open loops is turned off on this server."],
  not_found: ["NOT_FOUND", "Mico not found."],
  no_timezone: ["BAD_REQUEST", "Save your time zone in your profile first."],
  unreadable: ["CONFLICT", "This Mico's saved preferences could not be read, so they were not changed."],
  engine: ["BAD_REQUEST", "This Mico answers with a CLI engine. The evening check needs a Mico that answers with a model on the server."],
  failed: ["BAD_REQUEST", "The evening check could not be set up. Try again."],
  paused: ["BAD_REQUEST", "Turn the evening check on first."],
} as const;

/**
 * A Mico's evening check of open loops (specs/proactive-micos, phase 5). Only the owner of the Mico
 * reaches these procedures (not a shared-Space procedure); they are the only way to turn it on,
 * change its hour or run it now.
 */
export function openLoopsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const scopeOf = (actor: { spaceId: string; userId: string }, botId: string) => ({ spaceId: actor.spaceId, userId: actor.userId, botId });
  const status = async (actor: { spaceId: string; userId: string }, botId: string) => {
    const state = await openLoopsStatus(deps.prisma, scopeOf(actor, botId));
    if (!state) throw new ORPCError("NOT_FOUND", { message: OPEN_LOOPS_REFUSALS.not_found[1] });
    return state;
  };
  return {
    openLoops: {
      status: authed.openLoops.status.handler(({ context, input }) => status(context.actor, input.botId)),
      update: authed.openLoops.update.handler(async ({ context, input }) => {
        const { botId, ...patch } = input;
        const result = await updateOpenLoops(deps, scopeOf(context.actor, botId), patch);
        if (!result.ok) {
          const [code, message] = OPEN_LOOPS_REFUSALS[result.code];
          throw new ORPCError(code, { message: result.code === "failed" && result.message ? result.message : message });
        }
        return status(context.actor, botId);
      }),
      runNow: authed.openLoops.runNow.handler(async ({ context, input }) => {
        // A press from a page opened before the switch went off reads nothing at all.
        if (!openLoopsEnabled()) throw new ORPCError(OPEN_LOOPS_REFUSALS.off[0], { message: OPEN_LOOPS_REFUSALS.off[1] });
        const routine = await deps.prisma.routine.findFirst({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            botId: input.botId,
            // Managed by provenance AND no credential behind it, as everywhere else (managedRoutineSource).
            createdByTokenName: OPEN_LOOPS_SOURCE,
            createdByTokenId: null,
            bot: { archivedAt: null },
          },
          select: { id: true, botId: true, prompt: true },
        });
        if (!routine) throw new ORPCError("BAD_REQUEST", { message: OPEN_LOOPS_REFUSALS.paused[1] });
        const queued = await queueOpenLoopsRun(ctx, context.actor, routine);
        if ("code" in queued) {
          const [code, message] = OPEN_LOOPS_REFUSALS[queued.code];
          throw new ORPCError(code, { message });
        }
        if ("nothing" in queued) return { runId: null, nothing: true };
        if (queued.created) {
          await deps.jobs.enqueue(runContinueJob(queued.run.id)).catch((error) => {
            getLogger().error("openLoops runNow enqueue", error);
          });
        }
        return { runId: queued.run.id, nothing: false };
      }),
    },
  };
}
