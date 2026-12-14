import type { AgentRuntime } from "@mycellios/adapter-kit";
import { describe, expect, it } from "vitest";
import { createActivityTracker } from "./activity.js";

function fakeRuntime(events: string[], gate?: Promise<void>): AgentRuntime {
  return {
    describe: () => ({ id: "fake", capabilities: {} }) as never,
    async *run() {
      for (const event of events) {
        if (gate) await gate;
        yield { type: event } as never;
      }
    },
    abort: async () => undefined,
  };
}

describe("activity tracker", () => {
  it("starts idle and safe to restart", () => {
    const tracker = createActivityTracker({ now: () => 1_000 });
    expect(tracker.snapshot()).toEqual({
      activeRuns: 0,
      generation: 0,
      idleSince: new Date(1_000).toISOString(),
      safeToRestart: true,
    });
  });

  it("counts a run from its first read until it finishes", async () => {
    let clock = 1_000;
    const changes: number[] = [];
    const tracker = createActivityTracker({ now: () => clock, onChange: () => changes.push(clock) });
    const runtime = tracker.track(fakeRuntime(["a", "b"]));
    const stream = runtime.run({} as never)[Symbol.asyncIterator]();
    expect(tracker.snapshot().activeRuns).toBe(0);
    await stream.next();
    expect(tracker.snapshot()).toMatchObject({ activeRuns: 1, idleSince: null, safeToRestart: false });
    await stream.next();
    clock = 5_000;
    await stream.next();
    expect(tracker.snapshot()).toMatchObject({
      activeRuns: 0,
      idleSince: new Date(5_000).toISOString(),
      safeToRestart: true,
    });
    expect(changes).toHaveLength(2);
  });

  it("raises the generation on every start and finish", async () => {
    const tracker = createActivityTracker();
    const runtime = tracker.track(fakeRuntime(["a"]));
    const before = tracker.snapshot().generation;
    for await (const _ of runtime.run({} as never)) void _;
    expect(tracker.snapshot().generation).toBe(before + 2);
  });

  it("releases a run the consumer abandons early", async () => {
    const tracker = createActivityTracker();
    const runtime = tracker.track(fakeRuntime(["a", "b", "c"]));
    for await (const _ of runtime.run({} as never)) {
      void _;
      break;
    }
    expect(tracker.snapshot()).toMatchObject({ activeRuns: 0, safeToRestart: true });
  });

  it("releases a run whose stream throws", async () => {
    const tracker = createActivityTracker();
    const failing: AgentRuntime = {
      describe: () => ({ id: "x", capabilities: {} }) as never,
      // eslint-disable-next-line require-yield
      async *run() {
        throw new Error("boom");
      },
      abort: async () => undefined,
    };
    await expect(async () => {
      for await (const _ of tracker.track(failing).run({} as never)) void _;
    }).rejects.toThrow("boom");
    expect(tracker.snapshot().activeRuns).toBe(0);
  });

  it("stays busy while any of several concurrent runs is active", async () => {
    const tracker = createActivityTracker();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const runtime = tracker.track(fakeRuntime(["a"], gate));
    const first = runtime.run({} as never)[Symbol.asyncIterator]();
    const second = runtime.run({} as never)[Symbol.asyncIterator]();
    const pending = [first.next(), second.next()];
    await Promise.resolve();
    expect(tracker.snapshot().activeRuns).toBe(2);
    release();
    await Promise.all(pending);
    await Promise.all([first.next(), second.next()]);
    expect(tracker.snapshot()).toMatchObject({ activeRuns: 0, safeToRestart: true });
  });

  it("keeps the wrapped runtime's other methods working", async () => {
    const tracker = createActivityTracker();
    const runtime = tracker.track(fakeRuntime([]));
    await expect(runtime.abort("run-1")).resolves.toBeUndefined();
    expect(runtime.describe()).toMatchObject({ id: "fake" });
  });
});
