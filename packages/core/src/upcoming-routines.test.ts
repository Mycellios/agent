import { describe, expect, it } from "vitest";
import { upcomingRoutineTimes, upcomingRoutinesWithin } from "./upcoming-routines.js";

const now = new Date("2026-12-05T10:00:00.000Z");
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
const iso = (dates: Date[]) => dates.map((date) => date.toISOString());

describe("upcomingRoutineTimes", () => {
  it("lists a daily routine's runs within the window", () => {
    const times = upcomingRoutineTimes(
      { crons: ["0 9 * * *"], timezone: "UTC", nextRunAt: new Date("2026-12-06T09:00:00.000Z") },
      now, hours(48), 10,
    );
    expect(iso(times)).toEqual(["2026-12-06T09:00:00.000Z", "2026-12-07T09:00:00.000Z"]);
  });

  it("counts an overdue run as now and continues from now", () => {
    const times = upcomingRoutineTimes(
      { crons: ["0 */6 * * *"], timezone: "UTC", nextRunAt: new Date("2026-12-05T06:00:00.000Z") },
      now, hours(6), 10,
    );
    expect(iso(times)).toEqual(["2026-12-05T10:00:00.000Z", "2026-12-05T12:00:00.000Z"]);
  });

  it("keeps only the saved run of a one-shot routine and nothing for a paused one", () => {
    const once = { crons: ["@once"], timezone: "UTC", nextRunAt: hours(2) };
    expect(upcomingRoutineTimes(once, now, hours(48), 10)).toEqual([hours(2)]);
    expect(upcomingRoutineTimes({ crons: ["0 9 * * *"], timezone: "UTC", nextRunAt: null }, now, hours(48), 10)).toEqual([]);
    expect(upcomingRoutineTimes({ crons: ["0 9 * * *"], timezone: "UTC", nextRunAt: hours(49) }, now, hours(48), 10)).toEqual([]);
  });

  it("stops at the limit", () => {
    const times = upcomingRoutineTimes(
      { crons: ["*/5 * * * *"], timezone: "UTC", nextRunAt: hours(0.1) },
      now, hours(48), 4,
    );
    expect(times).toHaveLength(4);
  });
});

describe("upcomingRoutinesWithin", () => {
  it("puts the routine that runs first first and shares the bound", () => {
    const lists = upcomingRoutinesWithin([
      { crons: ["0 * * * *"], timezone: "UTC", nextRunAt: hours(3) },
      { crons: ["30 10 * * *"], timezone: "UTC", nextRunAt: hours(0.5) },
      { crons: ["0 9 * * *"], timezone: "UTC", nextRunAt: null },
    ], now, hours(48), 5);
    expect(lists.map((times) => times.length)).toEqual([2, 3]);
    expect(lists[0]![0]).toEqual(hours(0.5));
    expect(lists[1]![0]).toEqual(hours(3));
  });
});
