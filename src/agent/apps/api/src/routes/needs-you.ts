import { NeedsYouItemNotFoundError, NeedsYouStateLimitError, needsYouView, updateNeedsYouItem } from "@mycellios/adapters";
import { chiefOfStaffEnabled, NeedsYouItemChangedError, NeedsYouNotHeldError, pageNeedsYou } from "@mycellios/core";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./context.js";

/** Updates one person may make per minute in one Space: each one reads their whole list again. */
export const NEEDS_YOU_UPDATES_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
/** People tracked at once; the oldest window is dropped first. */
const RATE_ENTRIES_MAX = 10_000;
const recentUpdates = new Map<string, number[]>();

/**
 * A fixed per-process limit per person and Space; never shared with other procedures. Each API
 * instance counts on its own, so with several instances a person may make up to this many per
 * instance (accepted: the cap on stored rows and the per-person lock still bound the writes).
 */
function allowUpdate(key: string, now: number): boolean {
  const recent = (recentUpdates.get(key) ?? []).filter((at) => now - at < MINUTE_MS);
  if (recent.length >= NEEDS_YOU_UPDATES_PER_MINUTE) {
    recentUpdates.set(key, recent);
    return false;
  }
  recent.push(now);
  recentUpdates.delete(key);
  recentUpdates.set(key, recent);
  if (recentUpdates.size > RATE_ENTRIES_MAX) recentUpdates.delete(recentUpdates.keys().next().value!);
  return true;
}

/** For tests: forget every update counted so far. */
export function resetNeedsYouRateLimit(): void {
  recentUpdates.clear();
}

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3). `list` reads only; `update` is the
 * person's own action on one item (done, Useful / Not useful, raise anyway) and the only writer of
 * those choices: no Mico, routine or model tool calls it. Scoped to the caller's own Micos in the
 * request's Space, owner role only. While MYCELLIOS_CHIEF_OF_STAFF is turned off (0, false or off)
 * both answer "not available" and touch nothing.
 */
export function needsYouRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    needsYou: {
      list: authed.needsYou.list.handler(async ({ context, input }) => {
        if (!chiefOfStaffEnabled()) return { available: false, items: [], counts: { now: 0, today: 0 }, nextCursor: null, truncated: false };
        const { items, held, truncated } = await needsYouView(deps.prisma, { spaceId: context.actor.spaceId, userId: context.actor.userId });
        return { available: true, ...pageNeedsYou(items, input), truncated, actions: true, held };
      }),
      update: authed.needsYou.update.handler(async ({ context, input }) => {
        if (!chiefOfStaffEnabled()) return { available: false, changed: false };
        const scope = { spaceId: context.actor.spaceId, userId: context.actor.userId };
        if (!allowUpdate(`${scope.spaceId}\u0000${scope.userId}`, Date.now())) {
          throw new ORPCError("TOO_MANY_REQUESTS", { message: "Too many changes to this list; try again in a minute." });
        }
        try {
          const { changed } = await updateNeedsYouItem(deps.prisma, scope, input);
          return { available: true, changed };
        } catch (error) {
          if (error instanceof NeedsYouItemNotFoundError) throw new ORPCError("NOT_FOUND", { message: error.message });
          // The screen is behind what the person would see now: it reads the list again.
          if (error instanceof NeedsYouNotHeldError || error instanceof NeedsYouItemChangedError) throw new ORPCError("CONFLICT", { message: error.message });
          if (error instanceof NeedsYouStateLimitError) throw new ORPCError("TOO_MANY_REQUESTS", { message: error.message });
          throw error;
        }
      }),
    },
  };
}
