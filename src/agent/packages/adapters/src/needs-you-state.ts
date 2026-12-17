import type { NeedsYouItem, NeedsYouUpdateInput } from "@mycellios/contracts";
import {
  applyNeedsYouStates,
  effectiveNeedsYouState,
  isNeedsYouItemHeld,
  NEEDS_YOU_STATE_MAX,
  NEEDS_YOU_STATE_RETENTION_MS,
  NeedsYouItemChangedError,
  needsYouItemFamily,
  needsYouRowOf,
  needsYouRowsUnchangedSince,
  nextNeedsYouState,
  staleNeedsYouStateIds,
  type NeedsYouStateChange,
  type NeedsYouStateRow,
} from "@mycellios/core";
import { Prisma, withTransactionRetry, type PrismaClient } from "@mycellios/db";
import { randomUUID } from "node:crypto";
import { collectNeedsYou, forgottenItems, type NeedsYouCollected } from "./needs-you.js";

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

/**
 * The person's rows in this Space, newest first, at most NEEDS_YOU_STATE_MAX (older ones are
 * ignored). Rows untouched for 60 days are left out here, before anything is decided from them: they
 * neither hide nor hold back an item, and a write never carries their old state into a new row (the
 * write then deletes them).
 */
export async function readNeedsYouStates(
  prisma: Pick<Prisma.TransactionClient, "needsYouItemState">,
  scope: Scope,
  now: Date,
  /** Only one Mico's rows of one kind (every rule about such an item reads only those). */
  only?: { botId: string; kind: string },
): Promise<{ rows: NeedsYouStateRow[]; full: boolean }> {
  const found = await prisma.needsYouItemState.findMany({
    where: {
      spaceId: scope.spaceId, userId: scope.userId, updatedAt: { gte: new Date(now.getTime() - NEEDS_YOU_STATE_RETENTION_MS) },
      ...(only ? { botId: only.botId, kind: only.kind } : {}),
    },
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
  const [collected, states] = await Promise.all([collect(prisma, scope, now), readNeedsYouStates(prisma, scope, now)]);
  const view = applyNeedsYouStates(collected.items, states.rows, now);
  return { items: view.items, held: view.held, truncated: collected.truncated || view.heldTruncated };
}

/** The whole row: the caller holds the person's lock, so no other write runs in between. */
function upsertSql(scope: Scope, item: NeedsYouItem, change: NeedsYouStateChange, now: Date): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO needs_you_item_states AS s ("id", "spaceId", "userId", "botId", "itemKey", "itemSince", "itemCount", "kind",
      "state", "stateAt", "feedback", "feedbackAt", "createdAt", "updatedAt")
    VALUES (${randomUUID()}, ${scope.spaceId}, ${scope.userId}, ${item.botId}, ${item.key}, ${new Date(item.since)}, ${change.itemCount}, ${item.kind},
      ${change.state}, ${change.stateAt}, ${change.feedback}, ${change.feedbackAt}, ${now}, ${now})
    ON CONFLICT ("spaceId", "userId", "itemKey", "itemSince") DO UPDATE SET
      "botId" = EXCLUDED."botId", "kind" = EXCLUDED."kind", "itemCount" = EXCLUDED."itemCount",
      "state" = EXCLUDED."state", "stateAt" = EXCLUDED."stateAt",
      "feedback" = EXCLUDED."feedback", "feedbackAt" = EXCLUDED."feedbackAt", "updatedAt" = EXCLUDED."updatedAt"`;
}

/**
 * The lock every decision on this person's Needs you list in this Space takes, held to the end of the
 * transaction: a decision takes it exclusive; a reader that must not act on a decision made while it
 * runs (the evening check's publication) takes it shared, so such a decision either committed before
 * that reader's next read or waits until the reader has committed.
 *
 * Lock order (publication, Run now, decision): a conversation's row, then a Mico's row, then this
 * lock, last. The evening check's publication takes it (shared) after its conversation's row, and
 * after it only references a Mico (KEY SHARE, which no decision blocks); Run now takes its
 * conversation's row before the Mico's and never this lock; a decision takes the row of the Mico its
 * write references (KEY SHARE) before it and, holding it exclusive, waits on no other lock. Waiting on
 * a Mico or a conversation while holding it exclusive closes a deadlock with those two.
 */
export async function lockNeedsYouDecisions(tx: Pick<PrismaClient, "$queryRaw">, scope: Scope, mode: "exclusive" | "shared"): Promise<void> {
  const key = `needs-you:${scope.spaceId}:${scope.userId}`;
  if (mode === "exclusive") await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
  else await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))::text`;
}

/**
 * The person's action on one item they see now. The key and `since` must name an item of their own
 * list (held-back items included) in this Space, still of the kind and with no more things than
 * they were shown; its Mico comes from that item, never from the caller. A key whose item is still
 * listed in another version (a forgotten item whose set changed, an item with another `since`) is
 * refused as changed, so the screen reads the list again. Idempotent: a repeat changes nothing.
 * Under one lock per person and Space, in one transaction: rows untouched for 60 days go first, then
 * rows of items gone, then the cap is counted and the row written, so two writes at once never pass
 * the cap or decide on a row the other is changing. A row counts as gone only if this write read it,
 * unchanged, before reading the list, and not updated after `now` (the list's instant): a row another
 * write made or changed meanwhile is kept. A row of another kind in the item's slot (same key and
 * `since`) is taken over only if it is that unchanged row: one that appeared or changed meanwhile
 * makes the write refused as changed.
 */
export async function updateNeedsYouItem(
  prisma: PrismaClient,
  scope: Scope,
  input: NeedsYouUpdateInput,
  now: Date = new Date(),
  collect: Collect = collectNeedsYou,
): Promise<{ changed: boolean }> {
  const since = Date.parse(input.since);
  // Read before the list (never at the same time): the rows the cleanup may judge against it.
  const before = await readNeedsYouStates(prisma, scope, now);
  const collected = await collect(prisma, scope, now);
  const item = collected.items.find((entry) => entry.key === input.key && Date.parse(entry.since) === since);
  if (!item || !Number.isFinite(since)) {
    const family = needsYouItemFamily(input.key);
    if (collected.items.some((entry) => needsYouItemFamily(entry.key) === family)) throw new NeedsYouItemChangedError();
    throw new NeedsYouItemNotFoundError();
  }
  const owned = { spaceId: scope.spaceId, userId: scope.userId };
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    // The Mico's row first (lock order above): the write's reference to it never waits under the decision lock.
    await tx.$queryRaw`SELECT id FROM bots WHERE id = ${item.botId} FOR KEY SHARE`;
    await lockNeedsYouDecisions(tx, scope, "exclusive");
    const states = await readNeedsYouStates(tx, scope, now);
    const stored = states.rows.find((row) => row.itemKey === item.key && row.itemSince.getTime() === since) ?? null;
    const change = nextNeedsYouState(stored?.kind === item.kind ? stored : null, item,
      { action: input.action, kind: input.kind, count: input.count }, isNeedsYouItemHeld(item, states.rows, now), now);
    if (!change) return { changed: false };
    // The slot holds a row of another kind (an approval opened again, or the question it showed as)
    // that appeared or changed while this write read its list: the person acted on what is now
    // another item, so the write is refused rather than overwriting that choice.
    if (stored && stored.kind !== item.kind && needsYouRowsUnchangedSince([stored], before.rows).length === 0) {
      throw new NeedsYouItemChangedError();
    }
    const expired = new Date(now.getTime() - NEEDS_YOU_STATE_RETENTION_MS);
    await tx.needsYouItemState.deleteMany({ where: { ...owned, updatedAt: { lt: expired } } });
    const judged = needsYouRowsUnchangedSince(states.rows, before.rows);
    const gone = staleNeedsYouStateIds(judged, collected.items, collected.truncated, now).filter((id) => id !== stored?.id);
    if (gone.length) await tx.needsYouItemState.deleteMany({ where: { ...owned, id: { in: gone } } });
    if (!stored && await tx.needsYouItemState.count({ where: owned }) >= NEEDS_YOU_STATE_MAX) throw new NeedsYouStateLimitError();
    await tx.$executeRaw(upsertSql(scope, item, change, now));
    return { changed: true };
  }));
}

