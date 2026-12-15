import type { NeedsYouItem, NeedsYouKind, NeedsYouLevel } from "@mycellios/contracts";
import { NEEDS_YOU_DETAIL_MAX, NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX } from "@mycellios/contracts";

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3, first slice). The sources already
 * exist (waiting runs, failed runs, forgotten scratchpad items, raised proactive looks); this file
 * only merges and ranks them, deterministically and without any model call.
 */

/** Operator switch. Off unless set to 1 or true. */
export const CHIEF_OF_STAFF_ENV = "MYCELLIOS_CHIEF_OF_STAFF";

export function chiefOfStaffEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env[CHIEF_OF_STAFF_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

/**
 * Now = a decision or a risk that cannot wait: the Mico is stopped until the person answers an
 * approval or a question or takes over, or work the person asked for stopped with an error.
 * Today = it can wait for the next pass: a failed routine run (the next scheduled run may still
 * succeed), a raised proactive look, and forgotten open items. The level depends only on the kind.
 */
export const NEEDS_YOU_LEVELS: Readonly<Record<NeedsYouKind, NeedsYouLevel>> = {
  approval: "now",
  question: "now",
  takeover: "now",
  failed_work: "now",
  failed_routine: "today",
  raised_look: "today",
  forgotten: "today",
};

/** Order inside a level: decisions first, then the person's own stopped work, then the rest. */
const KIND_RANK: Readonly<Record<NeedsYouKind, number>> = {
  approval: 0,
  question: 1,
  takeover: 2,
  failed_work: 3,
  failed_routine: 4,
  raised_look: 5,
  forgotten: 6,
};

/** What a source hands over; the level is never chosen by the source. */
export type NeedsYouCandidate = Omit<NeedsYouItem, "level" | "since" | "detail"> & {
  since: Date;
  detail?: string | null;
};

/** Plain, single-line, bounded text; anything empty becomes null. */
export function needsYouDetail(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  if (!text) return null;
  return text.length > NEEDS_YOU_DETAIL_MAX ? `${text.slice(0, NEEDS_YOU_DETAIL_MAX - 1)}…` : text;
}

/**
 * Merges the sources into one list: a key seen twice keeps its first, an invalid time is dropped,
 * and the result is ranked Now before Today, then by kind (KIND_RANK), then the longest waiting
 * first, then by key, so the same data always gives the same list.
 */
export function mergeNeedsYou(candidates: readonly NeedsYouCandidate[]): NeedsYouItem[] {
  const seen = new Set<string>();
  const merged: Array<NeedsYouItem & { at: number }> = [];
  for (const candidate of candidates) {
    const at = candidate.since.getTime();
    if (!Number.isFinite(at) || seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    merged.push({
      key: candidate.key,
      kind: candidate.kind,
      level: NEEDS_YOU_LEVELS[candidate.kind],
      botId: candidate.botId,
      botName: candidate.botName.slice(0, 200),
      botColor: candidate.botColor.slice(0, 64),
      detail: needsYouDetail(candidate.detail),
      count: Math.max(1, Math.floor(candidate.count)),
      since: candidate.since.toISOString(),
      threadId: candidate.threadId,
      at,
    });
  }
  merged.sort((a, b) =>
    (a.level === b.level ? 0 : a.level === "now" ? -1 : 1)
    || KIND_RANK[a.kind] - KIND_RANK[b.kind]
    || a.at - b.at
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return merged.map(({ at: _at, ...item }) => item);
}

export type NeedsYouPage = {
  items: NeedsYouItem[];
  counts: { now: number; today: number };
  nextCursor: string | null;
};

/**
 * One bounded page of the ranked list. The cursor is the position of the next item; an invalid
 * or past-the-end cursor gives an empty page rather than an error.
 */
export function pageNeedsYou(items: readonly NeedsYouItem[], input: { limit?: number; cursor?: string } = {}): NeedsYouPage {
  const limit = Math.min(Math.max(1, Math.floor(input.limit ?? NEEDS_YOU_PAGE_DEFAULT)), NEEDS_YOU_PAGE_MAX);
  const start = input.cursor === undefined ? 0 : /^\d{1,6}$/.test(input.cursor) ? Number(input.cursor) : items.length;
  const page = items.slice(start, start + limit);
  const end = start + page.length;
  const now = items.filter((item) => item.level === "now").length;
  return {
    items: page,
    counts: { now, today: items.length - now },
    nextCursor: end < items.length ? String(end) : null,
  };
}
