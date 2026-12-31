import { z } from "zod";
import { LookEventSource } from "./mico-settings.js";
import { Id } from "./ids.js";

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3, first slice): one read-only list of
 * what needs the person across their own Micos, without opening each chat. Merging and ranking are
 * deterministic; no model writes any of it.
 */

/** What an item is about. */
export const NeedsYouKind = z.enum([
  /** An approval card (or a plan to approve) waits for the person's decision. */
  "approval",
  /** The Mico asked the person something and waits for the answer. */
  "question",
  /** The Mico waits for the person to take over its screen. */
  "takeover",
  /** A turn stopped with an error and nothing replaced it. */
  "failed_work",
  /** A routine's latest run failed and nothing replaced it. */
  "failed_routine",
  /** A proactive look (phase 2) raised something and the person has not answered yet. */
  "raised_look",
  /** Open scratchpad items nobody touched for a day (phase 1). */
  "forgotten",
]);
export type NeedsYouKind = z.infer<typeof NeedsYouKind>;

/** Now: a decision or a risk that cannot wait. Today: it can wait for the next pass over the list. */
export const NeedsYouLevel = z.enum(["now", "today"]);
export type NeedsYouLevel = z.infer<typeof NeedsYouLevel>;

/** At most this many items in one page. */
export const NEEDS_YOU_PAGE_MAX = 100;
export const NEEDS_YOU_PAGE_DEFAULT = 50;
/** The longest cursor: a kind, a time and an item key. */
export const NEEDS_YOU_CURSOR_MAX = 256;
/** The longest `detail` an item carries. */
export const NEEDS_YOU_DETAIL_MAX = 240;
/** The longest item key. */
export const NEEDS_YOU_KEY_MAX = 200;
/** At most this many held-back items in one answer. */
export const NEEDS_YOU_HELD_MAX = 50;

/** What the person said about an item: Useful / Not useful. It never hides the item by itself. */
export const NeedsYouFeedback = z.enum(["useful", "not_useful"]);
export type NeedsYouFeedback = z.infer<typeof NeedsYouFeedback>;

export const NeedsYouItem = z.object({
  /**
   * Stable while the item stands for the same thing. A forgotten item's key ends in a fingerprint of
   * its exact set of items (a hash of their ids, no content), so a changed set is another item.
   */
  key: z.string().min(1).max(200),
  kind: NeedsYouKind,
  level: NeedsYouLevel,
  /** Apps read during a look. No sender, subject, account or provider data. */
  source: LookEventSource.or(z.literal("multiple")).optional(),
  /** The Mico that raised it. */
  botId: Id,
  botName: z.string().max(200),
  botColor: z.string().max(64),
  /**
   * Plain text the person already sees elsewhere, never model output or tool results: the
   * ordinary question asked, a routine's name, or the oldest forgotten item's title. Null for
   * approvals, takeovers, failures and raised looks, whose content stays in the chat.
   */
  detail: z.string().max(NEEDS_YOU_DETAIL_MAX).nullable(),
  /** Why a failed item stopped, when the person can act on it: a usage limit or a lost sign-in. */
  cause: z.enum(["usage_limit", "sign_in"]).optional(),
  /** How many things the item stands for (forgotten items or failed incoming tasks of one Mico); 1 otherwise. */
  count: z.number().int().positive(),
  /** Since when it waits (ISO time). */
  since: z.string(),
  /** The conversation to open; null for the Mico's main chat. */
  threadId: Id.nullable(),
  /** The person's own Useful / Not useful on this item; absent from servers without feedback. */
  feedback: NeedsYouFeedback.nullable().optional(),
});
export type NeedsYouItem = z.infer<typeof NeedsYouItem>;

export const NeedsYouListInput = z.object({
  limit: z.number().int().min(1).max(NEEDS_YOU_PAGE_MAX).optional(),
  /**
   * Opaque: the `nextCursor` of the previous page. It names the sort position of the last item
   * shown (not an index), so a list read again in between neither repeats nor skips items.
   */
  cursor: z.string().max(NEEDS_YOU_CURSOR_MAX).optional(),
});
export type NeedsYouListInput = z.infer<typeof NeedsYouListInput>;

export const NeedsYouList = z.object({
  /** False while the operator switch is off: the list is not offered and nothing was read. */
  available: z.boolean(),
  items: z.array(NeedsYouItem).max(NEEDS_YOU_PAGE_MAX),
  /** Items in each level across all pages. */
  counts: z.object({ now: z.number().int().nonnegative(), today: z.number().int().nonnegative() }),
  nextCursor: z.string().nullable(),
  /**
   * True when a source had more than its bound, so some items are not in the list (the most
   * recent of each source are cut first). The screen says so instead of looking complete.
   */
  truncated: z.boolean(),
  /**
   * True when the server takes `needsYou.update` (done, feedback, raise anyway). Absent from older
   * servers, whose list is read-only.
   */
  actions: z.boolean().optional(),
  /**
   * Held back: items of a kind the person said twice were not useful from that Mico (only raised
   * looks and forgotten items; approvals, questions, takeovers and failures are never held). Not
   * counted or paged with the list; the same on every page. "Raise anyway" moves one back.
   */
  held: z.array(NeedsYouItem).max(NEEDS_YOU_HELD_MAX).optional(),
});
export type NeedsYouList = z.infer<typeof NeedsYouList>;

/**
 * What the person does with one item. `done` hides it while it stands for the same thing; `useful`
 * and `not_useful` only record (they never hide it, and repeated Not useful holds back only raised
 * looks and forgotten items); `raise_anyway` brings a held-back item back into the list.
 */
export const NeedsYouAction = z.enum(["done", "useful", "not_useful", "raise_anyway"]);
export type NeedsYouAction = z.infer<typeof NeedsYouAction>;

export const NeedsYouUpdateInput = z.object({
  /**
   * The item's key, exactly as the list gave it. A forgotten key from an older screen (no
   * fingerprint, or another one) is refused as changed, so the screen reads the list again.
   */
  key: z.string().min(1).max(NEEDS_YOU_KEY_MAX).regex(/^(?:(?:run|failed|look):[A-Za-z0-9_-]{1,190}|forgotten:[A-Za-z0-9_-]{1,170}(?:\.[0-9a-f]{16})?)$/),
  /** The item's `since`, exactly as the list gave it: the change applies to that occurrence only. */
  since: z.string().datetime({ offset: false }).max(40),
  action: NeedsYouAction,
  /**
   * The item's kind and count as the list showed them. The action applies only while the item is
   * still that: another kind or more things since then is refused as changed, so a click never
   * dismisses what arrived after the person looked.
   */
  kind: NeedsYouKind,
  count: z.number().int().positive().max(2_147_483_647),
});
export type NeedsYouUpdateInput = z.infer<typeof NeedsYouUpdateInput>;

export const NeedsYouUpdateResult = z.object({
  /** False while the operator switch is off: nothing was read or written. */
  available: z.boolean(),
  /** False when the item already had this state (the call is idempotent). */
  changed: z.boolean(),
});
export type NeedsYouUpdateResult = z.infer<typeof NeedsYouUpdateResult>;
