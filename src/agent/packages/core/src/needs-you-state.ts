import type { NeedsYouAction, NeedsYouFeedback, NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_HELD_MAX } from "@mycellios/contracts";

/**
 * What the person told the merged "Needs you" list (specs/proactive-micos, phase 3): done, raise
 * anyway, Useful / Not useful. Pure and deterministic; the adapter reads and writes the rows. Only
 * the person writes them (`needsYou.update`, owner role): no Mico, routine or model tool can.
 *
 * A row stands for one occurrence of an item: its stable key plus the `since` the list gave it. An
 * item that comes back later (a run that asks again, a new oldest forgotten item) has a new `since`,
 * so it is new and shows again.
 */

/** Only these kinds can be held back; approvals, questions, takeovers and failures never are. */
export const NEEDS_YOU_HOLDABLE_KINDS: ReadonlySet<NeedsYouKind> = new Set(["raised_look", "forgotten"]);
/** Not useful this many times on items of one kind from one Mico, within the window, holds that kind back. */
export const NEEDS_YOU_HOLD_NOT_USEFUL = 2;
export const NEEDS_YOU_HOLD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** Rows untouched for this long are deleted at the person's next write. */
export const NEEDS_YOU_STATE_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;
/** At most this many rows per person and Space; past it a new row is refused until older ones go. */
export const NEEDS_YOU_STATE_MAX = 2000;

export type NeedsYouStateValue = "done" | "raised";

/** One stored row, as the adapter reads it. */
export type NeedsYouStateRow = {
  id: string;
  itemKey: string;
  itemSince: Date;
  itemCount: number;
  kind: string;
  botId: string;
  state: NeedsYouStateValue | null;
  stateAt: Date | null;
  feedback: NeedsYouFeedback | null;
  feedbackAt: Date | null;
  updatedAt: Date;
};

const occurrence = (key: string, since: number) => `${since}|${key}`;
const holdGroup = (kind: string, botId: string) => `${kind}|${botId}`;

/** The row of an item's current occurrence, if any. */
function rowsByOccurrence(rows: readonly NeedsYouStateRow[]): Map<string, NeedsYouStateRow> {
  const map = new Map<string, NeedsYouStateRow>();
  for (const row of rows) map.set(occurrence(row.itemKey, row.itemSince.getTime()), row);
  return map;
}

/**
 * Kinds held back per Mico: within the last 14 days, at least two Not useful on items of that kind
 * from that Mico, and the newest Useful / Not useful of that kind and Mico is Not useful (a later
 * Useful lifts the hold). Only holdable kinds are ever held.
 */
export function heldNeedsYouGroups(rows: readonly NeedsYouStateRow[], now: Date): Set<string> {
  const since = now.getTime() - NEEDS_YOU_HOLD_WINDOW_MS;
  const groups = new Map<string, { notUseful: number; newest: { at: number; feedback: NeedsYouFeedback } | null }>();
  for (const row of rows) {
    if (!row.feedback || !row.feedbackAt || !NEEDS_YOU_HOLDABLE_KINDS.has(row.kind as NeedsYouKind)) continue;
    const at = row.feedbackAt.getTime();
    if (!(at >= since)) continue;
    const key = holdGroup(row.kind, row.botId);
    const group = groups.get(key) ?? { notUseful: 0, newest: null };
    if (row.feedback === "not_useful") group.notUseful += 1;
    if (!group.newest || at > group.newest.at || (at === group.newest.at && row.feedback === "not_useful")) {
      group.newest = { at, feedback: row.feedback };
    }
    groups.set(key, group);
  }
  return new Set([...groups].filter(([, group]) => group.notUseful >= NEEDS_YOU_HOLD_NOT_USEFUL
    && group.newest?.feedback === "not_useful").map(([key]) => key));
}

/** Whether a stored "done" still hides the item: same occurrence and no more things than when marked. */
function hiddenAsDone(item: NeedsYouItem, row: NeedsYouStateRow | undefined): boolean {
  return row?.state === "done" && item.count <= row.itemCount;
}

export type NeedsYouView = { items: NeedsYouItem[]; held: NeedsYouItem[]; heldTruncated: boolean };

/**
 * Applies what the person said to the ranked list (order kept): an item marked done is left out
 * while it stands for the same thing; a holdable item of a held kind and Mico goes to `held` unless
 * the person raised it anyway; everything else stays, with the person's feedback. Feedback alone
 * never hides an item, and approvals, questions, takeovers and failures are never held.
 */
