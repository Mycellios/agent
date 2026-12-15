import { collectNeedsYou } from "@mycellios/adapters";
import { chiefOfStaffEnabled, pageNeedsYou } from "@mycellios/core";
import type { RouterContext } from "./context.js";

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3, first slice). Read-only: it never
 * writes, starts a turn or calls a model. Scoped to the caller's own Micos in the request's Space.
 * While MYCELLIOS_CHIEF_OF_STAFF is off it answers "not available" and reads nothing.
 */
export function needsYouRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    needsYou: {
      list: authed.needsYou.list.handler(async ({ context, input }) => {
        if (!chiefOfStaffEnabled()) return { available: false, items: [], counts: { now: 0, today: 0 }, nextCursor: null, truncated: false };
        const { items, truncated } = await collectNeedsYou(deps.prisma, { spaceId: context.actor.spaceId, userId: context.actor.userId });
        return { available: true, ...pageNeedsYou(items, input), truncated };
      }),
    },
  };
}
