import { describe, expect, it } from "vitest";
import { hostEndedTurn, hostStopNote } from "./host-stop-note.js";

const started = new Date("2026-12-06T09:00:00Z");

describe("host stop note", () => {
  it("explains a turn the host ended and asks to check partial steps before repeating them", () => {
    const note = hostStopNote({ status: "failed", error: "The turn showed no activity <for> 15 minutes.", startedAt: started });
    expect(note).toContain("the person did not stop it");
    expect(note).toContain("&lt;for&gt;");
    expect(note).toContain("never replay an action whose outcome is uncertain");
  });

  it("counts a system cancel with its reason, never the person's own Stop or a turn that never started", () => {
    expect(hostEndedTurn({ status: "cancelled", error: "Nobody answered this request for a day.", startedAt: started })).toBe(true);
    expect(hostStopNote({ status: "cancelled", error: null, startedAt: started })).toBeUndefined();
    expect(hostStopNote({ status: "failed", error: "Connect a model", startedAt: null })).toBeUndefined();
    expect(hostStopNote({ status: "completed", error: null, startedAt: started })).toBeUndefined();
    expect(hostStopNote(null)).toBeUndefined();
  });
});