export function applyNeedsYouStates(items: readonly NeedsYouItem[], rows: readonly NeedsYouStateRow[], now: Date): NeedsYouView {
  const byOccurrence = rowsByOccurrence(rows);
  const heldGroups = heldNeedsYouGroups(rows, now);
  const visible: NeedsYouItem[] = [];
  const held: NeedsYouItem[] = [];
  for (const item of items) {
    const row = byOccurrence.get(occurrence(item.key, Date.parse(item.since)));
    if (hiddenAsDone(item, row)) continue;
    const withFeedback = { ...item, feedback: row?.feedback ?? null };
    if (NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) && heldGroups.has(holdGroup(item.kind, item.botId)) && row?.state !== "raised") {
      held.push(withFeedback);
    } else {
      visible.push(withFeedback);
    }
  }
  return { items: visible, held: held.slice(0, NEEDS_YOU_HELD_MAX), heldTruncated: held.length > NEEDS_YOU_HELD_MAX };
}

/** What a write stores for one occurrence; null when nothing changes (the call is idempotent). */
export type NeedsYouStateChange = {
  state: NeedsYouStateValue | null;
  stateAt: Date | null;
  feedback: NeedsYouFeedback | null;
  feedbackAt: Date | null;
  itemCount: number;
};

export class NeedsYouNotHeldError extends Error {
  constructor() {
    super("This item is not held back.");
    this.name = "NeedsYouNotHeldError";
  }
}

/**
 * The row after an action. `done` records the item's current count (a growing count shows it
 * again); feedback replaces earlier feedback; `raise_anyway` needs the item to be held back now
 * (or already raised) and never overrides a done. Returns null when the row already says so.
 */
export function nextNeedsYouState(
  current: NeedsYouStateRow | null,
  item: Pick<NeedsYouItem, "kind" | "count">,
  action: NeedsYouAction,
  isHeld: boolean,
  now: Date,
): NeedsYouStateChange | null {
  const base: NeedsYouStateChange = {
    state: current?.state ?? null,
    stateAt: current?.stateAt ?? null,
    feedback: current?.feedback ?? null,
    feedbackAt: current?.feedbackAt ?? null,
    itemCount: current?.itemCount ?? item.count,
  };
  switch (action) {
    case "done":
      if (current?.state === "done" && current.itemCount >= item.count) return null;
      return { ...base, state: "done", stateAt: now, itemCount: Math.max(1, item.count) };
    case "useful":
    case "not_useful":
      if (current?.feedback === action) return null;
      return { ...base, feedback: action, feedbackAt: now };
    case "raise_anyway":
      if (current?.state === "raised" || current?.state === "done") return null;
      if (!NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) || !isHeld) throw new NeedsYouNotHeldError();
      return { ...base, state: "raised", stateAt: now };
  }
}

/** Whether an item is held back now, from the rows (the same rule the list applies). */
export function isNeedsYouItemHeld(item: Pick<NeedsYouItem, "kind" | "botId">, rows: readonly NeedsYouStateRow[], now: Date): boolean {
  return NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) && heldNeedsYouGroups(rows, now).has(holdGroup(item.kind, item.botId));
}

/**
 * Rows that can go, decided at the person's next write: any row untouched for 60 days, and a row
 * whose item is no longer in the list, unless its feedback still counts towards a hold (14 days).
 * When the list was cut (`truncated`) an absent item may still exist, so only the age rule applies.
 */
export function staleNeedsYouStateIds(
  rows: readonly NeedsYouStateRow[],
  items: readonly Pick<NeedsYouItem, "key" | "since">[],
  truncated: boolean,
  now: Date,
): string[] {
  const present = new Set(items.map((item) => occurrence(item.key, Date.parse(item.since))));
  const expired = now.getTime() - NEEDS_YOU_STATE_RETENTION_MS;
  const holdSince = now.getTime() - NEEDS_YOU_HOLD_WINDOW_MS;
  return rows.filter((row) => {
    if (row.updatedAt.getTime() < expired) return true;
    if (truncated || present.has(occurrence(row.itemKey, row.itemSince.getTime()))) return false;
    return !row.feedbackAt || row.feedbackAt.getTime() < holdSince;
  }).map((row) => row.id);
}
