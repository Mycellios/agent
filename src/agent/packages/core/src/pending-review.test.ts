import { describe, expect, it } from "vitest";
import {
  forgottenScratchpadItems,
  PENDING_REVIEW_MAX_ITEMS,
  PENDING_REVIEW_STALE_MS,
  pendingReviewDetail,
  pendingReviewEnabled,
} from "./pending-review.js";

const NOW = new Date("2026-12-15T09:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("pendingReviewEnabled", () => {
  it("is off unless the operator opts in", () => {
    expect(pendingReviewEnabled({})).toBe(false);
    expect(pendingReviewEnabled({ MYCELLIOS_PENDING_REVIEW: "0" })).toBe(false);
    expect(pendingReviewEnabled({ MYCELLIOS_PENDING_REVIEW: "1" })).toBe(true);
    expect(pendingReviewEnabled({ MYCELLIOS_PENDING_REVIEW: " TRUE " })).toBe(true);
  });
});

describe("forgottenScratchpadItems", () => {
  it("keeps only items untouched for a day, oldest first", () => {
    const items = [
      { id: "b", title: "fresh", updatedAt: ago(PENDING_REVIEW_STALE_MS - 1) },
      { id: "c", title: "old", updatedAt: ago(PENDING_REVIEW_STALE_MS * 3) },
      { id: "a", title: "edge", updatedAt: ago(PENDING_REVIEW_STALE_MS) },
    ];
    expect(forgottenScratchpadItems(items, NOW).map((item) => item.id)).toEqual(["c", "a"]);
  });

  it("is empty when nothing is forgotten", () => {
    expect(forgottenScratchpadItems([], NOW)).toEqual([]);
  });
});

describe("pendingReviewDetail", () => {
  it("lists items as plain data with their age", () => {
    const text = pendingReviewDetail([{ id: "x1", title: "Send  the\nreport", updatedAt: ago(2.5 * PENDING_REVIEW_STALE_MS) }], NOW);
    expect(text).toBe("- Send the report (id x1, untouched 2 days)");
  });

  it("counts the items it does not name", () => {
    const items = Array.from({ length: PENDING_REVIEW_MAX_ITEMS + 3 }, (_, index) => ({
      id: `i${index}`,
      title: `t${index}`,
      updatedAt: ago(PENDING_REVIEW_STALE_MS),
    }));
    const lines = pendingReviewDetail(items, NOW).split("\n");
    expect(lines).toHaveLength(PENDING_REVIEW_MAX_ITEMS + 1);
    expect(lines.at(-1)).toBe("- …and 3 more");
  });
});
