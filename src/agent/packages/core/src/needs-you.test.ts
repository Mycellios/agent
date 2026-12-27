import type { NeedsYouKind } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import {
  chiefOfStaffEnabled,
  mergeNeedsYou,
  NEEDS_YOU_LEVELS,
  needsYouDetail,
  needsYouCursor,
  pageNeedsYou,
  type NeedsYouCandidate,
} from "./needs-you.js";

const at = (iso: string) => new Date(iso);
const candidate = (kind: NeedsYouKind, key: string, since: string, patch: Partial<NeedsYouCandidate> = {}): NeedsYouCandidate => ({
  key, kind, botId: "bot1", botName: "Mico", botColor: "green", count: 1, threadId: null, since: at(since), ...patch,
});

describe("operator switch", () => {
  it("is on unless set to 0, false or off", () => {
    expect(chiefOfStaffEnabled({})).toBe(true);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: "0" })).toBe(false);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: "false" })).toBe(false);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: " Off " })).toBe(false);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: "yes" })).toBe(true);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: "1" })).toBe(true);
    expect(chiefOfStaffEnabled({ MYCELLIOS_CHIEF_OF_STAFF: " TRUE " })).toBe(true);
  });
});

describe("levels", () => {
  it("puts decisions and the person's own stopped work in Now, and what can wait in Today", () => {
    expect(NEEDS_YOU_LEVELS).toEqual({
      approval: "now",
      question: "now",
      takeover: "now",
      failed_work: "now",
      failed_routine: "today",
      raised_look: "today",
      forgotten: "today",
    });
  });

  it("never lets a source choose the level", () => {
    const [item] = mergeNeedsYou([{ ...candidate("forgotten", "f", "2026-12-14T00:00:00.000Z"), level: "now" } as NeedsYouCandidate]);
    expect(item?.level).toBe("today");
  });
});

describe("merge and order", () => {
  it("ranks Now before Today, then by kind, then the longest waiting first, then by key", () => {
    const items = mergeNeedsYou([
      candidate("forgotten", "forgotten:a", "2026-12-01T00:00:00.000Z"),
      candidate("raised_look", "look:a", "2026-12-14T10:00:00.000Z"),
      candidate("question", "run:new", "2026-12-15T08:00:00.000Z"),
      candidate("failed_routine", "failed:r", "2026-12-15T07:00:00.000Z"),
      candidate("question", "run:old", "2026-12-15T06:00:00.000Z"),
      candidate("approval", "run:approval", "2026-12-15T09:00:00.000Z"),
      candidate("failed_work", "failed:w", "2026-12-15T05:00:00.000Z"),
      candidate("takeover", "run:take-b", "2026-12-15T04:00:00.000Z"),
      candidate("takeover", "run:take-a", "2026-12-15T04:00:00.000Z"),
    ]);
    expect(items.map((item) => [item.level, item.key])).toEqual([
      ["now", "run:approval"],
      ["now", "run:old"],
      ["now", "run:new"],
      ["now", "run:take-a"],
      ["now", "run:take-b"],
      ["now", "failed:w"],
      ["today", "failed:r"],
      ["today", "look:a"],
      ["today", "forgotten:a"],
    ]);
  });

  it("gives the same list whatever order the sources arrive in", () => {
    const sources = [
      candidate("forgotten", "f1", "2026-12-10T00:00:00.000Z"),
      candidate("question", "q1", "2026-12-15T00:00:00.000Z"),
      candidate("approval", "a1", "2026-12-15T01:00:00.000Z"),
      candidate("failed_routine", "r1", "2026-12-15T02:00:00.000Z"),
    ];
    expect(mergeNeedsYou([...sources].reverse())).toEqual(mergeNeedsYou(sources));
  });

  it("keeps the first of a duplicated key and drops an invalid time", () => {
    const items = mergeNeedsYou([
      candidate("question", "run:1", "2026-12-15T00:00:00.000Z", { detail: "first" }),
      candidate("approval", "run:1", "2026-12-15T00:00:00.000Z", { detail: "second" }),
      candidate("forgotten", "bad", "not a date"),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: "run:1", kind: "question", detail: "first", since: "2026-12-15T00:00:00.000Z" });
  });

  it("bounds the detail to one plain line and turns blank text into null", () => {
    expect(needsYouDetail("  Send\n the   invoice ")).toBe("Send the invoice");
    expect(needsYouDetail("   ")).toBeNull();
    expect(needsYouDetail(undefined)).toBeNull();
    const long = needsYouDetail("x".repeat(500));
    expect(long).toHaveLength(240);
    expect(long?.endsWith("…")).toBe(true);
  });
});

