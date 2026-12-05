import { ROUTINE_PC_WAITING_EVENT_LIMIT } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "./client.js";
import { claimRoutineEvent, listRoutineIgnoredEvents } from "./routine-events.js";

const now = new Date("2026-12-05T10:00:00.000Z");
const keyDigest = "a".repeat(64);

function fixture(waiting: number) {
  const create = vi.fn(async (_args: { data: Record<string, unknown> }) => ({ id: "receipt-1" }));
  const waitingRuns = vi.fn(async (args: { take: number }) =>
    Array.from({ length: Math.min(waiting, args.take) }, (_, index) => ({ id: `run-${index}` })));
  const tx = {
    $queryRaw: vi.fn(async () => []),
    routine: {
      findFirst: vi.fn(async () => ({
        id: "routine-1",
        botId: "bot-1",
        spaceId: "space-1",
        userId: "user-1",
        name: "Invoices",
        prompt: "Check the invoice",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        active: true,
        webhookEventType: null,
        webhookFilters: null,
        webhookSecrets: [{ spaceId: "space-1", userId: "user-1" }],
      })),
    },
    routineEventReceipt: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create,
    },
    run: { findMany: waitingRuns },
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;
  return { prisma, create, waitingRuns };
}

const event = { routineId: "routine-1", secretId: "secret-1", keyDigest, payload: { type: "invoice.paid" }, now };

describe("claimRoutineEvent", () => {
  it("records an event as skipped once the routine has its limit of runs waiting for its away PC", async () => {
    const { prisma, create, waitingRuns } = fixture(ROUTINE_PC_WAITING_EVENT_LIMIT);
    await expect(claimRoutineEvent(prisma, event)).resolves.toEqual({
      kind: "ignored",
      receiptId: "receipt-1",
      reason: "pc_away",
    });
    expect(waitingRuns).toHaveBeenCalledWith({
      where: { routineId: "routine-1", status: "queued", waitingForDevice: { not: null } },
      select: { id: true },
      take: ROUTINE_PC_WAITING_EVENT_LIMIT,
    });
    expect(create.mock.calls[0]![0].data).toMatchObject({ result: "ignored", reason: "pc_away", test: false });
  });

  it("delivers below the limit, and a test event whatever waits", async () => {
    const below = fixture(ROUTINE_PC_WAITING_EVENT_LIMIT - 1);
    await expect(claimRoutineEvent(below.prisma, event)).resolves.toMatchObject({ kind: "deliver" });
    expect(below.create.mock.calls[0]![0].data).toMatchObject({ result: "queued", reason: null });
    const test = fixture(ROUTINE_PC_WAITING_EVENT_LIMIT);
    await expect(claimRoutineEvent(test.prisma, { ...event, test: true })).resolves.toMatchObject({ kind: "deliver" });
    expect(test.waitingRuns).not.toHaveBeenCalled();
  });
});

describe("listRoutineIgnoredEvents", () => {
  it("shows events skipped while the PC was away with their own reason", async () => {
    const findMany = vi.fn(async () => [
      { id: "r-1", createdAt: now, result: "ignored", reason: "pc_away" },
      { id: "r-2", createdAt: now, result: "ignored", reason: "event_type" },
      { id: "r-3", createdAt: now, result: "ignored", reason: null },
      { id: "r-4", createdAt: now, result: "paused", reason: null },
    ]);
    const prisma = { routineEventReceipt: { findMany } } as unknown as PrismaClient;
    const events = await listRoutineIgnoredEvents(prisma, { spaceId: "space-1", userId: "user-1", routineId: "routine-1" }, now);
    expect(events.map((row) => row.reason)).toEqual(["pc_away", "event_type", "filter", "paused"]);
  });
});
