// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { activityIntent, activityTarget, focusAnswerWhenReady } from "./activity-deep-link";

const ask = (id: string, runId: string, extra: object = {}) =>
  ({ id, runId, blocks: [{ kind: "ask" as const, text: "?", status: "pending" as const, ...extra }] });
const handoff = (id: string, runId: string) =>
  ({ id, runId, blocks: [{ kind: "computer" as const, state: "Needs you", text: "Sign in" }] });
const respond = (runId: string | null = null) => ({ kind: "respond" as const, runId });
const takeover = (runId: string | null = null) => ({ kind: "takeover" as const, runId });

describe("activityIntent", () => {
  it("reads only the two intents", () => {
    expect(activityIntent(new URLSearchParams("respond=1&run=a"))).toEqual(respond("a"));
    expect(activityIntent(new URLSearchParams("respond=takeover"))).toEqual(takeover());
    expect(activityIntent(new URLSearchParams("respond=0&run=a"))).toBeNull();
    expect(activityIntent(new URLSearchParams("run=a"))).toBeNull();
  });
});

describe("activityTarget", () => {
  const snapshot = {
    messages: [ask("first", "a"), ask("second", "b")],
    activeRuns: [{ id: "a", status: "waiting_input" }, { id: "b", status: "waiting_input" }],
  };
  const ids = new Set(["first", "second"]);

  it("opens the exact run's card, or the latest one without a run", () => {
    expect(activityTarget(snapshot, respond("a"), ids)).toEqual({ type: "message", messageId: "first", answer: true });
    expect(activityTarget(snapshot, respond(), ids)).toEqual({ type: "message", messageId: "second", answer: true });
  });

  it("does not focus an approval card", () => {
    const messages = [ask("card", "a", { approvalEffectId: "effect" })];
    expect(activityTarget({ ...snapshot, messages }, respond("a"), new Set(["card"])))
      .toEqual({ type: "message", messageId: "card", answer: false });
  });

  it("waits for a named run that has not arrived, and never shows another run's card", () => {
    expect(activityTarget(snapshot, respond("c"), ids)).toEqual({ type: "wait" });
    expect(activityTarget({ messages: [], activeRuns: [] }, respond("c"), new Set())).toEqual({ type: "wait" });
  });

  it("gives up on a finished run, and on nothing waiting without a run", () => {
    expect(activityTarget({ messages: [], activeRuns: [], run: { id: "a", status: "completed" } }, respond("a"), new Set()))
      .toEqual({ type: "drop" });
    expect(activityTarget({ messages: [], activeRuns: [] }, respond(), new Set())).toEqual({ type: "drop" });
    expect(activityTarget({ messages: [], activeRuns: [{ id: "a", status: "waiting_input" }] }, respond(), new Set()))
      .toEqual({ type: "wait" });
  });

  it("finds the handoff of the run that waits for a takeover", () => {
    const waiting = {
      messages: [handoff("old", "a"), handoff("now", "b")],
      activeRuns: [{ id: "b", status: "waiting_takeover" }],
    };
    expect(activityTarget(waiting, takeover(), new Set())).toEqual({ type: "message", messageId: "now", answer: false });
    expect(activityTarget(waiting, takeover("b"), new Set())).toEqual({ type: "message", messageId: "now", answer: false });
    expect(activityTarget(waiting, takeover("a"), new Set())).toEqual({ type: "wait" });
  });
});

describe("focusAnswerWhenReady", () => {
  beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
  afterEach(() => { document.body.innerHTML = ""; });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const composer = '[data-testid="composer-bar"] textarea';

  it("focuses the card's field once it appears and is enabled", async () => {
    focusAnswerWhenReady("m", composer);
    document.body.innerHTML = '<div data-message-id="m"><input disabled></div>';
    await flush();
    const input = document.querySelector("input")!;
    expect(document.activeElement).not.toBe(input);
    input.disabled = false;
    await flush();
    expect(document.activeElement).toBe(input);
  });

  it("falls back to the composer for a card without a field", () => {
    document.body.innerHTML = '<div data-message-id="m"></div><div data-testid="composer-bar"><textarea></textarea></div>';
    focusAnswerWhenReady("m", composer);
    expect(document.activeElement).toBe(document.querySelector("textarea"));
  });

  it("leaves the focus alone after the person acts or after cancelling", async () => {
    focusAnswerWhenReady("m", null);
    document.dispatchEvent(new Event("pointerdown"));
    focusAnswerWhenReady("n", null)();
    document.body.innerHTML = '<div data-message-id="m"><input></div><div data-message-id="n"><input></div>';
    await flush();
    expect(document.activeElement).toBe(document.body);
  });
});