describe("pages", () => {
  const items = mergeNeedsYou(Array.from({ length: 7 }, (_, index) =>
    candidate(index < 3 ? "question" : "forgotten", `k${index}`, `2026-12-15T0${index}:00:00.000Z`)));

  it("walks the list in bounded pages with the level counts of the whole list", () => {
    const first = pageNeedsYou(items, { limit: 3 });
    expect(first.items.map((item) => item.key)).toEqual(["k0", "k1", "k2"]);
    expect(first.counts).toEqual({ now: 3, today: 4 });
    expect(first.nextCursor).toBe(needsYouCursor(first.items[2]!));
    const second = pageNeedsYou(items, { limit: 3, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.key)).toEqual(["k3", "k4", "k5"]);
    const last = pageNeedsYou(items, { limit: 3, cursor: second.nextCursor! });
    expect(last.items.map((item) => item.key)).toEqual(["k6"]);
    expect(last.nextCursor).toBeNull();
  });

  it("continues after the last item shown even when the list changed before it", () => {
    const first = pageNeedsYou(items, { limit: 3 });
    // k0 was answered and a new question arrived ahead of the cursor: an index would skip k3 and repeat k2.
    const changed = mergeNeedsYou([
      candidate("question", "new", "2026-12-15T00:30:00.000Z"),
      ...Array.from({ length: 6 }, (_, index) =>
        candidate(index + 1 < 3 ? "question" : "forgotten", `k${index + 1}`, `2026-12-15T0${index + 1}:00:00.000Z`)),
    ]);
    const second = pageNeedsYou(changed, { limit: 3, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.key)).toEqual(["k3", "k4", "k5"]);
    // The item the cursor names is gone: the page still starts at the next position.
    const gone = mergeNeedsYou(changed.filter((item) => item.key !== "k2").map((item) => ({ ...item, since: new Date(item.since) })));
    expect(pageNeedsYou(gone, { limit: 3, cursor: first.nextCursor! }).items.map((item) => item.key)).toEqual(["k3", "k4", "k5"]);
  });

  it("caps the page size and answers an invalid cursor with an empty page", () => {
    expect(pageNeedsYou(items, { limit: 10_000 }).items).toHaveLength(7);
    expect(pageNeedsYou(items, { cursor: "-1" }).items).toEqual([]);
    expect(pageNeedsYou(items, { cursor: "abc" })).toMatchObject({ items: [], nextCursor: null });
    expect(pageNeedsYou(items, { cursor: "3" }).items).toEqual([]);
    expect(pageNeedsYou(items, { cursor: "unknown|1|k0" }).items).toEqual([]);
    expect(pageNeedsYou(items, { cursor: "forgotten|9999999999999|zz" }).items).toEqual([]);
  });
});

it("keeps a promoted look ahead of Today across a cursor boundary", () => {
  const since = "2026-12-27T09:00:00Z";
  const items = mergeNeedsYou([
    candidate("raised_look", "look:later", since),
    candidate("failed_routine", "routine", since, { urgentLook: true }),
    candidate("raised_look", "look:now", since, { urgentLook: true, source: "gmail" }),
  ]);
  const first = pageNeedsYou(items, { limit: 1 });
  expect(first.items[0]).toMatchObject({ key: "look:now", source: "gmail", level: "now" });
  expect(first.counts).toEqual({ now: 1, today: 2 });
  expect(pageNeedsYou(items, { cursor: first.nextCursor! }).items.map(row => row.key))
    .toEqual(["routine", "look:later"]);
});
