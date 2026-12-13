import type { JobPublisher, SandboxProvider } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import { PC_AWAY_WAIT_MS } from "@mycellios/core";
import type { ProductEvent } from "@mycellios/contracts";
import type { AppendEventInput, Prisma, PrismaClient, ThreadEvents } from "@mycellios/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopUnreachableError } from "./computer-errors.js";
import {
  ANY_PC,
  cancelPcWaitingRoutineRuns,
  checkPcAway,
  createPcPresenceCheck,
  createPcWaitReconciler,
  parkPcAwayRun,
  PC_PRESENCE_REUSE_MS,
  PC_WAIT_CHECK_MS,
  pausedForPc,
  pauseForAwayPc,
  pcAwayBackupNotice,
  pcAwayStartInstruction,
  pcDisplayName,
  pcStepWaitInstruction,
  pcWaitInstruction,
  releasePcWaitingRuns,
  waitsForPc,
} from "./pc-away.js";

const db = vi.hoisted(() => ({
  admitParkedWorkRun: vi.fn(async (..._args: unknown[]): Promise<"admitted" | "requeued" | "lost"> => "admitted"),
  appendEventInTransaction: vi.fn(async () => ({ seq: 9 })),
  clearEndedRunState: vi.fn(async (_tx: unknown, _runIds: string[]) => undefined),
  createThreadMessageInTransaction: vi.fn(async (_tx: unknown, _input: { blocks: Array<{ text: string }>; clientNonce: string }) =>
    ({ id: "message-1" })),
  withTransactionRetry: vi.fn(<T>(work: () => Promise<T>) => work()),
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
  Object.assign(prisma, { $transaction: vi.fn(async (work: (tx: PrismaClient) => Promise<unknown>) => work(prisma)) });
  const enqueue = vi.fn(async () => undefined);
  const jobs: JobPublisher = { enqueue, cancel: async () => undefined, close: async () => undefined };
  const hostPresence = vi.fn(async (_context?: { botId?: string }) => "offline" as "connected" | "unresolved" | "offline");
  const sandbox = { hostPresence } as unknown as SandboxProvider;
  return { prisma, jobs, sandbox, updateMany, findMany, findUnique, parkedAt, queryRaw, enqueue, hostPresence };
}

/** A fixture whose chat events are recorded, with the PC's reported name. */
function withEvents<T extends ReturnType<typeof fixture>>(base: T, pcName: string | null) {
  const append = vi.fn(async (_input: AppendEventInput) => ({ seq: 1 }) as unknown as ProductEvent);
  Object.assign(base.prisma, { desktopDevice: { findUnique: vi.fn(async () => (pcName ? { name: pcName } : null)) } });
  return { ...base, events: { append } as unknown as ThreadEvents, append };
}

beforeEach(() => {
  db.admitParkedWorkRun.mockClear();
  db.appendEventInTransaction.mockClear();
  db.clearEndedRunState.mockClear();
  db.createThreadMessageInTransaction.mockClear();
  expiry.expireWaitingForPcRuns.mockClear();
  expiry.skipWaitingForPcRun.mockClear();
});

describe("waitsForPc", () => {
  it("holds fresh unattended turns of a This PC Mico", () => {
    for (const trigger of ["routine", "webhook", "bot_message", "delegated_task", "task_return", "agent_task", "task_report"])
      expect(waitsForPc(input({ run: run({ trigger, clientNonce: null }) })), trigger).toBe(true);
  });

  it("holds the person's own turns too, never tests, resumes, channels or other computers", () => {
    // The person's own turns wait for every engine; a Pi turn the server serves starts there (phase 5).
    for (const trigger of ["user", "reaction", "follow_up"]) {
      expect(waitsForPc(input({ run: run({ trigger, clientNonce: null }) })), trigger).toBe(true);
      expect(waitsForPc(input({ run: run({ trigger, clientNonce: null }), agentEngine: "pi" })), trigger).toBe(true);
      expect(waitsForPc({ ...input({ run: run({ trigger, clientNonce: null }), agentEngine: "pi" }), serverStart: true }), trigger).toBe(true);
    }
    expect(waitsForPc(input({ run: run({ trigger: "messaging", clientNonce: null }) }))).toBe(false);
    expect(waitsForPc({ ...input({ run: run({ trigger: "messaging", clientNonce: null }), agentEngine: "pi" }), serverStart: true })).toBe(false);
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

  it("takes a parked delegated task's reservations again before its first turn leaves the wait", async () => {
    const parked = run({ trigger: "delegated_task", clientNonce: "work-start:task-1:1", waitingForDevice: "home-key",
      waitingSince: new Date(now.getTime() - 3_600_000) });
    // The PC is back and nothing conflicting runs: the admission clears the wait under the work lock.
    const back = fixture();
    back.hostPresence.mockResolvedValue("connected");
    await expect(checkPcAway(back, { ...input({ run: parked }), lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(db.admitParkedWorkRun).toHaveBeenCalledWith(back.prisma, parked, lease, undefined);
    expect(back.updateMany).not.toHaveBeenCalled();
    // Two tasks parked for the same PC: the second finds the first's reservation and goes back to
    // the delegation queue, unstarted. The rest of the PC's work is still released.
    const busy = fixture();
    busy.hostPresence.mockResolvedValue("connected");
    busy.findMany.mockResolvedValue([{ id: "run-2" }]);
    db.admitParkedWorkRun.mockResolvedValueOnce("requeued");
    await expect(checkPcAway(busy, { ...input({ run: parked }), lease, now })).resolves.toEqual({ action: "requeued" });
    expect(busy.enqueue).toHaveBeenCalledWith(runContinueJob("run-2"));
    db.admitParkedWorkRun.mockResolvedValueOnce("lost");
    await expect(checkPcAway(fixture(), { ...input({ run: parked, computer: { kind: "docker", scope: "dedicated" } }), lease, now }))
      .resolves.toEqual({ action: "lost" });
    // A Pi Mico whose model the server serves starts there, through the same admission.
    db.admitParkedWorkRun.mockClear();
    const server = fixture();
    await expect(checkPcAway(server, { ...input({ run: parked, agentEngine: "pi" }), serverStart: true, lease, now }))
      .resolves.toEqual({ action: "server", device: "home-key" });
    expect(db.admitParkedWorkRun).toHaveBeenCalledWith(server.prisma, parked, lease, { serverLoop: true });
    expect(server.updateMany).not.toHaveBeenCalled();
    // Still away: it parks again, holding nothing; other turns never ask for an admission.
    db.admitParkedWorkRun.mockClear();
    await expect(checkPcAway(fixture(), { ...input({ run: parked }), lease, now })).resolves.toEqual({ action: "parked" });
    const fresh = fixture();
    fresh.hostPresence.mockResolvedValue("connected");
    await checkPcAway(fresh, { ...input({ run: run({ trigger: "delegated_task", clientNonce: null }) }), lease, now });
    await checkPcAway(fresh, { ...input({ run: run({ waitingForDevice: "home-key" }) }), lease, now });
    expect(db.admitParkedWorkRun).not.toHaveBeenCalled();
  });

  it("answers with the backup model only when the routine chose it for a native engine", async () => {
    const backup = { routine: { isolatedBrowser: false, whenPcAway: "backup" } };
    const backupServed = async () => true;
    const owned = { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 };
    // It starts on the server loop as a Pi turn, recorded on the run, and the chat says so once.
    const native = withEvents(fixture(), "MAC");
    await expect(checkPcAway(native, { ...input(backup), backupServed, lease, now }))
      .resolves.toEqual({ action: "server", device: "home-key", backup: true });
    expect(native.updateMany).toHaveBeenCalledWith({
      where: owned, data: { waitingForDevice: null, serverLoop: true, pcAwayBackup: true },
    });
    expect(db.createThreadMessageInTransaction).toHaveBeenCalledWith(native.prisma, expect.objectContaining({
      threadId: "thread-1", role: "system", clientNonce: "pc-away-backup:run-1",
      blocks: [{ kind: "meta", text: pcAwayBackupNotice("codex", "MAC") }],
    }));
    expect(pcAwayBackupNotice("codex", "MAC")).toBe(
      "MAC is away, so this turn answers with this Mico's saved model instead of Codex. It waits for MAC at its first step that needs it.");
    const pi = fixture();
    await expect(checkPcAway(pi, { ...input({ ...backup, agentEngine: "pi" }), backupServed, lease, now })).resolves.toEqual({ action: "parked" });
    // A signed event of the routine follows its choice too; a Mico message never does.
    const event = fixture();
    await expect(checkPcAway(event, { ...input({ ...backup, run: run({ trigger: "webhook", clientNonce: null }) }), backupServed, lease, now }))
      .resolves.toEqual({ action: "server", device: "home-key", backup: true });
    const message = fixture();
    await expect(checkPcAway(message, { ...input({ ...backup, run: run({ trigger: "bot_message", clientNonce: null }) }), backupServed, lease, now }))
      .resolves.toEqual({ action: "parked" });
    // A backup the server cannot serve (or a failed check) waits for the PC instead.
    for (const served of [async () => false, async () => { throw new Error("down"); }]) {
      const unserved = fixture();
      await expect(checkPcAway(unserved, { ...input(backup), backupServed: served, lease, now })).resolves.toEqual({ action: "parked" });
      expect(unserved.updateMany.mock.calls[0]![0].data).toMatchObject({ status: "queued", waitingForDevice: "home-key" });
    }
    // A lost lease writes no chat line.
    const lost = fixture();
    lost.updateMany.mockResolvedValue({ count: 0 });
    db.createThreadMessageInTransaction.mockClear();
    await expect(checkPcAway(lost, { ...input(backup), backupServed, lease, now })).resolves.toEqual({ action: "lost" });
    expect(db.createThreadMessageInTransaction).not.toHaveBeenCalled();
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
    const channel = fixture();
    await expect(checkPcAway(channel, { ...input({ run: run({ trigger: "messaging" }) }), lease, now })).resolves.toEqual({ action: "run" });
    expect(channel.hostPresence).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("never takes an unanswered probe for an away PC", async () => {
    const { prisma, jobs, sandbox, hostPresence, updateMany } = fixture();
    hostPresence.mockRejectedValue(new DesktopUnreachableError());
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...input(), lease, now })).rejects.toBeInstanceOf(DesktopUnreachableError);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("checkPcAway for a Pi turn that can start on the server (phase 2)", () => {
  const owned = { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 };
  const pi = (overrides: Parameters<typeof input>[0] = {}) => ({ ...input({ agentEngine: "pi", ...overrides }), serverStart: true });

  it("starts the turn on the server and records it, instead of waiting", async () => {
    const { prisma, jobs, sandbox, updateMany } = fixture();
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...pi(), lease, now }))
      .resolves.toEqual({ action: "server", device: "home-key" });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({ where: owned, data: { waitingForDevice: null, serverLoop: true } });
    const anyPc = fixture(null);
    await expect(checkPcAway(anyPc, { ...pi(), lease, now })).resolves.toEqual({ action: "server", device: ANY_PC });
  });

  it("reports a lease that moved on, and keeps other engines, models on the PC and skips as before", async () => {
    const lost = fixture();
    lost.updateMany.mockResolvedValue({ count: 0 });
    await expect(checkPcAway(lost, { ...pi(), lease, now })).resolves.toEqual({ action: "lost" });
    // A native engine (serverStart is only ever set for Pi) and a Pi model on the PC wait.
    const native = fixture();
    await expect(checkPcAway(native, { ...pi({ agentEngine: "codex" }), lease, now })).resolves.toEqual({ action: "parked" });
    const device = fixture();
    await expect(checkPcAway(device, { ...input({ agentEngine: "pi" }), serverStart: false, lease, now }))
      .resolves.toEqual({ action: "parked" });
    const skip = fixture();
    await expect(checkPcAway(skip, { ...pi({ routine: { isolatedBrowser: false, whenPcAway: "skip" } }), lease, now }))
      .resolves.toEqual({ action: "skipped" });
    // The PC is here: an ordinary turn.
    const here = fixture();
    here.hostPresence.mockResolvedValue("connected");
    await expect(checkPcAway(here, { ...pi(), lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(here.updateMany).not.toHaveBeenCalled();
  });

  it("parks a released paused turn again, in the same wait, while its PC is still away", async () => {
    const since = new Date(now.getTime() - 3_600_000);
    const paused = run({ startedAt: since, serverLoop: true, waitingForDevice: "home-key", waitingSince: since });
    expect(pausedForPc(paused)).toBe(true);
    const { prisma, jobs, sandbox, updateMany, hostPresence } = fixture();
    await expect(checkPcAway({ prisma, sandbox, jobs }, { ...pi({ run: paused }), lease, now })).resolves.toEqual({ action: "parked" });
    expect(hostPresence).toHaveBeenCalledTimes(1);
    // A started turn: the claim does not ask for an unstarted run.
    expect(updateMany).toHaveBeenCalledWith({
      where: owned,
      data: expect.objectContaining({ status: "queued", waitingForDevice: "home-key", waitingSince: since }),
    });
    const lost = fixture();
    lost.updateMany.mockResolvedValue({ count: 0 });
    await expect(checkPcAway(lost, { ...pi({ run: paused }), lease, now })).resolves.toEqual({ action: "lost" });
  });

  it("continues a paused turn once its PC answers, and a takeover resume without asking", async () => {
    const since = new Date(now.getTime() - 3_600_000);
    const paused = run({ startedAt: since, serverLoop: true, waitingForDevice: "home-key", waitingSince: since });
    const back = fixture();
    back.hostPresence.mockResolvedValue("connected");
    await expect(checkPcAway(back, { ...pi({ run: paused }), lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(back.updateMany).toHaveBeenCalledWith({ where: owned, data: { waitingForDevice: null } });
    const resumed = fixture();
    await expect(checkPcAway(resumed, { ...pi({ run: paused, resuming: true }), lease, now })).resolves.toEqual({ action: "run" });
    expect(resumed.hostPresence).not.toHaveBeenCalled();
    expect(pausedForPc(run({ startedAt: since, waitingForDevice: "home-key" }))).toBe(false);
    expect(pausedForPc(run({ serverLoop: true, waitingForDevice: "home-key" }))).toBe(false);
  });
});

describe("checkPcAway for the person's own turns (phase 5)", () => {
  const owned = { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 };
  const person = (overrides: Parameters<typeof input>[0] = {}) => ({
    ...input({ run: run({ trigger: "user", clientNonce: "send:1" }), routine: null, agentEngine: "pi", ...overrides }),
    serverStart: true,
  });

  it("starts a Pi turn on the server while its home PC is away, also with another PC online", async () => {
    for (const presence of ["offline", "unresolved"] as const) {
      const away = fixture();
      away.hostPresence.mockResolvedValue(presence);
      await expect(checkPcAway(away, { ...person(), lease, now }), presence)
        .resolves.toEqual({ action: "server", device: "home-key" });
      expect(away.updateMany).toHaveBeenCalledWith({ where: owned, data: { waitingForDevice: null, serverLoop: true } });
    }
    const noHome = fixture(null);
    await expect(checkPcAway(noHome, { ...person({ run: run({ trigger: "reaction", clientNonce: null }) }), lease, now }))
      .resolves.toEqual({ action: "server", device: ANY_PC });
  });

  it("runs as before when the PC is here, and when online PCs cannot tell which is its own", async () => {
    const here = fixture();
    here.hostPresence.mockResolvedValue("connected");
    await expect(checkPcAway(here, { ...person(), lease, now })).resolves.toEqual({ action: "run", presence: "connected" });
    expect(here.updateMany).not.toHaveBeenCalled();
    // Without a saved home, several online PCs are the owner's choice: the turn asks for it.
    for (const agentEngine of ["pi", "codex"]) {
      const unresolved = fixture(null);
      unresolved.hostPresence.mockResolvedValue("unresolved");
      await expect(checkPcAway(unresolved, { ...person({ agentEngine }), lease, now }), agentEngine)
        .resolves.toEqual({ action: "run", presence: "unresolved" });
      expect(unresolved.updateMany).not.toHaveBeenCalled();
    }
  });

  it("parks a native or on-PC model turn of the person and tells the chat which PC it waits for", async () => {
    for (const [agentEngine, serverStart] of [["codex", false], ["pi", false]] as const) {
      const away = withEvents(fixture(), "MAC");
      await expect(checkPcAway(away, { ...person({ agentEngine }), serverStart, lease, now }), agentEngine)
        .resolves.toEqual({ action: "parked" });
      expect(away.updateMany).toHaveBeenCalledWith({
        where: { ...owned, startedAt: null },
        data: expect.objectContaining({ status: "queued", waitingForDevice: "home-key", waitingSince: now }),
      });
      expect(away.append).toHaveBeenCalledWith({
        spaceId: "space-1", threadId: "thread-1", botId: "bot-1", type: "run.checkpointed", runId: "run-1",
        payload: { reason: "pc_away", pcName: "MAC", waitingSince: now.toISOString() },
      });
    }
    // Any PC has no name; a failed chat line never fails the wait.
    const anyPc = withEvents(fixture(null), "MAC");
    anyPc.append.mockRejectedValue(new Error("down"));
    await expect(checkPcAway(anyPc, { ...person({ agentEngine: "codex" }), serverStart: false, lease, now }))
      .resolves.toEqual({ action: "parked" });
    expect(anyPc.append.mock.calls[0]![0].payload).toMatchObject({ pcName: null });
    // Unattended work never says so in the chat, and a lost lease announces nothing.
    const routine = withEvents(fixture(), "MAC");
    await expect(checkPcAway(routine, { ...input(), lease, now })).resolves.toEqual({ action: "parked" });
    expect(routine.append).not.toHaveBeenCalled();
    const lost = withEvents(fixture(), "MAC");
    lost.updateMany.mockResolvedValue({ count: 0 });
    await checkPcAway(lost, { ...person({ agentEngine: "codex" }), serverStart: false, lease, now });
    expect(lost.append).not.toHaveBeenCalled();
  });

  it("answers with the backup model when the person chose it for this turn of a native engine", async () => {
    const chosen = run({ trigger: "user", clientNonce: "send:1", pcAwayBackup: true, waitingForDevice: "home-key", waitingSince: now });
    const native = withEvents(fixture(), "MAC");
    await expect(checkPcAway(native, {
      ...person({ run: chosen, agentEngine: "codex" }), serverStart: false, backupServed: async () => true, lease, now,
    })).resolves.toEqual({ action: "server", device: "home-key", backup: true });
    expect(native.updateMany).toHaveBeenCalledWith({
      where: owned, data: { waitingForDevice: null, serverLoop: true, pcAwayBackup: true },
    });
    expect(native.append).not.toHaveBeenCalled();
    // Without a backup the server can serve, the person's turn waits visibly instead.
    const unserved = withEvents(fixture(), "MAC");
    await expect(checkPcAway(unserved, {
      ...person({ run: chosen, agentEngine: "codex" }), serverStart: false, backupServed: async () => false, lease, now,
    })).resolves.toEqual({ action: "parked" });
    expect(unserved.append).toHaveBeenCalledWith(expect.objectContaining({ type: "run.checkpointed" }));
    // A Pi turn starts on the server anyway; a routine's backup is not the person's choice.
    const pi = fixture();
    await expect(checkPcAway(pi, { ...person({ run: chosen }), lease, now })).resolves.toEqual({ action: "server", device: "home-key" });
    const routineChoice = fixture();
    await expect(checkPcAway(routineChoice, {
      ...person({ agentEngine: "codex", routine: { isolatedBrowser: false, whenPcAway: "backup" } }), serverStart: false, lease, now,
    })).resolves.toEqual({ action: "parked" });
  });

  it("parks a released paused turn of the person again while its PC is still away", async () => {
    const since = new Date(now.getTime() - 60_000);
    const paused = run({ trigger: "user", clientNonce: "send:1", startedAt: since, serverLoop: true, waitingForDevice: "home-key", waitingSince: since });
    const away = fixture();
    await expect(checkPcAway(away, { ...person({ run: paused }), lease, now })).resolves.toEqual({ action: "parked" });
    expect(away.updateMany).toHaveBeenCalledWith({
      where: owned,
      data: expect.objectContaining({ status: "queued", waitingForDevice: "home-key", waitingSince: since }),
    });
  });
});

describe("pauseForAwayPc", () => {
  const owned = { id: "run-1", status: "running", leaseOwner: "worker-1", leaseFence: 3 };
  const target = { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1", trigger: "routine" };

  it("parks the started turn with a fresh week of waiting", async () => {
    const { prisma, jobs, sandbox, updateMany, findMany } = fixture();
    await expect(pauseForAwayPc({ prisma, sandbox, jobs }, target, lease, "home-key", now)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: owned,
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
    expect(findMany).not.toHaveBeenCalled();
  });

  it("starts it again a few seconds later when the PC came back meanwhile", async () => {
    const { prisma, jobs, sandbox, hostPresence, findMany, enqueue } = fixture();
    hostPresence.mockResolvedValue("connected");
    findMany.mockResolvedValue([{ id: "run-1" }]);
    await pauseForAwayPc({ prisma, sandbox, jobs }, target, lease, "home-key", now);
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ waitingForDevice: { in: ["home-key", ANY_PC] } });
    expect(enqueue).toHaveBeenCalledWith({ ...runContinueJob("run-1"), availableAt: new Date(now.getTime() + 5_000) });
  });

  it("asks nothing when the lease moved on, and a failed probe leaves the run parked", async () => {
    const lost = fixture();
    lost.updateMany.mockResolvedValue({ count: 0 });
    await expect(pauseForAwayPc(lost, target, lease, "home-key", now)).resolves.toBe(false);
    expect(lost.hostPresence).not.toHaveBeenCalled();
    const silent = fixture();
    silent.hostPresence.mockRejectedValue(new DesktopUnreachableError());
    await expect(pauseForAwayPc(silent, target, lease, "home-key", now)).resolves.toBe(true);
    expect(silent.findMany).not.toHaveBeenCalled();
  });
});

describe("createPcPresenceCheck", () => {
  const target = { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1" };

  it("names the home PC once it has left, and reuses a connected answer for a while", async () => {
    const { prisma, sandbox, hostPresence } = fixture();
    let clock = now.getTime();
    const check = createPcPresenceCheck({ prisma, sandbox }, target, () => clock);
    hostPresence.mockResolvedValue("connected");
    await expect(check()).resolves.toBeUndefined();
    clock += PC_PRESENCE_REUSE_MS - 1;
    await expect(check()).resolves.toBeUndefined();
    expect(hostPresence).toHaveBeenCalledTimes(1);
    clock += 1;
    hostPresence.mockResolvedValue("offline");
    await expect(check()).resolves.toBe("home-key");
    expect(hostPresence).toHaveBeenCalledTimes(2);
    expect(hostPresence.mock.calls[1]![0]).toMatchObject({ botId: "bot-1" });
  });

  it("waits for any PC without a saved home, and never takes a silent relay for an away PC", async () => {
    const anyPc = fixture(null);
    await expect(createPcPresenceCheck(anyPc, target)()).resolves.toBe(ANY_PC);
    const silent = fixture();
    silent.hostPresence.mockRejectedValue(new DesktopUnreachableError());
    await expect(createPcPresenceCheck(silent, target)()).resolves.toBeUndefined();
    const noProbe = fixture();
    await expect(createPcPresenceCheck({ prisma: noProbe.prisma, sandbox: {} as SandboxProvider }, target)()).resolves.toBeUndefined();
  });
});

describe("pcDisplayName", () => {
  const scope = { spaceId: "space-1", userId: "user-1" };
  const prismaWith = (findUnique: () => Promise<unknown>) =>
    ({ desktopDevice: { findUnique: vi.fn(findUnique) } }) as unknown as PrismaClient;

  it("reads the PC's own name, kept short and on one line", async () => {
    const prisma = prismaWith(async () => ({ name: "  MAC\n<b>\"Studio\"</b>  " }));
    await expect(pcDisplayName(prisma, scope, "home-key")).resolves.toBe("MAC b Studio /b");
    expect((prisma.desktopDevice.findUnique as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toEqual({
      where: { spaceId_userId_deviceKey: { ...scope, deviceKey: "home-key" } },
      select: { name: true },
    });
    const long = prismaWith(async () => ({ name: "x".repeat(80) }));
    await expect(pcDisplayName(long, scope, "home-key")).resolves.toHaveLength(48);
  });

  it("has no name for any PC, an unknown PC or a failed read", async () => {
    const prisma = prismaWith(async () => ({ name: "MAC" }));
    await expect(pcDisplayName(prisma, scope, ANY_PC)).resolves.toBeUndefined();
    expect(prisma.desktopDevice.findUnique).not.toHaveBeenCalled();
    await expect(pcDisplayName(prismaWith(async () => null), scope, "home-key")).resolves.toBeUndefined();
    await expect(pcDisplayName(prismaWith(async () => ({ name: " \n " })), scope, "home-key")).resolves.toBeUndefined();
    await expect(pcDisplayName(prismaWith(async () => { throw new Error("down"); }), scope, "home-key")).resolves.toBeUndefined();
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
    // A turn that paused at a computer call keeps its saved turn until it ends.
    expect(db.clearEndedRunState.mock.calls).toEqual([[tx, ["run-1"]], [tx, ["run-3"]]]);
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

describe("pcAwayStartInstruction", () => {
  it("tells the Mico its PC is away and that the first step needing it pauses the turn", () => {
    const named = pcAwayStartInstruction("MAC");
    expect(named).toContain("This Mico's PC, MAC, is away, so this turn runs on the server without it.");
    expect(named).toContain("pauses this turn until MAC is back");
    expect(named).toContain("Do not claim you used the PC before then.");
    expect(pcAwayStartInstruction(undefined)).toContain("This Mico's PC is away");
    expect(pcAwayStartInstruction(undefined)).toContain("until the PC is back");
  });
});

describe("pcStepWaitInstruction", () => {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it("says how long the paused step waited for the PC", () => {
    expect(pcStepWaitInstruction(null, now, "MAC")).toBeUndefined();
    expect(pcStepWaitInstruction(ago(1), now, "MAC")).toContain("The step waited 1 minute and runs now that MAC is back.");
    expect(pcStepWaitInstruction(ago(40), now, "MAC")).toContain("waited 40 minutes");
    expect(pcStepWaitInstruction(ago(7 * 60), now, "MAC")).toContain("waited 7 hours");
    expect(pcStepWaitInstruction(ago(3 * 24 * 60), now, undefined)).toContain("waited 3 days and runs now that this Mico's PC is back");
    expect(pcStepWaitInstruction(ago(7 * 60), now, "MAC")).toContain("Mention the delay when it matters to the user.");
  });

  it("counts the scheduled times folded into it while it waited for the PC", () => {
    const folded = pcStepWaitInstruction(ago(7 * 60), now, "MAC", { missedRuns: 3, missedReason: "pc_away" });
    expect(folded).toContain("3 more scheduled runs did not happen while it waited");
    expect(folded).toContain("Open your answer by saying what was missed while the PC was away");
    expect(pcStepWaitInstruction(ago(7 * 60), now, "MAC", { missedRuns: 1, missedReason: "pc_away" }))
      .toContain("1 more scheduled run did not happen");
    // Times missed for another reason have their own note.
    expect(pcStepWaitInstruction(ago(7 * 60), now, "MAC", { missedRuns: 2, missedReason: "usage_limit" }))
      .not.toContain("scheduled");
  });
});
