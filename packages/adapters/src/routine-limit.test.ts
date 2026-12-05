import type { JobPublisher } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_QUOTA_WINDOW_MS } from "./provider-quota-wake.js";
import { routineLimitChoice, settleRoutineAtLimit } from "./routine-limit.js";

const expiry = vi.hoisted(() => ({
  skipRoutineRunAtLimit: vi.fn(async (_deps: unknown, _run: unknown) => true),
}));
vi.mock("./stuck-work.js", () => expiry);

const now = new Date("2026-12-05T10:00:00.000Z");
const resetAt = now.getTime() + 3 * 60 * 60_000;
const lease = { workerId: "worker-1", fence: 4 };
const timerRun = {
  trigger: "routine",
  routineId: "routine-1",
  clientNonce: "routine-timer:routine-1:2026-12-05T09:00:00.000Z",
};

function fixture() {
  const updateMany = vi.fn(async (_args: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({ count: 1 }));
  const attemptUpdate = vi.fn(async (_args: unknown) => ({}));
  const findUnique = vi.fn(async (_args: unknown) => ({ status: "queued", updatedAt: now }) as { status: string; updatedAt: Date } | null);
  const tx = { run: { updateMany }, attempt: { update: attemptUpdate } };
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    run: { findUnique },
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async (_job: unknown) => undefined);
  const jobs = { enqueue } as unknown as JobPublisher;
  return { prisma, jobs, updateMany, attemptUpdate, findUnique, enqueue };
}

function settle(
  deps: ReturnType<typeof fixture>,
  overrides: Partial<Parameters<typeof settleRoutineAtLimit>[1]> = {},
) {
  return settleRoutineAtLimit(
    { prisma: deps.prisma, jobs: deps.jobs },
    {
      run: { id: "run-1", threadId: "thread-1", trigger: "routine" },
      choice: "wait",
      resetAt,
      attemptId: "attempt-1",
      lease,
      now,
      ...overrides,
    },
  );
}

beforeEach(() => {
  expiry.skipRoutineRunAtLimit.mockReset();
  expiry.skipRoutineRunAtLimit.mockResolvedValue(true);
});

describe("routineLimitChoice", () => {
  it("waits by default and skips only when the routine says so", () => {
    expect(routineLimitChoice(timerRun, { whenLimitReached: null })).toBe("wait");
    expect(routineLimitChoice(timerRun, { whenLimitReached: "something-newer" })).toBe("wait");
    expect(routineLimitChoice(timerRun, { whenLimitReached: "skip" })).toBe("skip");
    expect(routineLimitChoice({ ...timerRun, trigger: "webhook", clientNonce: "routine-event:x" }, { whenLimitReached: "skip" })).toBe("skip");
  });

  it("leaves Test and Run, turns without a routine and other triggers to fail as before", () => {
    expect(routineLimitChoice({ ...timerRun, clientNonce: "routine-test:abc" }, { whenLimitReached: "skip" })).toBeUndefined();
    expect(routineLimitChoice({ ...timerRun, routineId: null }, { whenLimitReached: null })).toBeUndefined();
    expect(routineLimitChoice(timerRun, null)).toBeUndefined();
    expect(routineLimitChoice({ ...timerRun, trigger: "user" }, { whenLimitReached: null })).toBeUndefined();
  });
});

describe("settleRoutineAtLimit", () => {
  it("puts a run that produced nothing back in the queue until just after the reset, once", async () => {
    const deps = fixture();
    await expect(settle(deps)).resolves.toBe("waiting");
    const call = deps.updateMany.mock.calls[0]![0];
    expect(call.where).toMatchObject({
      id: "run-1",
      status: "running",
      leaseOwner: "worker-1",
      leaseFence: 4,
      task: { paused: false },
      firstResponseAt: null,
      effects: { none: {} },
      limitResetAt: null,
    });
    expect(call.data).toEqual({
      status: "queued",
      wakeAt: new Date(resetAt + 60_000),
      leaseOwner: null,
      leaseExpiresAt: null,
      limitResetAt: new Date(resetAt),
    });
    expect(deps.attemptUpdate).toHaveBeenCalledWith({
      where: { id: "attempt-1" },
      data: { status: "interrupted", finishedAt: now },
    });
    expect(deps.enqueue).toHaveBeenCalledWith({ ...runContinueJob("run-1"), availableAt: new Date(resetAt + 60_000) });
    expect(expiry.skipRoutineRunAtLimit).not.toHaveBeenCalled();
  });

  it("skips the time through the stuck-work expiry, without a wake job", async () => {
    const deps = fixture();
    await expect(settle(deps, { choice: "skip" })).resolves.toBe("skipped");
    // A skip may follow an earlier wait: it never asks for limitResetAt to be empty.
    expect(deps.updateMany.mock.calls[0]![0].where).not.toHaveProperty("limitResetAt");
    expect(expiry.skipRoutineRunAtLimit).toHaveBeenCalledWith(
      expect.objectContaining({ now }),
      { id: "run-1", threadId: "thread-1", updatedAt: now },
    );
    expect(deps.enqueue).not.toHaveBeenCalled();
  });

  it("lets a skip that could not be cancelled wait for the reset instead of failing", async () => {
    const deps = fixture();
    expiry.skipRoutineRunAtLimit.mockResolvedValue(false);
    await expect(settle(deps, { choice: "skip" })).resolves.toBe("skipped");
    expect(deps.enqueue).toHaveBeenCalledWith({ ...runContinueJob("run-1"), availableAt: new Date(resetAt + 60_000) });
  });

  it("refuses resets in the past or beyond the longest window, without touching the run", async () => {
    const deps = fixture();
    await expect(settle(deps, { resetAt: now.getTime() })).resolves.toBeUndefined();
    await expect(settle(deps, { resetAt: now.getTime() + MAX_QUOTA_WINDOW_MS + 1 })).resolves.toBeUndefined();
    await expect(settle(deps, { resetAt: Number.NaN })).resolves.toBeUndefined();
    expect(deps.updateMany).not.toHaveBeenCalled();
  });

  it("leaves a run whose lease moved, that already answered or that already waited to fail as before", async () => {
    const deps = fixture();
    deps.updateMany.mockResolvedValue({ count: 0 });
    await expect(settle(deps)).resolves.toBeUndefined();
    expect(deps.attemptUpdate).not.toHaveBeenCalled();
    expect(deps.enqueue).not.toHaveBeenCalled();
  });
});
