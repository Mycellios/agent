import type { Prisma } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { findPendingRoutineTick, foldIntoLimitWait, foldIntoPcPause, routineTimerNonce } from "./routine-coalescing.js";

const config = {
  routineId: "routine-1",
  spaceId: "space-1",
  botId: "bot-1",
  userId: "user-1",
  threadId: "thread-1",
  prompt: "check current work",
};
function fixture(
  clientNonce: string | null = routineTimerNonce("routine-1", "2026-01-01T00:00:00Z"),
) {
  const updatedAt = new Date("2026-01-01T00:00:00Z");
  const findMany = vi.fn(async (_args: Prisma.RunFindManyArgs) =>
    clientNonce?.startsWith("routine-timer:routine-1:")
      ? [{ id: "run-1", taskId: "task-1", threadId: config.threadId, leaseFence: 0, updatedAt }]
      : [],
  );
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const tx = {
    run: { findMany, updateMany },
    computerExecutionLease: { findMany: vi.fn(async () => []) },
    computer: { findMany: vi.fn(async () => []) },
  } as unknown as Prisma.TransactionClient;
  return { tx, findMany, updateMany, updatedAt };
}
describe("pending routine timer coalescing", () => {
  it("includes only the former primary target when adopting an isolated routine", async () => {
    const { tx, findMany } = fixture();
    await findPendingRoutineTick(tx, { ...config, legacyPrimaryThreadId: "former-main" });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      threadId: { in: [config.threadId, "former-main"] },
      attempts: { none: {} }, effects: { none: {} },
    }) }));
  });
  it("reuses only pristine matching work and keeps its schedule and timestamps", async () => {
    const { tx, findMany, updateMany, updatedAt } = fixture();
    expect(await findPendingRoutineTick(tx, config)).toEqual({ id: "run-1", taskId: "task-1" });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "queued",
          retryOfRunId: null,
          firstResponseAt: null,
          attempts: { none: {} },
          effects: { none: {} },
          steeringMessages: { none: {} },
          task: { status: "queued", prompt: config.prompt },
          modelPinned: false,
          modelProvider: null,
          modelId: null,
        }),
      }),
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: { ...findMany.mock.calls[0]![0]!.where, id: "run-1", leaseFence: 0 },
      data: { updatedAt },
    });
  });
  it("folds later times into a run that waits for its PC and says so", async () => {
    const { tx, findMany, updatedAt } = fixture();
    findMany.mockResolvedValue([
      { id: "run-1", taskId: "task-1", threadId: config.threadId, leaseFence: 2, updatedAt, waitingForDevice: "home-key" },
    ] as never);
    expect(await findPendingRoutineTick(tx, config)).toEqual({ id: "run-1", taskId: "task-1", waitingForDevice: "home-key" });
  });
  it("preserves manual runs even with no client nonce", async () => {
    const { tx, updateMany } = fixture(null);
    expect(await findPendingRoutineTick(tx, config)).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });
  it("never mistakes an explicitly identified manual test for a timer", async () => {
    const { tx, updateMany } = fixture("manual-test-1");
    expect(await findPendingRoutineTick(tx, config)).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });
  it("does not reuse a run claimed between selection and locking", async () => {
    const { tx, updateMany } = fixture();
    updateMany.mockResolvedValue({ count: 0 });
    expect(await findPendingRoutineTick(tx, config)).toBeNull();
  });
  it("requires the same explicit model pin", async () => {
    const { tx, findMany } = fixture();
    await findPendingRoutineTick(tx, {
      ...config,
      modelProvider: "provider-1",
      modelId: "model-1",
      modelPinned: true,
      thinkingLevel: "high",
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          modelProvider: "provider-1",
          modelId: "model-1",
          modelPinned: true,
          thinkingLevel: "high",
        }),
      }),
    );
  });
  it.each(["computerExecutionLease", "computer"] as const)(
    "preserves a run holding %s ownership",
    async (kind) => {
      const { tx, updateMany } = fixture();
      vi.mocked(tx[kind].findMany).mockResolvedValue([
        { runId: "run-1", controlRunId: "run-1" },
      ] as never);
      expect(await findPendingRoutineTick(tx, config)).toBeNull();
      expect(updateMany).not.toHaveBeenCalled();
    },
  );
});

describe("foldIntoLimitWait and foldIntoPcPause", () => {
  const now = new Date("2026-12-05T10:00:00.000Z");
  function waitingFixture(found: { id: string; leaseFence: number } | null = { id: "run-9", leaseFence: 4 }) {
    const findFirst = vi.fn(async (_args: Prisma.RunFindFirstArgs) => found);
    const updateMany = vi.fn(async (_args: Prisma.RunUpdateManyArgs) => ({ count: 1 }));
    return { tx: { run: { findFirst, updateMany } } as unknown as Prisma.TransactionClient, findFirst, updateMany };
  }
  const shared = {
    routineId: "routine-1",
    clientNonce: { startsWith: "routine-timer:routine-1:" },
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    threadId: "thread-1",
    trigger: "routine",
    status: "queued",
    leaseOwner: null,
    modelPinned: false,
    task: { prompt: "check current work" },
  };

  it("folds a later time into a server turn that paused for its away PC", async () => {
    const { tx, findFirst, updateMany } = waitingFixture();
    await expect(foldIntoPcPause(tx, { ...config, missed: 2, now })).resolves.toEqual({ id: "run-9" });
    const waiting = {
      ...shared,
      serverLoop: true,
      startedAt: { not: null },
      waitingForDevice: { not: null },
      wakeAt: { gt: now },
    };
    expect(findFirst.mock.calls[0]![0].where).toEqual(waiting);
    // Under the fence it read: a claim since then gives this time its own run.
    expect(updateMany).toHaveBeenCalledWith({
      where: { ...waiting, id: "run-9", leaseFence: 4 },
      data: { missedRuns: { increment: 2 }, missedReason: "pc_away" },
    });
  });

  it("keeps the limit wait as it was", async () => {
    const { tx, findFirst, updateMany } = waitingFixture();
    await expect(foldIntoLimitWait(tx, { ...config, missed: 1, now })).resolves.toEqual({ id: "run-9" });
    expect(findFirst.mock.calls[0]![0].where).toEqual({ ...shared, limitResetAt: { not: null }, wakeAt: { gt: now } });
    expect(updateMany.mock.calls[0]![0].data).toEqual({ missedRuns: { increment: 1 }, missedReason: "usage_limit" });
  });

  it("matches only the same model pin, and folds nothing when nothing waits or the run was claimed", async () => {
    const pinned = waitingFixture();
    await foldIntoPcPause(pinned.tx, {
      ...config, modelProvider: "provider-1", modelId: "model-1", modelPinned: true, missed: 1, now,
    });
    expect(pinned.findFirst.mock.calls[0]![0].where).toMatchObject({
      modelPinned: true, modelProvider: "provider-1", modelId: "model-1", thinkingLevel: null,
    });
    const none = waitingFixture(null);
    await expect(foldIntoPcPause(none.tx, { ...config, missed: 1, now })).resolves.toBeNull();
    expect(none.updateMany).not.toHaveBeenCalled();
    const claimed = waitingFixture();
    claimed.updateMany.mockResolvedValue({ count: 0 });
    await expect(foldIntoPcPause(claimed.tx, { ...config, missed: 1, now })).resolves.toBeNull();
  });
});
