import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NATIVE_MIN_FREE_MB,
  NATIVE_PROCESS_LIMIT,
  NativeProcessSlots,
  isNativeProcessWaitText,
  nativeProcessMemoryGuard,
  nativeProcessMemoryWaitText,
  nativeProcessWaitText,
} from "./native-process-slots.js";

afterEach(() => {
  vi.useRealTimers();
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
});

const open = () => new AbortController().signal;

it("recognizes its own waiting lines so the stall cut leaves a waiting turn alone", () => {
  expect(isNativeProcessWaitText(nativeProcessWaitText(1))).toBe(true);
  expect(isNativeProcessWaitText(nativeProcessWaitText(NATIVE_PROCESS_LIMIT))).toBe(true);
  expect(isNativeProcessWaitText(nativeProcessMemoryWaitText())).toBe(true);
  expect(isNativeProcessWaitText("Reading the project files.")).toBe(false);
});

describe("native process slots", () => {
  it("defaults to six CLI processes per PC and refuses a bound below one", () => {
    expect(NATIVE_PROCESS_LIMIT).toBe(6);
    expect(new NativeProcessSlots().limit).toBe(6);
    for (const limit of [0, -1, 1.5, Number.NaN])
      expect(() => new NativeProcessSlots(limit)).toThrow("Invalid");
    expect(nativeProcessWaitText(6)).toBe(
      "Waiting for this PC: 6 agent engine turns are already running on it. This one starts when one finishes.",
    );
    expect(nativeProcessWaitText(1)).toContain(": 1 agent engine turn is already running");
  });

  it("admits up to the bound at once, then hands each freed slot to the turns in order", async () => {
    const slots = new NativeProcessSlots(2);
    const waits: string[] = [];
    const first = await slots.acquire(open(), () => waits.push("first"));
    const second = await slots.acquire(open(), () => waits.push("second"));
    expect(slots.state).toEqual({ running: 2, waiting: 0 });
    const order: string[] = [];
    const third = slots
      .acquire(open(), () => waits.push("third"))
      .then((release) => {
        order.push("third");
        return release;
      });
    const fourth = slots
      .acquire(open(), () => waits.push("fourth"))
      .then((release) => {
        order.push("fourth");
        return release;
      });
    expect(waits).toEqual(["third", "fourth"]);
    expect(slots.state).toEqual({ running: 2, waiting: 2 });
    second();
    second(); // A second release of the same slot frees nothing more.
    const thirdRelease = await third;
    expect(order).toEqual(["third"]);
    expect(slots.state).toEqual({ running: 2, waiting: 1 });
    first();
    const fourthRelease = await fourth;
    expect(order).toEqual(["third", "fourth"]);
    thirdRelease();
    fourthRelease();
    expect(slots.state).toEqual({ running: 0, waiting: 0 });
  });

  it("lets a turn stopped while it waits leave the line without taking a slot", async () => {
    const slots = new NativeProcessSlots(1);
    const held = await slots.acquire(open());
    const stop = new AbortController();
    const stopped = slots.acquire(stop.signal);
    const next = slots.acquire(open());
    stop.abort(new Error("Stopped by the person"));
    await expect(stopped).rejects.toThrow("Stopped by the person");
    expect(slots.state).toEqual({ running: 1, waiting: 1 });
    held();
    const release = await next;
    expect(slots.state).toEqual({ running: 1, waiting: 0 });
    release();
    expect(slots.state).toEqual({ running: 0, waiting: 0 });
  });

  it("never waits or takes a slot for a turn already stopped", async () => {
    const slots = new NativeProcessSlots(1);
    const stop = new AbortController();
    stop.abort();
    const onWait = vi.fn();
    await expect(slots.acquire(stop.signal, onWait)).rejects.toThrow();
    expect(onWait).not.toHaveBeenCalled();
    expect(slots.state).toEqual({ running: 0, waiting: 0 });
  });
});

