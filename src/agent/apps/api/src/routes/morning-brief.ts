import { ORPCError } from "@orpc/server";
import { morningBriefStatus, updateMorningBrief } from "@mycellios/adapters";
import type { RouterContext } from "./context.js";

export const MORNING_BRIEF_REFUSALS = {
  off: ["BAD_REQUEST", "The morning brief is turned off on this server."],
  not_found: ["NOT_FOUND", "Mico not found."],
  no_timezone: ["BAD_REQUEST", "Save your time zone in your profile first."],
  unreadable: ["CONFLICT", "This Mico's saved preferences could not be read, so they were not changed."],
  engine: ["BAD_REQUEST", "This Mico answers with a CLI engine. The morning brief needs a Mico that answers with a model on the server."],
  failed: ["BAD_REQUEST", "The morning brief could not be set up. Try again."],
} as const;

/**
 * The person's morning brief (specs/proactive-micos, phase 3). Owner only (not a shared-Space
 * procedure); these are the only way to turn it on, change it or move it to another Mico.
 */
export function morningBriefRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const scopeOf = (actor: { spaceId: string; userId: string }) => ({ spaceId: actor.spaceId, userId: actor.userId });
  return {
    morningBrief: {
      status: authed.morningBrief.status.handler(({ context }) => morningBriefStatus(deps.prisma, scopeOf(context.actor))),
      update: authed.morningBrief.update.handler(async ({ context, input }) => {
        const result = await updateMorningBrief(deps, scopeOf(context.actor), input);
        if (!result.ok) {
          const [code, message] = MORNING_BRIEF_REFUSALS[result.code];
          throw new ORPCError(code, { message });
        }
        return morningBriefStatus(deps.prisma, scopeOf(context.actor));
      }),
    },
  };
}
