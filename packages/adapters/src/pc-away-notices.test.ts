import type { NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { PC_AWAY_NOTICE_MS, pcAwayNoticeId, pcAwayNoticeText, sweepPcAwayNotices } from "./pc-away-notices.js";

const now = new Date("2026-12-05T10:00:00.000Z");
const hours = (value: number) => new Date(now.getTime() - value * 3600_000);

type Notice = {
  id: string; userId: string; spaceId: string; deviceKey: string; awaySince: Date | null;
  botId: string; threadId: string; createdAt: Date; sentAt: Date | null; resolvedAt: Date | null;
};
type Device = { userId: string; spaceId: string; deviceKey: string; name: string | null; lastSeenAt: Date };
type Waiting = {
  userId: string; spaceId: string; deviceKey: string; botId: string; threadId: string;
  waitingSince: Date; groupId?: string | null; taskBotId?: string | null;
};

/** An in-memory stand-in for the tables the sweep reads: waiting runs, PCs and notices. */
function fixture(options: { devices?: Device[]; runs?: Waiting[] } = {}) {
  const devices = options.devices ?? [];
  const runs = options.runs ?? [];
  const notices = new Map<string, Notice>();
  const same = (a: { userId: string; spaceId: string }, b: { userId: string; spaceId: string }) =>
    a.userId === b.userId && a.spaceId === b.spaceId;
  const prisma = {
    $queryRaw: vi.fn(async () => {
      const groups = new Map<string, { userId: string; spaceId: string; deviceKey: string; count: number; since: Date | null }>();
      for (const run of runs) {
        if (run.deviceKey === "*") continue;
        const key = `${run.userId}:${run.spaceId}:${run.deviceKey}`;
        const group = groups.get(key) ?? { userId: run.userId, spaceId: run.spaceId, deviceKey: run.deviceKey, count: 0, since: null };
        group.count += 1;
        if (!group.since || run.waitingSince < group.since) group.since = run.waitingSince;
        groups.set(key, group);
      }
      return [...groups.values()];
    }),
    desktopDevice: {
      findMany: vi.fn(async () => devices),
      findUnique: vi.fn(async (args: { where: { spaceId_userId_deviceKey: { userId: string; spaceId: string; deviceKey: string } } }) => {
        const id = args.where.spaceId_userId_deviceKey;
        return devices.find(device => same(device, id) && device.deviceKey === id.deviceKey) ?? null;
      }),
    },
    run: {
      findFirst: vi.fn(async (args: { where: { userId: string; spaceId: string; waitingForDevice: string } }) => {
        const run = runs
          .filter(item => same(item, args.where) && item.deviceKey === args.where.waitingForDevice)
          .sort((a, b) => a.waitingSince.getTime() - b.waitingSince.getTime())[0];
        return run ? {
          id: `run-${run.threadId}`, botId: run.botId, threadId: run.threadId,
          thread: { groupId: run.groupId ?? null, taskBotId: run.taskBotId ?? null },
        } : null;
      }),
    },
    pcAwayNotice: {
      findMany: vi.fn(async (args: { where: { resolvedAt?: null; id?: { in: string[] } } }) =>
        [...notices.values()].filter(notice => args.where.id
          ? args.where.id.in.includes(notice.id)
          : notice.resolvedAt === null)),
      createMany: vi.fn(async (args: { data: Array<Omit<Notice, "createdAt" | "sentAt" | "resolvedAt">> }) => {
        let count = 0;
        for (const row of args.data) {
          if (notices.has(row.id)) continue;
          notices.set(row.id, { ...row, createdAt: now, sentAt: null, resolvedAt: null });
          count += 1;
        }
        return { count };
      }),
      updateMany: vi.fn(async (args: { where: { id: string; resolvedAt?: null }; data: Partial<Notice> }) => {
        const notice = notices.get(args.where.id);
        if (!notice || ("resolvedAt" in args.where && notice.resolvedAt !== null)) return { count: 0 };
        Object.assign(notice, args.data);
        return { count: 1 };
      }),
      deleteMany: vi.fn(async (args: { where: { id?: string; sentAt?: null; resolvedAt?: { lt: Date } } }) => {
        let count = 0;
        for (const notice of [...notices.values()]) {
          const match = args.where.id
            ? notice.id === args.where.id && notice.sentAt === null
            : Boolean(notice.resolvedAt && args.where.resolvedAt && notice.resolvedAt < args.where.resolvedAt.lt);
          if (match) { notices.delete(notice.id); count += 1; }
        }
        return { count };
      }),
    },
  };
  const deliver = vi.fn(async (_message: NotificationMessage, _context: unknown): Promise<"delivered" | "undeliverable"> => "delivered");
  const notifications = {
    describe: vi.fn(),
    send: vi.fn(async () => undefined),
    deliver,
    hasPushRecipient: vi.fn(async () => true),
    dismiss: vi.fn(async () => undefined),
  };
  const sweep = (at = now) => sweepPcAwayNotices({
    prisma: prisma as unknown as PrismaClient,
    notifications: notifications as unknown as NotificationProvider,
    now: at,
  });
  return { prisma, notices, devices, runs, notifications, deliver, sweep };
}

const scope = { userId: "user-1", spaceId: "space-1" };
const mac: Device = { ...scope, deviceKey: "mac-key", name: "MAC", lastSeenAt: hours(25) };
const routineRun = (overrides: Partial<Waiting> = {}): Waiting => ({
  ...scope, deviceKey: "mac-key", botId: "bot-1", threadId: "routine-thread", waitingSince: hours(20),
  taskBotId: "bot-1", ...overrides,
});

describe("pcAwayNoticeText", () => {
  it("names the PC and the work, or says the key never connected", () => {
    expect(pcAwayNoticeText({ name: "MAC", registered: true, count: 3 })).toEqual({
      title: "MAC is away",
      body: "3 items wait for it. Turn it on, or move its Micos to another PC.",
    });
    expect(pcAwayNoticeText({ name: null, registered: false, count: 1 })).toEqual({
      title: "A PC is away",
      body: "1 item waits for a PC that has not connected to this account. Move its Micos to another PC.",
    });
  });
});

describe("sweepPcAwayNotices", () => {
  it("notifies once per PC and absence after a day, opening the work that waited longest", async () => {
    const { sweep, deliver, notices } = fixture({
      devices: [mac, { ...scope, deviceKey: "desk-key", name: "Desk", lastSeenAt: hours(2) }],
      runs: [
        routineRun(),
        routineRun({ botId: "bot-2", threadId: "main-2", waitingSince: hours(3), taskBotId: null }),
        routineRun({ waitingSince: hours(1) }),
        routineRun({ deviceKey: "desk-key", botId: "bot-3", threadId: "main-3" }),
        routineRun({ deviceKey: "*", botId: "bot-4", threadId: "main-4", waitingSince: hours(48) }),
      ],
    });
    await expect(sweep()).resolves.toEqual({ sent: 1, closed: 0 });
    const id = pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: mac.lastSeenAt });
    expect(deliver).toHaveBeenCalledOnce();
    const [message, context] = deliver.mock.calls[0]!;
    expect(message).toEqual({
      kind: "pc_away",
      pcAway: { noticeId: id },
      requestId: id,
      title: "MAC is away",
      body: "3 items wait for it. Turn it on, or move its Micos to another PC.",
      botId: "bot-1",
      threadId: "routine-thread",
      taskThreadId: "routine-thread",
    });
    expect(context).toMatchObject({ ...scope, botId: "bot-1" });
    expect(context).not.toHaveProperty("runId");
    expect(notices.get(id)).toMatchObject({ deviceKey: "mac-key", awaySince: mac.lastSeenAt, sentAt: expect.any(Date), resolvedAt: null });
    // Later passes during the same absence stay quiet.
    await expect(sweep(new Date(now.getTime() + 3600_000))).resolves.toEqual({ sent: 0, closed: 0 });
    expect(deliver).toHaveBeenCalledOnce();
  });

  it("counts a key that never registered from its oldest waiting work", async () => {
    const { sweep, deliver, runs } = fixture({ runs: [routineRun({ waitingSince: hours(23) })] });
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    runs[0]!.waitingSince = new Date(now.getTime() - PC_AWAY_NOTICE_MS);
    await expect(sweep()).resolves.toEqual({ sent: 1, closed: 0 });
    expect(deliver.mock.calls[0]![0]).toMatchObject({
      title: "A PC is away",
      requestId: pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: null }),
    });
  });

  it("closes the notice everywhere when the PC returns, and a new absence notifies again", async () => {
    const { sweep, deliver, notifications, notices, devices } = fixture({ devices: [{ ...mac }], runs: [routineRun()] });
    await sweep();
    const first = pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: mac.lastSeenAt });
    // The PC came back (its waiting work is released a little later).
    devices[0]!.lastSeenAt = now;
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 1 });
    expect(notifications.dismiss).toHaveBeenCalledWith({
      ...scope, botId: "bot-1", threadId: "routine-thread", requestId: first,
    });
    expect(notices.get(first)?.resolvedAt).toEqual(now);
    // It left again and work waited another day: a new absence, a new notice.
    const later = new Date(now.getTime() + PC_AWAY_NOTICE_MS + 60_000);
    await expect(sweep(later)).resolves.toEqual({ sent: 1, closed: 0 });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1]![0].requestId).toBe(pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: now }));
  });

  it("closes once nothing waits, without a close message for a notice nobody received", async () => {
    const { sweep, deliver, notifications, notices, runs } = fixture({ devices: [mac], runs: [routineRun()] });
    deliver.mockResolvedValueOnce("undeliverable");
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    const id = pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: mac.lastSeenAt });
    // Not delivered (paused or off) still counts for this absence.
    expect(notices.get(id)).toMatchObject({ sentAt: null, resolvedAt: null });
    await sweep();
    expect(deliver).toHaveBeenCalledOnce();
    runs.length = 0;
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 1 });
    expect(notifications.dismiss).not.toHaveBeenCalled();
  });

  it("waits for a recipient and retries when the channels were unreachable", async () => {
    const { sweep, deliver, notifications, notices } = fixture({ devices: [mac], runs: [routineRun()] });
    notifications.hasPushRecipient.mockResolvedValueOnce(false);
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    expect(deliver).not.toHaveBeenCalled();
    expect(notices.size).toBe(0);
    deliver.mockRejectedValueOnce(new Error("offline"));
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    expect(notices.size).toBe(0);
    await expect(sweep()).resolves.toEqual({ sent: 1, closed: 0 });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("forgets closed notices after a month", async () => {
    const { sweep, prisma } = fixture();
    await sweep();
    expect(prisma.pcAwayNotice.deleteMany).toHaveBeenCalledWith({
      where: { resolvedAt: { lt: new Date(now.getTime() - 30 * 24 * 3600_000) } },
    });
  });
});
