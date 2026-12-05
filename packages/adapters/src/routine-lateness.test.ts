import { describe, expect, it } from "vitest";
import { routineTimerNonce } from "./routine-coalescing.js";
import { lateRoutineRunInstruction } from "./routine-lateness.js";

const daily = { crons: ["0 8 * * *"], timezone: "America/New_York" };
const hourly = { crons: ["0 * * * *"], timezone: "America/New_York" };
// 08:00 in New York (UTC-04:00) on Monday 2026-10-19.
const mondayEight = "2026-10-19T12:00:00.000Z";
const timerRun = (scheduledFor: string) => ({
  routineId: "routine-1",
  clientNonce: routineTimerNonce("routine-1", scheduledFor),
});

describe("lateRoutineRunInstruction", () => {
  it("adds nothing when the run starts close to its scheduled time", () => {
    expect(
      lateRoutineRunInstruction(timerRun(mondayEight), daily, new Date("2026-10-19T12:14:00Z")),
    ).toBeUndefined();
  });

  it("states the scheduled and actual start times in the routine's timezone", () => {
    const note = lateRoutineRunInstruction(
      timerRun(mondayEight),
      daily,
      new Date("2026-10-19T19:02:30Z"),
    );
    expect(note).toContain(
      "it was due Monday, 2026-10-19 08:00 (UTC-04:00) (America/New_York) and started Monday, 2026-10-19 15:02 (UTC-04:00) (America/New_York).",
    );
  });

  it("says how many earlier runs did not happen and why", () => {
    const offline = lateRoutineRunInstruction(
      { ...timerRun("2026-10-16T12:00:00.000Z"), missedRuns: 3, missedReason: "offline" },
      daily,
      new Date("2026-10-19T19:02:00Z"),
    );
    expect(offline).toContain("3 earlier scheduled runs did not happen (the server was not running at the time); this run covers them.");
    const busy = lateRoutineRunInstruction(
      { ...timerRun(mondayEight), missedRuns: 1, missedReason: "busy" },
      daily,
      new Date("2026-10-19T19:02:30Z"),
    );
    expect(busy).toContain("1 earlier scheduled run did not happen (an earlier run had not started yet)");
  });

  it("always tells the times missed while the PC was away and asks to open with them", () => {
    // Hourly run parked at 09:00 New York; four more times folded into it until 13:00.
    const note = lateRoutineRunInstruction(
      { ...timerRun("2026-10-19T13:00:00.000Z"), missedRuns: 4, missedReason: "pc_away" },
      hourly,
      new Date("2026-10-19T17:05:00Z"),
    );
    expect(note).not.toContain("started late");
    expect(note).toContain("4 earlier scheduled runs did not happen (this Mico's PC was away); this run covers them.");
    expect(note).toContain("Open your answer by saying what was missed while the PC was away");
    const late = lateRoutineRunInstruction(
      { ...timerRun(mondayEight), missedRuns: 1, missedReason: "pc_away" },
      daily,
      new Date("2026-10-19T19:02:30Z"),
    );
    expect(late).toContain("This scheduled run started late");
    expect(late).toContain("1 earlier scheduled run did not happen (this Mico's PC was away)");
  });

  it("always tells the times folded into a run that waited for a usage limit", () => {
    // Hourly run stopped by the limit at 09:00 New York; the reset was at 13:00.
    const note = lateRoutineRunInstruction(
      { ...timerRun("2026-10-19T13:00:00.000Z"), missedRuns: 3, missedReason: "usage_limit" },
      hourly,
      new Date("2026-10-19T17:01:00Z"),
    );
    expect(note).not.toContain("started late");
    expect(note).toContain(
      "3 earlier scheduled runs did not happen (the model's usage limit was reached and this run waited for its reset); this run covers them.",
    );
    expect(note).toContain("Open your answer by saying what was missed while the usage limit lasted.");
  });

  it("measures a catch-up from the most recent missed occurrence", () => {
    // Created for Friday's 08:00; Saturday, Sunday and Monday were missed too.
    const note = lateRoutineRunInstruction(
      timerRun("2026-10-16T12:00:00.000Z"),
      daily,
      new Date("2026-10-19T19:02:00Z"),
    );
    expect(note).toContain("it was due Monday, 2026-10-19 08:00 (UTC-04:00)");
  });

  it("treats a frequent routine as on time when a recent occurrence is due", () => {
    expect(
      lateRoutineRunInstruction(timerRun(mondayEight), hourly, new Date("2026-10-19T19:05:00Z")),
    ).toBeUndefined();
    expect(
      lateRoutineRunInstruction(timerRun(mondayEight), hourly, new Date("2026-10-19T19:40:00Z")),
    ).toContain("it was due Monday, 2026-10-19 15:00 (UTC-04:00)");
  });

  it("finds the most recent occurrence after a very long outage", () => {
    // Created 50 days earlier; 1,200 hourly occurrences were missed since.
    expect(
      lateRoutineRunInstruction(
        timerRun("2026-08-30T12:00:00.000Z"),
        hourly,
        new Date("2026-10-19T19:40:00Z"),
      ),
    ).toContain("it was due Monday, 2026-10-19 15:00 (UTC-04:00)");
  });

  it("ignores runs that are not recurring timer ticks", () => {
    const at = new Date("2026-10-19T19:02:00Z");
    expect(
      lateRoutineRunInstruction({ routineId: "routine-1", clientNonce: null }, daily, at),
    ).toBeUndefined();
    expect(
      lateRoutineRunInstruction({ routineId: "routine-1", clientNonce: "manual-1" }, daily, at),
    ).toBeUndefined();
    expect(
      lateRoutineRunInstruction({ ...timerRun(mondayEight), routineId: "routine-2" }, daily, at),
    ).toBeUndefined();
  });

  it("falls back to UTC for an unusable timezone", () => {
    const note = lateRoutineRunInstruction(
      timerRun(mondayEight),
      { crons: ["0 12 * * *"], timezone: "Not/AZone" },
      new Date("2026-10-19T19:02:00Z"),
    );
    expect(note).toContain(
      "it was due 2026-10-19T12:00:00Z (UTC) and started 2026-10-19T19:02:00Z (UTC).",
    );
  });
});
