import type { JobPublisher, SandboxProvider } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import { PC_AWAY_WAIT_MS } from "@mycellios/core";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopUnreachableError } from "./computer-errors.js";
import {
  ANY_PC,
  cancelPcWaitingRoutineRuns,
  checkPcAway,
  createPcWaitReconciler,
  parkPcAwayRun,
  PC_WAIT_CHECK_MS,
  pcWaitInstruction,
  releasePcWaitingRuns,
  waitsForPc,
} from "./pc-away.js";

const db = vi.hoisted(() => ({
  appendEventInTransaction: vi.fn(async () => ({ seq: 9 })),
}));
vi.mock("@mycellios/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/db")>()),
  ...db,
}));
const expiry = vi.hoisted(() => ({
  expireWaitingForPcRuns: vi.fn(async () => undefined),
  skipWaitingForPcRun: vi.fn(async (_deps: unknown, _run: unknown) => true),
}));
vi.mock("./stuck-work.js", () => expiry);

const now = new Date("2026-12-05T10:00:00.000Z");
const lease = { workerId: "worker-1", fence: 3 };
const desktop = { kind: "desktop", scope: "dedicated" };

function run(overrides: Partial<Parameters<typeof waitsForPc>[0]["run"]> = {}) {
  return {
    id: "run-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    threadId: "thread-1",
    trigger: "routine",
    clientNonce: "routine-timer:routine-1:2026-12-05T09:00:00.000Z",
    startedAt: null,
    checkpoint: null,
    cloudComputerId: null,
    waitingForDevice: null,
    waitingSince: null,
    ...overrides,
  };
}

function input(overrides: Partial<Parameters<typeof waitsForPc>[0]> = {}) {
  return {
    run: run(),
    routine: { isolatedBrowser: false, whenPcAway: null },
    computer: desktop,
    agentEngine: "codex",
    resuming: false,
    ...overrides,
  };
}

function fixture(home: string | null = "home-key") {
  const updateMany = vi.fn(async (_args: Prisma.RunUpdateManyArgs) => ({ count: 1 }));
  const findMany = vi.fn(async (_args: Prisma.RunFindManyArgs): Promise<Array<{ id: string }>> => []);
  const parkedAt = new Date(now.getTime() + 5);
  const findUnique = vi.fn(async () => ({ status: "queued", updatedAt: parkedAt, waitingForDevice: home ?? ANY_PC }));
  const queryRaw = vi.fn(async (): Promise<unknown[]> => []);
  const prisma = {
    run: { updateMany, findMany, findUnique },
    desktopBotDevice: { findUnique: vi.fn(async () => (home ? { deviceKey: home } : null)) },
    $queryRaw: queryRaw,
  } as unknown as PrismaClient;
  const enqueue = vi.fn(async () => undefined);
  const jobs: JobPublisher = { enqueue, cancel: async () => undefined, close: async () => undefined };
  const hostPresence = vi.fn(async (_context?: { botId?: string }) => "offline" as "connected" | "unresolved" | "offline");
  const sandbox = { hostPresence } as unknown as SandboxProvider;
  return { prisma, jobs, sandbox, updateMany, findMany, findUnique, parkedAt, queryRaw, enqueue, hostPresence };
}

beforeEach(() => {
  db.appendEventInTransaction.mockClear();
  expiry.expireWaitingForPcRuns.mockClear();
  expiry.skipWaitingForPcRun.mockClear();
});

describe("waitsForPc", () => {
  it("holds fresh unattended turns of a This PC Mico", () => {
    for (const trigger of ["routine", "webhook", "bot_message", "delegated_task", "task_return", "agent_task", "task_report"])
      expect(waitsForPc(input({ run: run({ trigger, clientNonce: null }) })), trigger).toBe(true);
  });

  it("never holds the person's own turns, tests, resumes or other computers", () => {
    expect(waitsForPc(input({ run: run({ trigger: "user", clientNonce: null }) }))).toBe(false);
    expect(waitsForPc(input({ run: run({ clientNonce: "routine-test:run:1" }) }))).toBe(false);
    expect(waitsForPc(input({ resuming: true }))).toBe(false);
    expect(waitsForPc(input({ run: run({ startedAt: now }) }))).toBe(false);
    expect(waitsForPc(input({ run: run({ checkpoint: "saved" }) }))).toBe(false);
    expect(waitsForPc(input({ run: run({ cloudComputerId: "cloud-1" }) }))).toBe(false);
    expect(waitsForPc(input({ computer: { kind: "desktop", scope: "shared" } }))).toBe(false);
    expect(waitsForPc(input({ computer: { kind: "docker", scope: "dedicated" } }))).toBe(false);
    expect(waitsForPc(input({ computer: null }))).toBe(false);
    // A separate-browser routine runs in its own server workspace.
    expect(waitsForPc(input({ routine: { isolatedBrowser: true } }))).toBe(false);
  });
});

