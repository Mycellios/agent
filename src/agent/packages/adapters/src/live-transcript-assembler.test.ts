import { describe, expect, it } from "vitest";
import { LiveTranscriptAssembler, LIVE_MAX_WAIT_MS, LIVE_QUIET_MS } from "./live-transcript-assembler.js";

function setup() {
  let now = 1_000;
  const assembler = new LiveTranscriptAssembler(() => now);
  return { assembler, advance: (ms: number) => (now += ms) };
}

describe("LiveTranscriptAssembler", () => {
  it("replaces the interim hypothesis and appends settled segments", () => {
    const { assembler } = setup();
    assembler.interim("hel");
    assembler.interim("hello wor");
    expect(assembler.partial()).toBe("hello wor");
    assembler.final("hello world");
    expect(assembler.partial()).toBe("hello world");
    assembler.interim("how are");
    expect(assembler.partial()).toBe("hello world how are");
  });

  it("collapses empty segments and trims", () => {
    const { assembler } = setup();
    assembler.final("  one ");
    assembler.final("");
    assembler.interim("  ");
    expect(assembler.partial()).toBe("one");
  });

  it("never promotes an interim hypothesis to a final", () => {
    const { assembler, advance } = setup();
    assembler.interim("unsettled words");
    assembler.end();
    advance(LIVE_MAX_WAIT_MS);
    expect(assembler.tick()).toEqual({ text: "" });
  });

  it("keeps the turn open on a final that arrives after end until the provider completes it", () => {
    const { assembler } = setup();
    assembler.final("first");
    assembler.end();
    expect(assembler.final("second", "en")).toBeUndefined();
    expect(assembler.waiting).toBe(true);
    expect(assembler.turnComplete()).toEqual({ text: "first second", languageCode: "en" });
    expect(assembler.waiting).toBe(false);
  });

  it("does not resolve an empty final after end as an empty turn", () => {
    const { assembler, advance } = setup();
    assembler.interim("send the email to Ana");
    assembler.end();
    expect(assembler.final("")).toBeUndefined();
    expect(assembler.waiting).toBe(true);
    expect(assembler.turn).toBe(0);
    // The unsettled hypothesis is not promoted; the maximum wait still ends the turn.
    advance(LIVE_MAX_WAIT_MS);
    expect(assembler.tick()).toEqual({ text: "" });
  });

  it("accumulates several final chunks that arrive after end", () => {
    const { assembler, advance } = setup();
    assembler.end();
    expect(assembler.final("book the flight", "en")).toBeUndefined();
    expect(assembler.final("to Lisbon", "en")).toBeUndefined();
    expect(assembler.partial()).toBe("book the flight to Lisbon");
    advance(LIVE_QUIET_MS);
    expect(assembler.tick()).toEqual({ text: "book the flight to Lisbon", languageCode: "en" });
    expect(assembler.partial()).toBe("");
  });

  it("extends the quiet window with each late final chunk", () => {
    const { assembler, advance } = setup();
    assembler.end();
    advance(LIVE_QUIET_MS - 50);
    assembler.final("one");
    advance(LIVE_QUIET_MS - 50);
    expect(assembler.tick()).toBeUndefined();
    advance(50);
    expect(assembler.tick()).toEqual({ text: "one" });
  });

  it("resolves after the quiet period when nothing was pending at end", () => {
    const { assembler, advance } = setup();
    assembler.final("done");
    assembler.end();
    advance(LIVE_QUIET_MS - 1);
    expect(assembler.tick()).toBeUndefined();
    advance(1);
    expect(assembler.tick()).toEqual({ text: "done" });
  });

  it("waits for the maximum when an interim was pending at end", () => {
    const { assembler, advance } = setup();
    assembler.final("done");
    assembler.interim("and more");
    assembler.end();
    advance(LIVE_QUIET_MS + 100);
    expect(assembler.tick()).toBeUndefined();
    advance(LIVE_MAX_WAIT_MS);
    expect(assembler.tick()).toEqual({ text: "done" });
  });

  it("resolves on turnComplete only after end", () => {
    const { assembler } = setup();
    assembler.final("hi");
    expect(assembler.turnComplete()).toBeUndefined();
    assembler.end();
    expect(assembler.turnComplete()).toEqual({ text: "hi" });
  });

  it("resolves with empty text at the maximum without finals", () => {
    const { assembler, advance } = setup();
    assembler.end();
    advance(LIVE_MAX_WAIT_MS);
    expect(assembler.tick()).toEqual({ text: "" });
  });

  it("resets for the next turn", () => {
    const { assembler } = setup();
    assembler.final("one", "en");
    assembler.end();
    expect(assembler.turnComplete()).toEqual({ text: "one", languageCode: "en" });
    expect(assembler.turn).toBe(1);
    expect(assembler.partial()).toBe("");
    assembler.final("two");
    assembler.end();
    expect(assembler.turnComplete()).toEqual({ text: "two" });
  });
});
