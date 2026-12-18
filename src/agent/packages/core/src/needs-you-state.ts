import type { NeedsYouAction, NeedsYouFeedback, NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_HELD_MAX } from "@mycellios/contracts";

/**
 * What the person told the merged "Needs you" list (specs/proactive-micos, phase 3): done, raise
 * anyway, Useful / Not useful. Pure and deterministic; the adapter reads and writes the rows. Only
 * the person writes them (`needsYou.update`, owner role): no Mico, routine or model tool can.
 *
 * A row stands for one occurrence of an item: its stable key, the `since` the list gave it and its
 * kind. An item that comes back later (a run that asks again, a new oldest forgotten item) has a new
 * `since`, so it is new and shows again; an item whose kind changed (an approval that could not be
 * opened for a while lists as a question) is another item too, so a choice made on one never hides
 * or rates the other. A forgotten item's key carries a fingerprint of its exact set of items, so a
 * set that changes (one gone, another arrived, even at the same count) is a new item that shows
 * again. A "done" holds only while the item stands for no more things than when marked.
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

/**
 * An item's key without its set fingerprint: a forgotten item's key names the exact set of items it
 * stands for (`forgotten:<Mico>.<fingerprint>`), so any change to that set makes it another item; the
 * family is what stays the same, and a click on an older version of it is refused as changed.
 */
export function needsYouItemFamily(key: string): string {
  return key.replace(/\.[0-9a-f]{16}$/, "");
}

/** Where the row of an item is stored (one row per key and `since`, whatever its kind). */
const slot = (key: string, since: number) => `${since}|${key}`;
const occurrence = (key: string, since: number, kind: string) => `${kind}|${since}|${key}`;
const holdGroup = (kind: string, botId: string) => `${kind}|${botId}`;

/** The row of an item's current occurrence, if any. */
function rowsByOccurrence(rows: readonly NeedsYouStateRow[]): Map<string, NeedsYouStateRow> {
  const map = new Map<string, NeedsYouStateRow>();
  for (const row of rows) map.set(occurrence(row.itemKey, row.itemSince.getTime(), row.kind), row);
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

/** The row of this very item (same key, `since` and kind), or null. */
export function needsYouRowOf(item: Pick<NeedsYouItem, "key" | "since" | "kind">, rows: readonly NeedsYouStateRow[]): NeedsYouStateRow | null {
  const since = Date.parse(item.since);
  return rows.find((row) => row.itemKey === item.key && row.itemSince.getTime() === since && row.kind === item.kind) ?? null;
}

/**
 * The state that holds now: a "done" only while the item stands for no more things than when it
 * was marked (more things make it show again, and it can be raised anyway again); "raised" as stored.
 */
export function effectiveNeedsYouState(item: Pick<NeedsYouItem, "count">, row: NeedsYouStateRow | null | undefined): NeedsYouStateValue | null {
  if (row?.state === "done") return item.count <= row.itemCount ? "done" : null;
  return row?.state ?? null;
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
    const row = byOccurrence.get(occurrence(item.key, Date.parse(item.since), item.kind));
    const state = effectiveNeedsYouState(item, row);
    if (state === "done") continue;
    const withFeedback = { ...item, feedback: row?.feedback ?? null };
    if (NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) && heldGroups.has(holdGroup(item.kind, item.botId)) && state !== "raised") {
      held.push(withFeedback);
    } else {
      visible.push(withFeedback);
    }
  }
  return { items: visible, held: held.slice(0, NEEDS_YOU_HELD_MAX), heldTruncated: held.length > NEEDS_YOU_HELD_MAX };
}

/** The whole row a write stores for one occurrence; null when nothing changes (the call is idempotent). */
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

/** The item is no longer what the person saw: another kind, more things, or already done. */
export class NeedsYouItemChangedError extends Error {
  constructor() {
    super("This item changed since you saw it; the list is shown again.");
    this.name = "NeedsYouItemChangedError";
  }
}

/** What the person acted on: the action, plus the kind and count the list showed them. */
export type NeedsYouRequest = { action: NeedsYouAction; kind: NeedsYouKind; count: number };

/**
 * The row after an action, checked against what the person sees now. The action applies only to
 * the item as they saw it: the same kind and no more things than the count they were shown, and
 * not hidden by a "done" (a hidden item takes no new choice). Repeating exactly what the row
 * already says changes nothing and is not an error. `done` stores the item's exact count now (a
 * growing count shows it again); feedback replaces earlier feedback; `raise_anyway` needs the item
 * to be held back now (or already raised). `current` must be this very item's row (same kind).
 */