describe("native process memory floor", () => {
  const MB = 1024 * 1024;

  it("defaults to 1 GB on Windows and Linux, off on macOS, and follows the operator setting", () => {
    expect(DEFAULT_NATIVE_MIN_FREE_MB).toBe(1024);
    expect(nativeProcessMemoryGuard({}, "win32")?.minAvailableBytes).toBe(1024 * MB);
    expect(nativeProcessMemoryGuard({}, "linux")?.minAvailableBytes).toBe(1024 * MB);
    expect(nativeProcessMemoryGuard({}, "darwin")).toBeUndefined();
    expect(nativeProcessMemoryGuard({ MYCELLIOS_NATIVE_MIN_FREE_MB: "512" }, "darwin")?.minAvailableBytes).toBe(512 * MB);
    expect(nativeProcessMemoryGuard({ MYCELLIOS_NATIVE_MIN_FREE_MB: "0" }, "win32")).toBeUndefined();
    expect(nativeProcessMemoryGuard({ MYCELLIOS_NATIVE_MIN_FREE_MB: "plenty" }, "win32")?.minAvailableBytes).toBe(1024 * MB);
    expect(() => new NativeProcessSlots(2, { minAvailableBytes: 0, availableBytes: () => 0 })).toThrow("Invalid");
  });

  it("holds a free slot while memory is low and other turns run, and logs the hold once", async () => {
    vi.useFakeTimers();
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    let free = 4096 * MB;
    const slots = new NativeProcessSlots(4, { minAvailableBytes: 1024 * MB, availableBytes: () => free, pollMs: 1_000 });
    const first = await slots.acquire(open());
    free = 512 * MB;
    const reasons: string[] = [];
    let started = false;
    const second = slots.acquire(open(), (reason) => reasons.push(reason)).then((release) => {
      started = true;
      return release;
    });
    // A later turn waits behind it instead of overtaking, even with a slot free.
    const third = slots.acquire(open(), (reason) => reasons.push(reason));
    expect(reasons).toEqual(["memory", "memory"]);
    expect(slots.state).toEqual({ running: 1, waiting: 2 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(started).toBe(false);
    expect(sink.events.filter((event) => event.message === "native.process_memory_wait")).toHaveLength(1);
    expect(sink.events[0]).toMatchObject({ "native.running": 1, "memory.available_bytes": 512 * MB, "memory.reserve_bytes": 1024 * MB });
    // Memory frees without any turn finishing: the poll admits the waiting turns in order.
    free = 4096 * MB;
    await vi.advanceTimersByTimeAsync(1_000);
    const secondRelease = await second;
    const thirdRelease = await third;
    expect(slots.state).toEqual({ running: 3, waiting: 0 });
    expect(sink.events.at(-1)).toMatchObject({ message: "native.process_memory_resumed", "native.memory_wait_ms": 4_000 });
    for (const release of [first, secondRelease, thirdRelease]) release();
    expect(slots.state).toEqual({ running: 0, waiting: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("always starts a turn when nothing runs, and starts a held one when another turn finishes", async () => {
    const slots = new NativeProcessSlots(4, { minAvailableBytes: 1024 * MB, availableBytes: () => 1, pollMs: 60_000 });
    const only = await slots.acquire(open());
    const held = slots.acquire(open());
    expect(slots.state).toEqual({ running: 1, waiting: 1 });
    only();
    const release = await held;
    expect(slots.state).toEqual({ running: 1, waiting: 0 });
    release();
    expect(nativeProcessMemoryWaitText()).toContain("low on free memory");
  });

  it("lets a turn stopped during a memory hold leave without a slot or a leftover timer", async () => {
    vi.useFakeTimers();
    const slots = new NativeProcessSlots(4, { minAvailableBytes: 1024 * MB, availableBytes: () => 1 });
    const running = await slots.acquire(open());
    const stop = new AbortController();
    const waiting = slots.acquire(stop.signal);
    expect(vi.getTimerCount()).toBe(1);
    stop.abort(new Error("Stopped by the person"));
    await expect(waiting).rejects.toThrow("Stopped by the person");
    expect(slots.state).toEqual({ running: 1, waiting: 0 });
    expect(vi.getTimerCount()).toBe(0);
    running();
  });
});
