import type { NeedsYouItem, NeedsYouKind } from "@mycellios/contracts";
import { NEEDS_YOU_HELD_MAX } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { NEEDS_YOU_LEVELS } from "./needs-you.js";
import {
  applyNeedsYouStates,
  effectiveNeedsYouState,
  heldNeedsYouGroups,
  isNeedsYouItemHeld,
  NEEDS_YOU_HOLD_WINDOW_MS,
  NEEDS_YOU_STATE_RETENTION_MS,
  NeedsYouItemChangedError,
  NeedsYouNotHeldError,
  needsYouItemFamily,
  needsYouRowsUnchangedSince,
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
  const ask = (entry: NeedsYouItem, action: "done" | "useful" | "not_useful" | "raise_anyway") => ({ action, kind: entry.kind, count: entry.count });

  it("is idempotent", () => {
    const done = row({ itemKey: "run:a", kind: "question", state: "done", stateAt: ago(1000), itemCount: 2 });
    const two = item("run:a", "question", "bot1", undefined, 2);
    expect(nextNeedsYouState(done, two, ask(two, "done"), false, now)).toBeNull();
    const useful = row({ itemKey: "run:a", kind: "question", feedback: "useful", feedbackAt: ago(1000) });
    expect(nextNeedsYouState(useful, item("run:a", "question"), ask(item("run:a", "question"), "useful"), false, now)).toBeNull();
    const raised = row({ itemKey: "look:a", state: "raised", stateAt: ago(1000) });
    expect(nextNeedsYouState(raised, item("look:a", "raised_look"), ask(item("look:a", "raised_look"), "raise_anyway"), false, now)).toBeNull();
  });

  it("keeps feedback when marking done and replaces feedback with the newer one", () => {
    const useful = row({ itemKey: "run:a", kind: "question", feedback: "useful", feedbackAt: ago(1000) });
    const question = item("run:a", "question");
    expect(nextNeedsYouState(useful, question, ask(question, "done"), false, now)).toMatchObject({ state: "done", stateAt: now, feedback: "useful" });
    expect(nextNeedsYouState(useful, question, ask(question, "not_useful"), false, now)).toMatchObject({ state: null, feedback: "not_useful", feedbackAt: now });
  });

  it("raises anyway only a held-back raised look or forgotten item", () => {
    const look = item("look:a", "raised_look");
    expect(nextNeedsYouState(null, look, ask(look, "raise_anyway"), true, now)).toMatchObject({ state: "raised" });
    expect(() => nextNeedsYouState(null, look, ask(look, "raise_anyway"), false, now)).toThrow(NeedsYouNotHeldError);
    const approval = item("run:a", "approval");
    expect(() => nextNeedsYouState(null, approval, ask(approval, "raise_anyway"), true, now)).toThrow(NeedsYouNotHeldError);
  });

  // Review finding 1: an approval that could not be opened for a while lists as a question.
  it("never lets a done on the question hide the approval it turns back into", () => {
    const doneAsQuestion = row({ itemKey: "run:a", kind: "question", state: "done", stateAt: ago(1000) });
    const approval = item("run:a", "approval");
    expect(applyNeedsYouStates([approval], [doneAsQuestion], now).items.map((entry) => entry.kind)).toEqual(["approval"]);
    // A click from the screen that still showed the question is refused as changed.
    expect(() => nextNeedsYouState(null, approval, { action: "done", kind: "question", count: 1 }, false, now)).toThrow(NeedsYouItemChangedError);
    // The question's row is not the approval's: marking the approval done writes a fresh row.
    expect(nextNeedsYouState(doneAsQuestion, approval, ask(approval, "done"), false, now)).toMatchObject({ state: "done", feedback: null });
  });

  // Review finding 3: raised anyway, marked done, then more things.
  it("lets a done that no longer holds be raised anyway again", () => {
    const rows = [notUseful("forgotten:old1", "forgotten", ago(2 * DAY)), notUseful("forgotten:old2", "forgotten", ago(DAY))];
    const marked = row({ itemKey: "forgotten:bot1", kind: "forgotten", state: "done", stateAt: ago(1000), itemCount: 1 });
    const grown = item("forgotten:bot1", "forgotten", "bot1", undefined, 2);
    const view = applyNeedsYouStates([grown], [...rows, marked], now);
    expect(view.held.map((entry) => entry.key)).toEqual(["forgotten:bot1"]);
    expect(effectiveNeedsYouState(grown, marked)).toBeNull();
    expect(nextNeedsYouState(marked, grown, ask(grown, "raise_anyway"), true, now)).toMatchObject({ state: "raised", itemCount: 2 });
  });

  // Review finding 4: done stores the exact count, and a stale count is refused.
  it("stores the exact count when marking done and refuses a count older than the item", () => {
    const rated = row({ itemKey: "forgotten:bot1", kind: "forgotten", feedback: "useful", feedbackAt: ago(1000), itemCount: 2 });
    const one = item("forgotten:bot1", "forgotten", "bot1", undefined, 1);
    expect(nextNeedsYouState(rated, one, ask(one, "done"), false, now)).toMatchObject({ state: "done", itemCount: 1 });
    const two = item("forgotten:bot1", "forgotten", "bot1", undefined, 2);
    expect(() => nextNeedsYouState(rated, two, { action: "done", kind: "forgotten", count: 1 }, false, now)).toThrow(NeedsYouItemChangedError);
    // An item with fewer things than shown can still be marked: what is left is stored.
    expect(nextNeedsYouState(rated, one, { action: "done", kind: "forgotten", count: 2 }, false, now)).toMatchObject({ itemCount: 1 });
  });

  // Review finding 5: an item hidden by done takes no new choice, but a repeat is not an error.
  it("refuses a new choice on an item hidden by done and accepts a repeat of what the row says", () => {
    const hidden = row({ itemKey: "run:a", kind: "question", state: "done", stateAt: ago(1000), feedback: "useful", feedbackAt: ago(2000) });
    const question = item("run:a", "question");
    expect(() => nextNeedsYouState(hidden, question, ask(question, "not_useful"), false, now)).toThrow(NeedsYouItemChangedError);
    expect(() => nextNeedsYouState(hidden, question, ask(question, "raise_anyway"), true, now)).toThrow(NeedsYouItemChangedError);
    expect(nextNeedsYouState(hidden, question, ask(question, "useful"), false, now)).toBeNull();
    expect(nextNeedsYouState(hidden, question, ask(question, "done"), false, now)).toBeNull();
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

  // Review round 3, finding 2: a row written after the list's instant (another write a second later
  // saw an item this list, read at an earlier time, cannot have yet) is newer than the list: kept.
  it("never judges as gone a row updated after the list's instant, to the millisecond", () => {
    const later = row({ itemKey: "forgotten:bot1.0123456789abcdef", state: "done", stateAt: new Date(now.getTime() + 1), updatedAt: new Date(now.getTime() + 1) });
    const atNow = row({ itemKey: "run:gone", state: "done", stateAt: now, updatedAt: now });
    expect(staleNeedsYouStateIds([later, atNow], [], false, now)).toEqual([atNow.id]);
  });
});

describe("needsYouItemFamily", () => {
  it("drops only a forgotten set's fingerprint", () => {
    expect(needsYouItemFamily("forgotten:bot1.0123456789abcdef")).toBe("forgotten:bot1");
    expect(needsYouItemFamily("forgotten:bot1")).toBe("forgotten:bot1");
    expect(needsYouItemFamily("run:abc-def")).toBe("run:abc-def");
    expect(needsYouItemFamily("forgotten:bot1.0123")).toBe("forgotten:bot1.0123");
  });
});

describe("needsYouRowsUnchangedSince", () => {
  it("keeps for judging only the rows read, unchanged, before the list", () => {
    const same = row({ itemKey: "run:a", state: "done", stateAt: ago(1000) });
    const changed = row({ itemKey: "run:b", feedback: "useful", feedbackAt: ago(1000) });
    const added = row({ itemKey: "run:c", state: "done", stateAt: ago(10) });
    const before = [{ ...same }, { ...changed, feedback: null, feedbackAt: null }];
    expect(needsYouRowsUnchangedSince([same, changed, added], before).map((entry) => entry.id)).toEqual([same.id]);
    // The same row written again at another time is a change too.
    expect(needsYouRowsUnchangedSince([{ ...same, updatedAt: now }], [same])).toEqual([]);
  });
});