/**
 * Whether the person set aside this Mico's current forgotten entry in Needs you (phase 5 topics): its
 * Done still holds, they rated it Not useful, or forgotten items of this Mico are held back (and this
 * one was not raised anyway). The states exist per entry, the exact set of items it stands for, never
 * per item: this is the same reading the list applies, so once the set changes the entry is new and
 * nothing is set aside. This Mico's entry and its rows are read directly (no bound shared with other
 * Micos), under the switch the caller passes. Reads only; no entry (nothing forgotten) sets nothing aside.
 */
export async function forgottenEntrySetAside(
  prisma: PrismaClient,
  scope: Scope & { botId: string },
  now: Date,
  options: { openLoops: boolean },
): Promise<boolean> {
  const tenant = { spaceId: scope.spaceId, userId: scope.userId };
  const [source, states] = await Promise.all([
    forgottenItems(prisma, tenant, now, { botId: scope.botId, openLoops: options.openLoops }),
    readNeedsYouStates(prisma, tenant, now, { botId: scope.botId, kind: "forgotten" }),
  ]);
  const entry = source.found.find((found) => found.botId === scope.botId && found.kind === "forgotten");
  if (!entry) return false;
  const row = needsYouRowOf({ key: entry.key, since: entry.since.toISOString(), kind: entry.kind }, states.rows);
  if (effectiveNeedsYouState({ count: entry.count }, row) === "done") return true;
  if (row?.feedback === "not_useful") return true;
  return row?.state !== "raised" && isNeedsYouItemHeld({ kind: entry.kind, botId: entry.botId }, states.rows, now);
}