describe("checkPcAway", () => {
  it("parks a fresh routine run while its home PC is away, before any attempt", async () => {
    const { prisma, jobs, sandbox, updateMany } = fixture();
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now })).resolves.toEqual({ action: "parked" });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3, startedAt: null },
      data: {
        status: "queued",
        leaseOwner: null,
        leaseExpiresAt: null,
        error: null,
        waitingForDevice: "home-key",
        waitingSince: now,
        wakeAt: new Date(now.getTime() + PC_AWAY_WAIT_MS),
      },
    });
  });

  it("parks the same way when another of the owner's PCs is online", async () => {
    const { prisma, jobs, sandbox, hostPresence, updateMany } = fixture();
    hostPresence.mockResolvedValue("unresolved");
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now })).resolves.toEqual({ action: "parked" });
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ waitingForDevice: "home-key" });
  });

  it("waits for any PC when the Mico has no saved home", async () => {
    const { prisma, jobs, sandbox, updateMany } = fixture(null);
    await checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now });
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ waitingForDevice: ANY_PC });
  });

  it("runs when the PC answers and starts the rest of the work that waited for it", async () => {
    const { prisma, jobs, sandbox, hostPresence, updateMany, findMany, enqueue } = fixture();
    hostPresence.mockResolvedValue("connected");
    findMany.mockResolvedValue([{ id: "run-2" }]);
    const waiting = input({ run: run({ waitingForDevice: "home-key", waitingSince: new Date(now.getTime() - 3_600_000) }) });
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...waiting, lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 },
      data: { waitingForDevice: null },
    });
    expect(findMany.mock.calls[0]![0].where).toMatchObject({
      spaceId: "space-1",
      userId: "user-1",
      status: "queued",
      waitingForDevice: { in: ["home-key", ANY_PC] },
      id: { not: "run-1" },
    });
    expect(enqueue).toHaveBeenCalledWith(runContinueJob("run-2"));
  });

  it("answers with the backup model only when the routine chose it for a native engine", async () => {
    const backup = { routine: { isolatedBrowser: false, whenPcAway: "backup" } };
    const native = fixture();
    await expect(checkPcAway(native, { ...input(backup), lease, now })).resolves.toEqual({ action: "backup" });
    expect(native.updateMany).not.toHaveBeenCalled();
    const pi = fixture();
    await expect(checkPcAway(pi, { ...input({ ...backup, agentEngine: "pi" }), lease, now })).resolves.toEqual({ action: "parked" });
    // A signed event of the routine follows its choice too; a Mico message never does.
    const event = fixture();
    await expect(checkPcAway(event, { ...input({ ...backup, run: run({ trigger: "webhook", clientNonce: null }) }), lease, now }))
      .resolves.toEqual({ action: "backup" });
    const message = fixture();
    await expect(checkPcAway(message, { ...input({ ...backup, run: run({ trigger: "bot_message", clientNonce: null }) }), lease, now }))
      .resolves.toEqual({ action: "parked" });
  });

  it("skips the time when the routine chose to, through the fenced expiry and without a chat line", async () => {
    const skip = { routine: { isolatedBrowser: false, whenPcAway: "skip" } };
    const { prisma, jobs, sandbox, updateMany, findUnique, parkedAt } = fixture();
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(skip), lease, now })).resolves.toEqual({ action: "skipped" });
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: "queued", waitingForDevice: "home-key" });
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(expiry.skipWaitingForPcRun).toHaveBeenCalledWith(
      expect.objectContaining({ prisma, jobs, now }),
      { id: "run-1", threadId: "thread-1", updatedAt: parkedAt },
    );
  });

  it("leaves a skipped run to the claim that took it again", async () => {
    const skip = { routine: { isolatedBrowser: false, whenPcAway: "skip" } };
    const claimed = fixture();
    claimed.findUnique.mockResolvedValue({ status: "leased", updatedAt: now, waitingForDevice: "home-key" });
    await expect(checkPcAway(claimed, { ...input(skip), lease, now })).resolves.toEqual({ action: "skipped" });
    expect(expiry.skipWaitingForPcRun).not.toHaveBeenCalled();
    const lost = fixture();
    lost.updateMany.mockResolvedValue({ count: 0 });
    await expect(checkPcAway(lost, { ...input(skip), lease, now })).resolves.toEqual({ action: "skipped" });
    expect(lost.findUnique).not.toHaveBeenCalled();
    expect(expiry.skipWaitingForPcRun).not.toHaveBeenCalled();
  });

  it("runs a skipping routine as usual while its PC is here", async () => {
    const skip = { routine: { isolatedBrowser: false, whenPcAway: "skip" } };
    const { prisma, jobs, sandbox, hostPresence } = fixture();
    hostPresence.mockResolvedValue("connected");
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(skip), lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(expiry.skipWaitingForPcRun).not.toHaveBeenCalled();
  });

  it("leaves turns alone without a presence probe or when they do not wait", async () => {
    const { prisma, jobs, updateMany } = fixture();
    const sandbox = {} as SandboxProvider;
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now })).resolves.toEqual({ action: "run" });
    const person = fixture();
    await expect(checkPcAway(person, { ...input({ run: run({ trigger: "user" }) }), lease, now })).resolves.toEqual({ action: "run" });
    expect(person.hostPresence).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("never takes an unanswered probe for an away PC", async () => {
    const { prisma, jobs, sandbox, hostPresence, updateMany } = fixture();
    hostPresence.mockRejectedValue(new DesktopUnreachableError());
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now })).rejects.toBeInstanceOf(DesktopUnreachableError);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("parkPcAwayRun", () => {
  it("keeps the first wait's start and comes back for the expiry once the week is over", async () => {
    const { prisma, updateMany } = fixture();
    const since = new Date(now.getTime() - PC_AWAY_WAIT_MS - 60_000);
    await expect(parkPcAwayRun(prisma, { id: "run-1", trigger: "routine", waitingForDevice: "home-key", waitingSince: since }, lease, "home-key", now)).resolves.toBe(true);
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({
      waitingSince: since,
      wakeAt: new Date(now.getTime() + 10 * 60_000),
    });
  });

  it("reports a run claimed again since as not parked", async () => {
    const { prisma, updateMany } = fixture();
    updateMany.mockResolvedValue({ count: 0 });
    await expect(parkPcAwayRun(prisma, { id: "run-1", trigger: "routine", waitingForDevice: null, waitingSince: null }, lease, "home-key", now)).resolves.toBe(false);
  });
});

