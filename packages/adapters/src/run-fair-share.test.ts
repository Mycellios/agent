import type { BackgroundJobHandlers } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "./realtime.js";
import { RunExecutionHost, runAdmissionReserveBytes } from "./run-execution.js";
import { accountRunShare, DEFAULT_ACCOUNT_RUN_SHARE, fairDispatchOrder } from "./run-fair-share.js";
import { RunWorkerHost } from "./run-wakeup.js";

const row = (id: string, userId: string, status = "queued") => ({ id, userId, status });
const ids = (rows: { id: string }[]) => rows.map((entry) => entry.id);

describe("accountRunShare", () => {
  it("defaults to a share of eight live turns, accepts zero to turn it off and ignores nonsense", () => {
    expect(accountRunShare({})).toBe(DEFAULT_ACCOUNT_RUN_SHARE);
    expect(DEFAULT_ACCOUNT_RUN_SHARE).toBe(8);
    expect(accountRunShare({ MYCELLIOS_ACCOUNT_RUN_SHARE: "3" })).toBe(3);
    expect(accountRunShare({ MYCELLIOS_ACCOUNT_RUN_SHARE: "0" })).toBe(0);
    for (const value of ["-1", "2.5", "many"])
      expect(accountRunShare({ MYCELLIOS_ACCOUNT_RUN_SHARE: value })).toBe(DEFAULT_ACCOUNT_RUN_SHARE);
  });
});

describe("fairDispatchOrder", () => {
  it("interleaves accounts so one backlog does not go first in full", () => {
    const rows = [row("a1", "a"), row("a2", "a"), row("a3", "a"), row("b1", "b"), row("c1", "c"), row("b2", "b")];
    expect(ids(fairDispatchOrder(rows, new Map(), 8).rows)).toEqual(["a1", "b1", "c1", "a2", "b2", "a3"]);
  });

  it("defers new turns of an account at its share while another account waits", () => {
    const rows = [row("a1", "a"), row("a2", "a"), row("b1", "b")];
    const fair = fairDispatchOrder(rows, new Map([["a", 1]]), 2);
    expect(ids(fair.rows)).toEqual(["a1", "b1"]);
    expect(fair.deferred).toBe(1);
    // Without a hold (capacity to spare) the account at its share only goes last.
    const ordered = fairDispatchOrder(rows, new Map([["a", 1]]), 2, false);
    expect(ids(ordered.rows)).toEqual(["a1", "b1", "a2"]);
    expect(ordered.deferred).toBe(0);
  });

  it("never defers a resumption, and lets accounts use idle capacity when nobody else waits", () => {
    const resumed = fairDispatchOrder([row("a1", "a", "running"), row("b1", "b")], new Map([["a", 5]]), 2);
    expect(ids(resumed.rows)).toEqual(["a1", "b1"]);
    // Only one account in the batch: its whole backlog dispatches as before.
    expect(ids(fairDispatchOrder([row("a1", "a"), row("a2", "a")], new Map([["a", 9]]), 2).rows)).toEqual(["a1", "a2"]);
    // Every waiting account is over its share: nobody is waiting for that capacity.
    const all = fairDispatchOrder([row("a1", "a"), row("b1", "b")], new Map([["a", 3], ["b", 3]]), 2);
    expect(ids(all.rows)).toEqual(["a1", "b1"]);
    expect(all.deferred).toBe(0);
    // Off: the plain oldest-first order.
    expect(ids(fairDispatchOrder([row("a1", "a"), row("a2", "a"), row("b1", "b")], new Map(), 0).rows)).toEqual(["a1", "a2", "b1"]);
  });
});

describe("RunWorkerHost fairness", () => {
  function fixture() {
    const queued = [row("a1", "busy"), row("a2", "busy"), row("b1", "quiet")].map((entry, index) => ({
      ...entry, createdAt: new Date(index), botId: `bot-${entry.id}`, threadId: `thread-${entry.id}`,
      thread: { projectKey: null, taskBotId: null }, bot: { computerId: "computer", agentEngine: "pi" },
    }));
    const done = new Set<string>();
    const groupBy = vi.fn(async () => [{ userId: "busy", _count: { _all: 2 } }]);
    const prisma = {
      run: {
        findMany: vi.fn(async ({ where }: { where: { trigger: { in?: string[] } } }) =>
          where.trigger.in ? [] : queued.filter((entry) => !done.has(entry.id))),
        updateMany: vi.fn(async () => ({ count: 0 })),
        groupBy,
      },
      $queryRaw: vi.fn(async () => [{ delayedRuns: 0, oldestDueAt: null }]),
      computerExecutionLease: { findMany: vi.fn(async () => []) },
    } as unknown as PrismaClient;
    const realtime = new InMemoryRealtimeFanout();
    const host = new RunWorkerHost(prisma, realtime, { intervalMs: 60_000, accountShare: 2 });
    const entered: string[] = [];
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    const start = () => host.start({
      "run.continue": async ({ runId }) => {
        entered.push(runId);
        done.add(runId);
      },
    } as BackgroundJobHandlers);
    return { host, realtime, entered, sink, groupBy, start };
  }
  const holds = (sink: ReturnType<typeof createTestSink>) =>
    sink.events.filter((event) => event.message === "run.fair_share_hold");

  afterEach(() => {
    vi.restoreAllMocks();
    installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
  });

  it("offers the quiet account's turn before the busy backlog and holds nothing with capacity to spare", async () => {
    const f = fixture();
    try {
      await f.start();
      await vi.waitFor(() => expect(f.entered).toEqual(["b1", "a1", "a2"]));
      expect(f.groupBy).toHaveBeenCalledWith(expect.objectContaining({
        by: ["userId"],
        where: expect.objectContaining({ userId: { in: ["busy", "quiet"] }, status: { in: ["leased", "running"] } }),
      }));
      expect(holds(f.sink)).toEqual([]);
    } finally {
      await f.host.stop();
    }
  });

  it("holds the busy account's new turns while capacity is short and another account waits", async () => {
    vi.spyOn(RunExecutionHost.prototype, "underPressure", "get").mockReturnValue(true);
    const f = fixture();
    try {
      await f.start();
      await vi.waitFor(() => expect(f.entered).toEqual(["b1"]));
      expect(holds(f.sink)).toHaveLength(1);
      expect(holds(f.sink)[0]).toMatchObject({
        "queue.lane": "interactive", "queue.deferred_runs": 2, "queue.contending_accounts": 2, "queue.account_share": 2,
      });
      // With nobody else waiting, the next scan gives the busy account the capacity.
      await f.realtime.publish("runs:ready", "");
      await vi.waitFor(() => expect(f.entered).toEqual(["b1", "a1", "a2"]));
      await vi.waitFor(() =>
        expect(f.sink.events.some((event) => event.message === "run.fair_share_released")).toBe(true));
      expect(holds(f.sink)).toHaveLength(1);
    } finally {
      await f.host.stop();
    }
  });
});

describe("runAdmissionReserveBytes", () => {
  it("keeps the attachment buffer unless the operator raises the free-memory floor", () => {
    const attachmentBuffer = 40 * 1024 ** 2;
    expect(runAdmissionReserveBytes({})).toBe(attachmentBuffer);
    expect(runAdmissionReserveBytes({ MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB: "768" })).toBe(768 * 1024 ** 2);
    expect(runAdmissionReserveBytes({ MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB: "1" })).toBe(attachmentBuffer);
    expect(runAdmissionReserveBytes({ MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB: "lots" })).toBe(attachmentBuffer);
  });
});
