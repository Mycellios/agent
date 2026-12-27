import type { NeedsYouItem, NeedsYouKind, NeedsYouLevel } from "@mycellios/contracts";
import { NEEDS_YOU_DETAIL_MAX, NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX } from "@mycellios/contracts";
import { killSwitchOn } from "./operator-switch.js";

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3, first slice). The sources already
 * exist (waiting runs, failed runs, forgotten scratchpad items, raised proactive looks); this file
 * only merges and ranks them, deterministically and without any model call.
 */

/** Operator kill switch. On unless set to 0, false or off. */
export const CHIEF_OF_STAFF_ENV = "MYCELLIOS_CHIEF_OF_STAFF";

export function chiefOfStaffEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return killSwitchOn(env[CHIEF_OF_STAFF_ENV]);
}

/**
 * Now = a decision or a risk that cannot wait: the Mico is stopped until the person answers an
 * approval or a question or takes over, or work the person asked for stopped with an error.
 * Today = it can wait for the next pass: a failed routine run (the next scheduled run may still
 * succeed), a raised proactive look, and forgotten open items. A proactive look can be promoted by its validated notice.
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
  urgentLook?: boolean;
  since: Date;
  detail?: string | null;
};

/** Plain, single-line, bounded text; anything empty becomes null. */
export function needsYouDetail(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  if (!text) return null;
  return text.length > NEEDS_YOU_DETAIL_MAX ? `${text.slice(0, NEEDS_YOU_DETAIL_MAX - 1)}…` : text;
}

/** Where an item sits in the ranked order; a cursor carries the same position. */
type NeedsYouPosition = { level: NeedsYouLevel; kind: NeedsYouKind; at: number; key: string };

const LEVEL_RANK: Readonly<Record<NeedsYouLevel, number>> = { now: 0, today: 1 };

/** Now before Today, then by kind (KIND_RANK), then the longest waiting first, then by key. */
function comparePositions(a: NeedsYouPosition, b: NeedsYouPosition): number {
  return LEVEL_RANK[a.level] - LEVEL_RANK[b.level]
    || KIND_RANK[a.kind] - KIND_RANK[b.kind]
    || a.at - b.at
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

const positionOf = (item: Pick<NeedsYouItem, "level" | "kind" | "since" | "key">): NeedsYouPosition =>
  ({ level: item.level, kind: item.kind, at: Date.parse(item.since), key: item.key });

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
      level: candidate.kind === "raised_look" && candidate.urgentLook ? "now" : NEEDS_YOU_LEVELS[candidate.kind],
      ...(candidate.kind === "raised_look" && candidate.source ? { source: candidate.source } : {}),
      botId: candidate.botId,
      botName: candidate.botName.slice(0, 200),
      botColor: candidate.botColor.slice(0, 64),
      detail: needsYouDetail(candidate.detail),
      ...(candidate.cause ? { cause: candidate.cause } : {}),
      count: Math.max(1, Math.floor(candidate.count)),
      since: candidate.since.toISOString(),
      threadId: candidate.threadId,
      at,
    });
  }
  merged.sort(comparePositions);
  return merged.map(({ at: _at, ...item }) => item);
}

export type NeedsYouPage = {
  items: NeedsYouItem[];
  counts: { now: number; today: number };
  nextCursor: string | null;
};

const CURSOR_PATTERN = /^([a-z_]{1,20})\|(\d{1,15})\|(.{1,200})$/s;

/** The cursor after an item: its sort position (kind, time, key), not an index. */
export function needsYouCursor(item: Pick<NeedsYouItem, "level" | "kind" | "since" | "key">): string {
  const { kind, at, key } = positionOf(item);
  const rank = kind === "raised_look" && item.level === "now" ? "urgent_look" : kind;
  return `${rank}|${at}|${key}`;
}

function parseCursor(cursor: string): NeedsYouPosition | null {
  const match = CURSOR_PATTERN.exec(cursor);
  if (!match) return null;
  const urgent = match[1] === "urgent_look";
  const kind = urgent ? "raised_look" : match[1] as NeedsYouKind;
  if (!Object.hasOwn(NEEDS_YOU_LEVELS, kind)) return null;
  const at = Number(match[2]);
  return Number.isSafeInteger(at) ? { level: urgent ? "now" : NEEDS_YOU_LEVELS[kind], kind, at, key: match[3]! } : null;
}

/**
 * One bounded page of the ranked list. The cursor is the sort position of the last item shown, so
 * the next page starts strictly after it even when the list was read again in between: items that
 * came or went before it never shift the next page. An item whose kind changes between two pages
 * moves: one that moves ahead of the cursor is not on the next page, one that moves behind it can
 * come again. The web therefore never shows a key twice and rebuilds its whole visible extent from
 * the first page on every refresh and every "Show more", so a moved item is back in its place at
 * the next read. An invalid cursor gives an empty page rather than an error.
 */
export function pageNeedsYou(items: readonly NeedsYouItem[], input: { limit?: number; cursor?: string } = {}): NeedsYouPage {
  const limit = Math.min(Math.max(1, Math.floor(input.limit ?? NEEDS_YOU_PAGE_DEFAULT)), NEEDS_YOU_PAGE_MAX);
  const after = input.cursor === undefined ? null : parseCursor(input.cursor);
  const start = input.cursor === undefined
    ? 0
    : after === null
      ? items.length
      : (() => {
          const index = items.findIndex((item) => comparePositions(positionOf(item), after) > 0);
          return index === -1 ? items.length : index;
        })();
  const page = items.slice(start, start + limit);
  const end = start + page.length;
  const now = items.filter((item) => item.level === "now").length;
  const last = page.at(-1);
  return {
    items: page,
    counts: { now, today: items.length - now },
    nextCursor: end < items.length && last ? needsYouCursor(last) : null,
  };
}