describe("releasePcWaitingRuns", () => {
  it("starts the runs that wait for a returned PC after it settles, and only those still parked", async () => {
    const { prisma, jobs, findMany, updateMany, enqueue } = fixture();
    findMany.mockResolvedValue([{ id: "run-1" }, { id: "run-2" }]);
    const availableAt = new Date(now.getTime() + 90_000);
    await expect(releasePcWaitingRuns({ prisma, jobs }, { spaceId: "space-1", userId: "user-1", devices: ["home-key", ANY_PC], availableAt })).resolves.toBe(2);
    const waiting = {
      spaceId: "space-1",
      userId: "user-1",
      status: "queued",
      waitingForDevice: { in: ["home-key", ANY_PC] },
      wakeAt: { gt: availableAt },
    };
    expect(findMany.mock.calls[0]![0].where).toEqual(waiting);
    // A claim never takes a run before its wakeAt, so the release moves it to the start time.
    expect(updateMany).toHaveBeenCalledWith({
      where: { ...waiting, id: { in: ["run-1", "run-2"] } },
      data: { wakeAt: availableAt },
    });
    expect(enqueue).toHaveBeenCalledWith({ ...runContinueJob("run-1"), availableAt });
    expect(enqueue).toHaveBeenCalledWith({ ...runContinueJob("run-2"), availableAt });
  });

  it("starts them at once without a settle time, and writes nothing when nothing waits", async () => {
    const { prisma, jobs, findMany, updateMany, enqueue } = fixture();
    await expect(releasePcWaitingRuns({ prisma, jobs }, { spaceId: "space-1", userId: "user-1", devices: ["home-key"] })).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
    findMany.mockResolvedValue([{ id: "run-1" }]);
    vi.useFakeTimers({ now });
    try {
      await releasePcWaitingRuns({ prisma, jobs }, { spaceId: "space-1", userId: "user-1", devices: ["home-key"] });
    } finally {
      vi.useRealTimers();
    }
    expect(updateMany.mock.calls[0]![0].data).toEqual({ wakeAt: now });
    expect(enqueue).toHaveBeenCalledWith(runContinueJob("run-1"));
  });

  it("starts a moved Mico's waiting runs whatever PC they waited for", async () => {
    const { prisma, jobs, findMany } = fixture();
    await releasePcWaitingRuns({ prisma, jobs }, { spaceId: "space-1", userId: "user-1", botId: "bot-1" });
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ waitingForDevice: { not: null }, botId: "bot-1" });
  });
});

