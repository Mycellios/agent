import { afterEach, expect, it, vi } from "vitest";
import { ROUTINE_WAKE_HOLD_MS, ROUTINE_WAKE_LEAD_MS, RoutineWake, routineWakeTime, type WakeTimer } from "./routine-wake.js";
import { windowsDueTime, windowsWakeTimer } from "./windows-wake-timer.js";

const start = Date.parse("2026-12-05T22:00:00.000Z");
const minutes = (n: number) => start + n * 60_000;
afterEach(() => vi.useRealTimers());

function fixture(routines: number[][], enabled = true) {
  let now = start;
  let on = enabled;
  let list = routines;
  const timer = { set: vi.fn((_at: number) => true), cancel: vi.fn(), close: vi.fn() } satisfies WakeTimer;
  const release = vi.fn();
  const holdAwake = vi.fn(() => release);
  const changed = vi.fn();
  const wake = new RoutineWake({ timer, enabled: () => on, routines: () => list, holdAwake, now: () => now, changed });
  return {
    wake, timer, holdAwake, release, changed,
    at: (time: number) => { now = time; },
    enable: (value: boolean) => { on = value; },
    routines: (value: number[][]) => { list = value; },
  };
}

it("wakes two minutes before the earliest routine still far enough ahead", () => {
  expect(routineWakeTime([[minutes(60), minutes(120)], [minutes(30)]], start)).toBe(minutes(30) - ROUTINE_WAKE_LEAD_MS);
  expect(routineWakeTime([[minutes(1)], [minutes(45)]], start)).toBe(minutes(45) - ROUTINE_WAKE_LEAD_MS);
  expect(routineWakeTime([[minutes(1)]], start)).toBeUndefined();
  expect(routineWakeTime([], start)).toBeUndefined();
});

it("sets the timer only while allowed, moves it when routines change and clears it when off", () => {
  const f = fixture([[minutes(30)]], false);
  f.wake.sync();
  expect(f.timer.set).not.toHaveBeenCalled();
  f.enable(true);
  f.wake.sync();
  expect(f.timer.set).toHaveBeenCalledWith(minutes(28));
  f.wake.sync();
  expect(f.timer.set).toHaveBeenCalledTimes(1);
  f.routines([[minutes(20)]]);
  f.wake.sync();
  expect(f.timer.set).toHaveBeenLastCalledWith(minutes(18));
  f.enable(false);
  f.wake.sync();
  expect(f.timer.cancel).toHaveBeenCalledOnce();
  expect(f.wake.next()).toBeUndefined();
  expect(f.changed.mock.calls.map(([at]) => at)).toEqual([minutes(28), minutes(18), undefined]);
});

it("forgets a time the system refused later and sets it again on the next sync", () => {
  const f = fixture([[minutes(30)]]);
  f.wake.sync();
  f.wake.forget();
  expect(f.wake.next()).toBeUndefined();
  f.wake.forget();
  expect(f.changed.mock.calls.map(([at]) => at)).toEqual([minutes(28), undefined]);
  f.wake.sync();
  expect(f.timer.set).toHaveBeenCalledTimes(2);
  expect(f.wake.next()).toBe(minutes(28));
});

it("keeps a PC that woke for a routine awake for a while, then sets the next wake", () => {
  vi.useFakeTimers();
  const f = fixture([[minutes(30), minutes(90)]]);
  f.wake.sync();
  f.at(minutes(28) + 5_000);
  f.wake.resumed();
  expect(f.holdAwake).toHaveBeenCalledOnce();
  expect(f.timer.set).toHaveBeenLastCalledWith(minutes(88));
  vi.advanceTimersByTime(ROUTINE_WAKE_HOLD_MS);
  expect(f.release).toHaveBeenCalledOnce();

  // A resume far from the time set is the person, not a routine.
  f.at(minutes(60));
  f.wake.resumed();
  expect(f.holdAwake).toHaveBeenCalledOnce();
});

it("gives up the time when Windows refuses it, and closes the timer on dispose", () => {
  const f = fixture([[minutes(30)]]);
  f.timer.set.mockReturnValueOnce(false);
  f.wake.sync();
  expect(f.wake.next()).toBeUndefined();
  expect(f.timer.cancel).toHaveBeenCalled();
  f.wake.sync();
  expect(f.wake.next()).toBe(minutes(28));
  f.wake.dispose();
  expect(f.timer.close).toHaveBeenCalledOnce();
});

it("asks Windows for an absolute resuming wake time and frees the handle", () => {
  expect(windowsDueTime(Date.parse("1970-01-01T00:00:00.000Z")).readBigInt64LE()).toBe(116_444_736_000_000_000n);
  const handle = { native: true };
  const api = { create: vi.fn(() => handle), set: vi.fn(() => 1), cancel: vi.fn(() => 1), close: vi.fn(() => 1) };
  const timer = windowsWakeTimer(() => api)!;
  expect(timer.set(minutes(28))).toBe(true);
  expect(api.set).toHaveBeenCalledWith(handle, windowsDueTime(minutes(28)), 0, null, null, 1);
  timer.close();
  expect(api.close).toHaveBeenCalledWith(handle);
  expect(timer.set(minutes(30))).toBe(false);
  expect(windowsWakeTimer(() => ({ ...api, create: () => null }))).toBeUndefined();
  expect(windowsWakeTimer(() => { throw new Error("no koffi"); })).toBeUndefined();
});
