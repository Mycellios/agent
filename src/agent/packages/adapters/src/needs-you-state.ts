import type { NeedsYouAction, NeedsYouItem, NeedsYouUpdateInput } from "@mycellios/contracts";
import {
  applyNeedsYouStates,
  isNeedsYouItemHeld,
  NEEDS_YOU_STATE_MAX,
  nextNeedsYouState,
  staleNeedsYouStateIds,
  type NeedsYouStateChange,
  type NeedsYouStateRow,
} from "@mycellios/core";
import { Prisma, type PrismaClient } from "@mycellios/db";
import { randomUUID } from "node:crypto";
import { collectNeedsYou, type NeedsYouCollected } from "./needs-you.js";

/**
 * What the person told the merged "Needs you" list (specs/proactive-micos, phase 3), stored in
 * `needs_you_item_states` under its tenant policy (the caller's Space and user). Only
 * `needsYou.update` writes it, for the Space's owner; no Mico, routine or model tool reaches it.
 * Rows hold no content: the item's key and `since`, its kind, its Mico, the state and feedback.
 */

type Scope = { spaceId: string; userId: string };
type Collect = (prisma: PrismaClient, scope: Scope, now: Date) => Promise<NeedsYouCollected>;

export class NeedsYouItemNotFoundError extends Error {
  constructor() {
    super("This item is not in your Needs you list.");
    this.name = "NeedsYouItemNotFoundError";
  }
}

export class NeedsYouStateLimitError extends Error {
  constructor() {
    super("Too many saved Needs you choices; older ones are removed over time.");
    this.name = "NeedsYouStateLimitError";
  }
}

const STATE_VALUES = new Set(["done", "raised"]);
const FEEDBACK_VALUES = new Set(["useful", "not_useful"]);

/** The person's rows in this Space, newest first, at most NEEDS_YOU_STATE_MAX (older ones are ignored). */
export async function readNeedsYouStates(prisma: PrismaClient, scope: Scope): Promise<{ rows: NeedsYouStateRow[]; full: boolean }> {
  const found = await prisma.needsYouItemState.findMany({
    where: { spaceId: scope.spaceId, userId: scope.userId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: NEEDS_YOU_STATE_MAX + 1,
    select: {
      id: true, itemKey: true, itemSince: true, itemCount: true, kind: true, botId: true,
      state: true, stateAt: true, feedback: true, feedbackAt: true, updatedAt: true,
    },
  });
  const list = Array.isArray(found) ? found : [];
  const rows = list.slice(0, NEEDS_YOU_STATE_MAX).map((row): NeedsYouStateRow => ({
    ...row,
    state: row.state && STATE_VALUES.has(row.state) ? (row.state as NeedsYouStateRow["state"]) : null,
    feedback: row.feedback && FEEDBACK_VALUES.has(row.feedback) ? (row.feedback as NeedsYouStateRow["feedback"]) : null,
  }));
  return { rows, full: list.length > NEEDS_YOU_STATE_MAX };
}

export type NeedsYouViewResult = { items: NeedsYouItem[]; held: NeedsYouItem[]; truncated: boolean };

/** The list as the person sees it: done items left out, held-back items apart, feedback shown. */
export async function needsYouView(prisma: PrismaClient, scope: Scope, now: Date = new Date(), collect: Collect = collectNeedsYou): Promise<NeedsYouViewResult> {
  const [collected, states] = await Promise.all([collect(prisma, scope, now), readNeedsYouStates(prisma, scope)]);
  const view = applyNeedsYouStates(collected.items, states.rows, now);
  return { items: view.items, held: view.held, truncated: collected.truncated || view.heldTruncated };
}

/** The columns an action writes; the rest of an existing row is left as another write left it. */
function upsertSql(scope: Scope, item: NeedsYouItem, action: NeedsYouAction, change: NeedsYouStateChange, now: Date): Prisma.Sql {
  const since = new Date(item.since);
  const update = action === "done"
    ? Prisma.sql`"state" = 'done', "stateAt" = ${change.stateAt}, "itemCount" = GREATEST(s."itemCount", ${change.itemCount}), "updatedAt" = ${now}`
    : action === "raise_anyway"
      // Raising anyway never undoes a done written meanwhile.
      ? Prisma.sql`"state" = CASE WHEN s."state" = 'done' THEN s."state" ELSE 'raised' END,
          "stateAt" = CASE WHEN s."state" = 'done' THEN s."stateAt" ELSE ${change.stateAt} END, "updatedAt" = ${now}`
      : Prisma.sql`"feedback" = ${change.feedback}, "feedbackAt" = ${change.feedbackAt}, "updatedAt" = ${now}`;
  return Prisma.sql`
    INSERT INTO needs_you_item_states AS s ("id", "spaceId", "userId", "botId", "itemKey", "itemSince", "itemCount", "kind",
      "state", "stateAt", "feedback", "feedbackAt", "createdAt", "updatedAt")
    VALUES (${randomUUID()}, ${scope.spaceId}, ${scope.userId}, ${item.botId}, ${item.key}, ${since}, ${change.itemCount}, ${item.kind},
      ${change.state}, ${change.stateAt}, ${change.feedback}, ${change.feedbackAt}, ${now}, ${now})
    ON CONFLICT ("spaceId", "userId", "itemKey", "itemSince") DO UPDATE SET ${update}`;
}

/**
 * The person's action on one item they see now. The key and `since` must name an item of their own
 * list (held-back items included) in this Space; its kind and Mico come from that item, never from
 * the caller. Idempotent: a repeat changes nothing. Rows that can go (60 days old, or of items gone)
 * are deleted on the same write.
 */
export async function updateNeedsYouItem(
  prisma: PrismaClient,
  scope: Scope,
  input: NeedsYouUpdateInput,
  now: Date = new Date(),
  collect: Collect = collectNeedsYou,
): Promise<{ changed: boolean }> {
  const since = Date.parse(input.since);
  const [collected, states] = await Promise.all([collect(prisma, scope, now), readNeedsYouStates(prisma, scope)]);
  const item = collected.items.find((entry) => entry.key === input.key && Date.parse(entry.since) === since);
  if (!item || !Number.isFinite(since)) throw new NeedsYouItemNotFoundError();
  const current = states.rows.find((row) => row.itemKey === item.key && row.itemSince.getTime() === since) ?? null;
  const change = nextNeedsYouState(current, item, input.action, isNeedsYouItemHeld(item, states.rows, now), now);
  if (!change) return { changed: false };
  const stale = staleNeedsYouStateIds(states.rows, collected.items, collected.truncated, now);
  const remaining = states.rows.length - stale.length;
  if (!current && (states.full || remaining >= NEEDS_YOU_STATE_MAX)) throw new NeedsYouStateLimitError();
  if (stale.length) {
    await prisma.needsYouItemState.deleteMany({ where: { id: { in: stale }, spaceId: scope.spaceId, userId: scope.userId } });
  }
  await prisma.$executeRaw(upsertSql(scope, item, input.action, change, now));
  return { changed: true };
}