describe("createPcWaitReconciler", () => {
  it("checks at most every few minutes and releases only PCs that answer", async () => {
    const { prisma, jobs, sandbox, hostPresence, queryRaw, findMany, enqueue } = fixture();
    queryRaw.mockResolvedValue([
      { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1", waitingForDevice: "home-key" },
      { id: "run-2", spaceId: "space-1", userId: "user-1", botId: "bot-2", waitingForDevice: "laptop-key" },
    ]);
    hostPresence.mockImplementation(async (context?: { botId?: string }) => (context?.botId === "bot-1" ? "connected" : "offline"));
    findMany.mockResolvedValue([{ id: "run-1" }]);
    let clock = now.getTime();
    const reconcile = createPcWaitReconciler({ prisma, jobs, sandbox, now: () => clock });
    await reconcile();
    expect(expiry.expireWaitingForPcRuns).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ waitingForDevice: { in: ["home-key"] } });
    expect(enqueue).toHaveBeenCalledWith(runContinueJob("run-1"));
    clock += PC_WAIT_CHECK_MS - 1;
    await reconcile();
    expect(expiry.expireWaitingForPcRuns).toHaveBeenCalledTimes(1);
    clock += 1;
    await reconcile();
    expect(expiry.expireWaitingForPcRuns).toHaveBeenCalledTimes(2);
  });

  it("hands what still waits to the notice sweep, whose failure never fails the pass", async () => {
    const { prisma, jobs } = fixture();
    const notices = vi.fn(async (_now: Date) => { throw new Error("push offline"); });
    await expect(createPcWaitReconciler({ prisma, jobs, notices, now: () => now.getTime() })()).resolves.toBeUndefined();
    expect(expiry.expireWaitingForPcRuns).toHaveBeenCalledTimes(1);
    expect(notices).toHaveBeenCalledWith(now);
  });

  it("only expires without a presence probe", async () => {
    const { prisma, jobs, queryRaw } = fixture();
    await createPcWaitReconciler({ prisma, jobs, now: () => now.getTime() })();
    expect(expiry.expireWaitingForPcRuns).toHaveBeenCalledTimes(1);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});

describe("cancelPcWaitingRoutineRuns", () => {
  it("cancels a paused routine's waiting runs and leaves claimed ones alone", async () => {
    const updateMany = vi.fn(async (args: { where: { id: string } }) => ({ count: args.where.id === "run-2" ? 0 : 1 }));
    const taskUpdate = vi.fn(async () => ({ count: 1 }));
    const findMany = vi.fn(async () => [
      { id: "run-1", taskId: "task-1", threadId: "thread-1", botId: "bot-1", leaseFence: 2, waitingForDevice: "home" },
      { id: "run-2", taskId: "task-2", threadId: "thread-1", botId: "bot-1", leaseFence: 4, waitingForDevice: "home" },
      // Waits for a usage limit to reset (routine-limit.ts).
      { id: "run-3", taskId: "task-3", threadId: "thread-1", botId: "bot-1", leaseFence: 1, waitingForDevice: null },
    ]);
    const tx = {
      run: { findMany, updateMany },
      task: { updateMany: taskUpdate },
    } as unknown as Prisma.TransactionClient;
    await expect(cancelPcWaitingRoutineRuns(tx, { id: "routine-1", spaceId: "space-1" }, "routine_paused"))
      .resolves.toEqual([{ threadId: "thread-1", seq: 9 }, { threadId: "thread-1", seq: 9 }]);
    const waitingWork = {
      OR: [{ waitingForDevice: { not: null } }, { limitResetAt: { not: null }, wakeAt: { not: null } }],
    };
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { routineId: "routine-1", spaceId: "space-1", status: "queued", ...waitingWork },
    }));
    expect(updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "run-1", status: "queued", ...waitingWork, leaseFence: 2 },
      data: { status: "cancelled", wakeAt: null, waitingForDevice: null, leaseFence: { increment: 1 } },
    });
    expect(taskUpdate).toHaveBeenCalledTimes(2);
    expect(db.appendEventInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
      type: "run.cancelled",
      runId: "run-1",
      payload: { reason: "pc_away_routine_paused" },
    }));
    expect(db.appendEventInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
      type: "run.cancelled",
      runId: "run-3",
      payload: { reason: "usage_limit_routine_paused" },
    }));
  });
});

describe("pcWaitInstruction", () => {
  it("tells the Mico how long the turn waited, from a quarter of an hour on", () => {
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(pcWaitInstruction(null, now)).toBeUndefined();
    expect(pcWaitInstruction(ago(10), now)).toBeUndefined();
    expect(pcWaitInstruction(ago(40), now)).toContain("waited 40 minutes");
    expect(pcWaitInstruction(ago(7 * 60), now)).toContain("waited 7 hours");
    expect(pcWaitInstruction(ago(3 * 24 * 60), now)).toContain("waited 3 days");
  });
});
