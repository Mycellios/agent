import type { NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_HELD_MAX } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { NEEDS_YOU_LEVELS } from "./needs-you.js";
import {
  applyNeedsYouStates,
  heldNeedsYouGroups,
  isNeedsYouItemHeld,
  NEEDS_YOU_HOLD_WINDOW_MS,
  NEEDS_YOU_STATE_RETENTION_MS,
  NeedsYouNotHeldError,
  nextNeedsYouState,
  staleNeedsYouStateIds,
  type NeedsYouStateRow,
} from "./needs-you-state.js";

const now = new Date("2026-12-15T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(now.getTime() - ms);

const item = (key: string, kind: NeedsYouKind, botId = "bot1", since = "2026-12-15T08:00:00.000Z", count = 1): NeedsYouItem => ({
  key, kind, level: NEEDS_YOU_LEVELS[kind], botId, botName: "Ana", botColor: "green", detail: null, count, since, threadId: null,
});

let ids = 0;
const row = (over: Partial<NeedsYouStateRow> & { itemKey: string }): NeedsYouStateRow => ({
  id: `row${ids++}`, itemSince: new Date("2026-12-15T08:00:00.000Z"), itemCount: 1, kind: "raised_look", botId: "bot1",
  state: null, stateAt: null, feedback: null, feedbackAt: null, updatedAt: ago(DAY), ...over,
});
const notUseful = (itemKey: string, kind: NeedsYouKind, at: Date, botId = "bot1") =>
  row({ itemKey, kind, botId, itemSince: new Date("2026-12-01T00:00:00.000Z"), feedback: "not_useful", feedbackAt: at });

describe("applyNeedsYouStates", () => {
  it("leaves out an item the person marked done, only for that occurrence and count", () => {
    const items = [item("run:a", "question"), item("forgotten:bot1", "forgotten", "bot1", "2026-12-14T00:00:00.000Z", 3), item("look:b", "raised_look")];
    const rows = [
      row({ itemKey: "run:a", kind: "question", state: "done", stateAt: ago(DAY) }),
      row({ itemKey: "forgotten:bot1", kind: "forgotten", itemSince: new Date("2026-12-14T00:00:00.000Z"), itemCount: 2, state: "done", stateAt: ago(DAY) }),
      // Done for an older occurrence of the look: the item came back and shows again.
      row({ itemKey: "look:b", itemSince: new Date("2026-12-10T00:00:00.000Z"), state: "done", stateAt: ago(DAY) }),
    ];
    const view = applyNeedsYouStates(items, rows, now);
    // The forgotten item grew from 2 to 3 since it was marked done: it shows again.
    expect(view.items.map((entry) => entry.key)).toEqual(["forgotten:bot1", "look:b"]);
  });

  it("records feedback without hiding anything, approvals and questions included", () => {
    const items = [item("run:a", "approval"), item("run:b", "question"), item("failed:c", "failed_work"), item("look:d", "raised_look")];
    const rows = [
      row({ itemKey: "run:a", kind: "approval", feedback: "not_useful", feedbackAt: ago(1000) }),
      row({ itemKey: "run:b", kind: "question", feedback: "not_useful", feedbackAt: ago(1000) }),
      row({ itemKey: "failed:c", kind: "failed_work", feedback: "useful", feedbackAt: ago(1000) }),
      row({ itemKey: "look:d", feedback: "not_useful", feedbackAt: ago(1000) }),
    ];
    const view = applyNeedsYouStates(items, rows, now);
    expect(view.items.map((entry) => [entry.key, entry.feedback])).toEqual([
      ["run:a", "not_useful"], ["run:b", "not_useful"], ["failed:c", "useful"], ["look:d", "not_useful"],
    ]);
    expect(view.held).toEqual([]);
  });

  it("never holds back approvals, questions, takeovers or failures, however often they were not useful", () => {
    const kinds: NeedsYouKind[] = ["approval", "question", "takeover", "failed_work", "failed_routine"];
    const rows = kinds.flatMap((kind) => [notUseful(`run:${kind}1`, kind, ago(DAY)), notUseful(`run:${kind}2`, kind, ago(DAY)), notUseful(`run:${kind}3`, kind, ago(DAY))]);
    const items = kinds.map((kind) => item(`run:${kind}`, kind));
    expect(heldNeedsYouGroups(rows, now).size).toBe(0);
    expect(applyNeedsYouStates(items, rows, now).items.map((entry) => entry.key)).toEqual(items.map((entry) => entry.key));
  });

  it("holds back a kind from one Mico after two Not useful in 14 days, and raise anyway brings one back", () => {
    const rows = [notUseful("look:old1", "raised_look", ago(2 * DAY)), notUseful("look:old2", "raised_look", ago(DAY))];
    const items = [item("look:new", "raised_look"), item("look:other", "raised_look", "bot2"), item("forgotten:bot1", "forgotten")];
    const held = applyNeedsYouStates(items, rows, now);
    // Only raised looks from bot1 are held: another Mico and another kind stay.
    expect(held.held.map((entry) => entry.key)).toEqual(["look:new"]);
    expect(held.items.map((entry) => entry.key)).toEqual(["look:other", "forgotten:bot1"]);
    expect(isNeedsYouItemHeld(items[0]!, rows, now)).toBe(true);

    const raised = applyNeedsYouStates(items, [...rows, row({ itemKey: "look:new", state: "raised", stateAt: now })], now);
    expect(raised.held).toEqual([]);
    expect(raised.items.map((entry) => entry.key)).toEqual(["look:new", "look:other", "forgotten:bot1"]);
  });

  it("does not hold after one Not useful, after 14 days or when the newest feedback is Useful", () => {
    const items = [item("look:new", "raised_look")];
    expect(applyNeedsYouStates(items, [notUseful("look:a", "raised_look", ago(DAY))], now).held).toEqual([]);
    expect(applyNeedsYouStates(items, [
      notUseful("look:a", "raised_look", ago(NEEDS_YOU_HOLD_WINDOW_MS + DAY)), notUseful("look:b", "raised_look", ago(DAY)),
    ], now).held).toEqual([]);
    expect(applyNeedsYouStates(items, [
      notUseful("look:a", "raised_look", ago(3 * DAY)), notUseful("look:b", "raised_look", ago(2 * DAY)),
      row({ itemKey: "look:c", itemSince: new Date("2026-12-02T00:00:00.000Z"), feedback: "useful", feedbackAt: ago(DAY) }),
    ], now).held).toEqual([]);
  });

  it("bounds the held-back list", () => {
    const rows = [notUseful("look:a", "raised_look", ago(DAY)), notUseful("look:b", "raised_look", ago(DAY))];
    const items = Array.from({ length: NEEDS_YOU_HELD_MAX + 1 }, (_, index) => item(`look:x${index}`, "raised_look"));
    const view = applyNeedsYouStates(items, rows, now);
    expect(view.held).toHaveLength(NEEDS_YOU_HELD_MAX);
    expect(view.heldTruncated).toBe(true);
  });
});

describe("nextNeedsYouState", () => {
  it("is idempotent", () => {
    const done = row({ itemKey: "run:a", state: "done", stateAt: ago(1000), itemCount: 2 });
    expect(nextNeedsYouState(done, item("run:a", "question", "bot1", undefined, 2), "done", false, now)).toBeNull();
    const useful = row({ itemKey: "run:a", feedback: "useful", feedbackAt: ago(1000) });
    expect(nextNeedsYouState(useful, item("run:a", "question"), "useful", false, now)).toBeNull();
    const raised = row({ itemKey: "look:a", state: "raised", stateAt: ago(1000) });
    expect(nextNeedsYouState(raised, item("look:a", "raised_look"), "raise_anyway", false, now)).toBeNull();
  });

  it("keeps feedback when marking done and replaces feedback with the newer one", () => {
    const useful = row({ itemKey: "run:a", feedback: "useful", feedbackAt: ago(1000) });
    expect(nextNeedsYouState(useful, item("run:a", "question"), "done", false, now)).toMatchObject({ state: "done", stateAt: now, feedback: "useful" });
    expect(nextNeedsYouState(useful, item("run:a", "question"), "not_useful", false, now)).toMatchObject({ state: null, feedback: "not_useful", feedbackAt: now });
  });

  it("raises anyway only a held-back raised look or forgotten item", () => {
    expect(nextNeedsYouState(null, item("look:a", "raised_look"), "raise_anyway", true, now)).toMatchObject({ state: "raised" });
    expect(() => nextNeedsYouState(null, item("look:a", "raised_look"), "raise_anyway", false, now)).toThrow(NeedsYouNotHeldError);
    expect(() => nextNeedsYouState(null, item("run:a", "approval"), "raise_anyway", true, now)).toThrow(NeedsYouNotHeldError);
  });
});

describe("staleNeedsYouStateIds", () => {
  it("drops rows older than 60 days and rows of items that are gone, unless their feedback still counts", () => {
    const old = row({ itemKey: "run:a", state: "done", stateAt: ago(1000), updatedAt: ago(NEEDS_YOU_STATE_RETENTION_MS + DAY) });
    const gone = row({ itemKey: "run:gone", state: "done", stateAt: ago(1000), updatedAt: ago(DAY) });
    const recentVote = row({ itemKey: "look:gone", feedback: "not_useful", feedbackAt: ago(DAY) });
    const oldVote = row({ itemKey: "look:older", feedback: "not_useful", feedbackAt: ago(NEEDS_YOU_HOLD_WINDOW_MS + DAY) });
    const present = row({ itemKey: "run:here", state: "done", stateAt: ago(1000) });
    const items = [item("run:a", "question"), item("run:here", "question")];
    expect(staleNeedsYouStateIds([old, gone, recentVote, oldVote, present], items, false, now).sort())
      .toEqual([old.id, gone.id, oldVote.id].sort());
    // A cut list may hide items that still exist: only the age rule applies.
    expect(staleNeedsYouStateIds([old, gone, recentVote, oldVote, present], items, true, now)).toEqual([old.id]);
  });
});
