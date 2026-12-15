/**
 * The daily review of a Mico's open work (specs/proactive-micos, phase 1). The scratchpad holds
 * what a Mico promised or parked, but nothing woke it, so those items sat there unseen. A
 * managed routine now watches for items nobody touched for a day and starts one short turn
 * that reads them back to the person.
 */

/** Operator switch. Off unless set to 1 or true. */
export const PENDING_REVIEW_ENV = "MYCELLIOS_PENDING_REVIEW";

/** An open item counts as forgotten once it has sat untouched this long. */
export const PENDING_REVIEW_STALE_MS = 24 * 60 * 60 * 1000;

/** The check runs once a day. */
export const PENDING_REVIEW_EVERY_MINUTES = 24 * 60;

/** At most this many items are named in one review; the rest are counted. */
export const PENDING_REVIEW_MAX_ITEMS = 8;

/** Name of the managed routine. Its owner can pause or delete it like any other routine. */
export const PENDING_REVIEW_ROUTINE_NAME = "Pending review";

/**
 * What the review turn is told. The Mico answers in the person's language; the watch note that
 * follows lists the forgotten items as data.
 */
export const PENDING_REVIEW_PROMPT = [
  "Daily review of your open work. The note below lists scratchpad items that nobody has touched for a day.",
  "For each one decide: finish it now if it is safe and already within what the person asked; mark it done if it is already finished; remove it if it no longer matters; otherwise keep it.",
  "Then write one short message to the person (at most six lines, in their language): what is still waiting, why, and the single thing you need from them for each, if anything.",
  "Never start anything new, send or change anything outside your own work, or ask for new permissions because of this review. If every item turned out to be done or obsolete, say so in one line.",
].join(" ");

export function pendingReviewEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = env[PENDING_REVIEW_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

export type PendingReviewItem = { id: string; title: string; updatedAt: Date };

/** Open items untouched for a day, oldest first. */
export function forgottenScratchpadItems<T extends PendingReviewItem>(items: readonly T[], now: Date): T[] {
  const cutoff = now.getTime() - PENDING_REVIEW_STALE_MS;
  return items
    .filter((item) => item.updatedAt.getTime() <= cutoff)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id));
}

/** The list the review turn reads, as plain data. */
export function pendingReviewDetail(items: readonly PendingReviewItem[], now: Date): string {
  const shown = items.slice(0, PENDING_REVIEW_MAX_ITEMS).map((item) => {
    const days = Math.max(1, Math.floor((now.getTime() - item.updatedAt.getTime()) / PENDING_REVIEW_STALE_MS));
    return `- ${item.title.replace(/\s+/g, " ").trim().slice(0, 200)} (id ${item.id}, untouched ${days} day${days === 1 ? "" : "s"})`;
  });
  const more = items.length - shown.length;
  return more > 0 ? `${shown.join("\n")}\n- …and ${more} more` : shown.join("\n");
}