export function nextNeedsYouState(
  current: NeedsYouStateRow | null,
  item: Pick<NeedsYouItem, "kind" | "count">,
  request: NeedsYouRequest,
  isHeld: boolean,
  now: Date,
): NeedsYouStateChange | null {
  if (request.kind !== item.kind || item.count > request.count) throw new NeedsYouItemChangedError();
  if (current && current.kind !== item.kind) current = null;
  const state = effectiveNeedsYouState(item, current);
  const base: NeedsYouStateChange = {
    state: current?.state ?? null,
    stateAt: current?.stateAt ?? null,
    feedback: current?.feedback ?? null,
    feedbackAt: current?.feedbackAt ?? null,
    itemCount: current?.itemCount ?? item.count,
  };
  const { action } = request;
  if (state === "done") {
    // Hidden: only a repeat of what the row already says is accepted, and it changes nothing.
    if (action === "done" || action === current?.feedback) return null;
    throw new NeedsYouItemChangedError();
  }
  switch (action) {
    case "done":
      return { ...base, state: "done", stateAt: now, itemCount: item.count };
    case "useful":
    case "not_useful":
      if (current?.feedback === action) return null;
      return { ...base, feedback: action, feedbackAt: now };
    case "raise_anyway":
      if (state === "raised") return null;
      if (!NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) || !isHeld) throw new NeedsYouNotHeldError();
      return { ...base, state: "raised", stateAt: now, itemCount: item.count };
  }
}

/** Whether an item is held back now, from the rows (the same rule the list applies). */
export function isNeedsYouItemHeld(item: Pick<NeedsYouItem, "kind" | "botId">, rows: readonly NeedsYouStateRow[], now: Date): boolean {
  return NEEDS_YOU_HOLDABLE_KINDS.has(item.kind) && heldNeedsYouGroups(rows, now).has(holdGroup(item.kind, item.botId));
}

/**
 * The rows a write may judge as gone: only those it read, unchanged, before it read the list. A row
 * written or changed since then (by another write that saw an item this one's list may lack) is
 * newer than that list, so it is kept.
 */
export function needsYouRowsUnchangedSince(rows: readonly NeedsYouStateRow[], before: readonly NeedsYouStateRow[]): NeedsYouStateRow[] {
  const earlier = new Map(before.map((row) => [row.id, row]));
  return rows.filter((row) => {
    const seen = earlier.get(row.id);
    return !!seen && seen.updatedAt.getTime() === row.updatedAt.getTime() && seen.itemKey === row.itemKey
      && seen.itemSince.getTime() === row.itemSince.getTime() && seen.kind === row.kind && seen.itemCount === row.itemCount
      && seen.state === row.state && seen.stateAt?.getTime() === row.stateAt?.getTime()
      && seen.feedback === row.feedback && seen.feedbackAt?.getTime() === row.feedbackAt?.getTime();
  });
}

/**
 * Rows that can go, decided at the person's next write: any row untouched for 60 days, and a row
 * whose item is no longer in the list, unless its feedback still counts towards a hold (14 days).
 * When the list was cut (`truncated`) an absent item may still exist, so only the age rule applies.
 * `now` is the instant the list was read at: a row updated after it (by a write whose list, read a
 * moment later, already had an item this one cannot have yet) is newer than the list and is kept.
 */
export function staleNeedsYouStateIds(
  rows: readonly NeedsYouStateRow[],
  items: readonly Pick<NeedsYouItem, "key" | "since">[],
  truncated: boolean,
  now: Date,
): string[] {
  const present = new Set(items.map((item) => slot(item.key, Date.parse(item.since))));
  const expired = now.getTime() - NEEDS_YOU_STATE_RETENTION_MS;
  const holdSince = now.getTime() - NEEDS_YOU_HOLD_WINDOW_MS;
  return rows.filter((row) => {
    if (row.updatedAt.getTime() > now.getTime()) return false;
    if (row.updatedAt.getTime() < expired) return true;
    if (truncated || present.has(slot(row.itemKey, row.itemSince.getTime()))) return false;
    return !row.feedbackAt || row.feedbackAt.getTime() < holdSince;
  }).map((row) => row.id);
}
