import { ORPCError } from "@orpc/server";
import { runContinueJob } from "@mycellios/adapter-kit";
import { proactiveLookStatus, updateProactiveLook } from "@mycellios/adapters";
import { PROACTIVE_LOOK_SOURCE, proactiveLooksEnabled } from "@mycellios/core";
import { IsolationError } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { queueRoutineRun } from "../routine-rerun.js";
import type { RouterContext } from "./context.js";

const REFUSALS = {
  off: ["BAD_REQUEST", "Proactive looks are turned off on this server."],
  not_found: ["NOT_FOUND", "Mico not found."],
  unreadable: ["CONFLICT", "This Mico's saved preferences could not be read, so they were not changed."],
  busy: ["CONFLICT", "The proactive look is being set up. Try again in a moment."],
  failed: ["BAD_REQUEST", "The proactive look could not be set up. Try again."],
} as const;

/**
 * A Mico's proactive look (specs/proactive-micos, phase 2). Only the owner of the Mico reaches
 * these procedures, and they are the only way to turn a look on or back on after a pause.
 */
export function proactiveRoutes(ctx: RouterContext) {
  const { deps, repos, authed } = ctx;
  const scopeOf = (actor: { spaceId: string; userId: string }, botId: string) => ({ spaceId: actor.spaceId, userId: actor.userId, botId });
  const mcp = deps.mcp?.callServerTool ? { callServerTool: deps.mcp.callServerTool.bind(deps.mcp) } : undefined;
  const status = async (actor: { spaceId: string; userId: string }, botId: string, includeAccounts = false) => {
    const state = await proactiveLookStatus(deps.prisma, scopeOf(actor, botId), process.env, undefined, includeAccounts ? { mcp } : undefined, deps.mcp);
    if (!state) throw new ORPCError("NOT_FOUND", { message: REFUSALS.not_found[1] });
    return state;
  };
  return {
    proactive: {
      status: authed.proactive.status.handler(({ context, input }) => status(context.actor, input.botId, input.includeAccounts)),
      update: authed.proactive.update.handler(async ({ context, input }) => {
        const { botId, includeAccounts, ...patch } = input;
        const scope = scopeOf(context.actor, botId);
        const result = patch.watch?.accountId ? await updateProactiveLook(deps, scope, patch, process.env, undefined, { mcp }) : await updateProactiveLook(deps, scope, patch);
        if (!result.ok) {
          const [code, message] = REFUSALS[result.code];
          throw new ORPCError(code, { message });
        }
        return status(context.actor, botId, includeAccounts || !!patch.watch);
      }),
      runNow: authed.proactive.runNow.handler(async ({ context, input }) => {
        if (!proactiveLooksEnabled()) throw new ORPCError("BAD_REQUEST", { message: REFUSALS.off[1] });
        const routine = await deps.prisma.routine.findFirst({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            botId: input.botId,
            // Managed by provenance AND no credential behind it, as everywhere else (managedRoutineSource).
            createdByTokenName: PROACTIVE_LOOK_SOURCE,
            createdByTokenId: null,
            bot: { archivedAt: null },
          },
          select: { id: true, botId: true, prompt: true },
        });
        if (!routine) throw new ORPCError("NOT_FOUND", { message: "Turn the proactive look on first." });
        const bot = await repos.getBot(context.actor, routine.botId);
        if (!bot.thread) throw new IsolationError();
        // The same path as a routine's Run: a run the person asked for, never counted or held back by the daily limit.
        const { run, created } = await queueRoutineRun(ctx, context.actor, routine, input.clientNonce);
        if (created) {
          await deps.jobs.enqueue(runContinueJob(run.id)).catch((error) => {
            getLogger().error("proactive runNow enqueue", error);
          });
        }
        return { runId: run.id };
      }),
    },
  };
}
