import type { NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import {
  PC_AWAY_NOTICE_MS, PC_AWAY_UPDATE_GRACE_MS, pcAwayFrom, pcAwayNoticeAfterMs, pcAwayNoticeAt, pcAwayNoticeId, pcAwayNoticeText,
  sweepPcAwayNotices, usualPcAbsenceMs,
} from "./pc-away-notices.js";

const now = new Date("2026-12-05T10:00:00.000Z");
const hours = (value: number) => new Date(now.getTime() - value * 3600_000);

type Notice = {
  id: string; userId: string; spaceId: string; deviceKey: string; awaySince: Date | null;
  botId: string; threadId: string; createdAt: Date; sentAt: Date | null; resolvedAt: Date | null;
};
type Device = {
  userId: string; spaceId: string; deviceKey: string; name: string | null; lastSeenAt: Date;
  state?: string | null; stateReason?: string | null; stateAt?: Date | null;
};
type Presence = { userId: string; spaceId: string; deviceKey: string; state: string; reason: string | null; at: Date };
type Waiting = {
  userId: string; spaceId: string; deviceKey: string; botId: string; threadId: string;
  waitingSince: Date; groupId?: string | null; taskBotId?: string | null;
};

/** An in-memory stand-in for the tables the sweep reads: waiting runs, PCs and notices. */
function fixture(options: { devices?: Device[]; runs?: Waiting[]; presence?: Presence[] } = {}) {
  const devices = options.devices ?? [];
  const presence = options.presence ?? [];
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
      findMany: vi.fn(async () => devices.map(device => ({ state: null, stateReason: null, stateAt: null, ...device }))),
      findUnique: vi.fn(async (args: { where: { spaceId_userId_deviceKey: { userId: string; spaceId: string; deviceKey: string } } }) => {
        const id = args.where.spaceId_userId_deviceKey;
        return devices.find(device => same(device, id) && device.deviceKey === id.deviceKey) ?? null;
      }),
    },
    desktopDevicePresence: {
      findMany: vi.fn(async (args: { where: { OR: Array<{ userId: string; spaceId: string; deviceKey: string }> } }) =>
        presence.filter(row => args.where.OR.some(pc => same(row, pc) && row.deviceKey === pc.deviceKey))),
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
/** A PC's history: it left (as given) and came back after each absence, the last return `end` hours ago. */
function absences(
  lengths: number[],
  end = 30,
  left: { state: string; reason: string | null } = { state: "away", reason: null },
): Presence[] {
  const rows: Presence[] = [];
  let back = end;
  for (const length of lengths) {
    rows.push({ ...scope, deviceKey: "mac-key", ...left, at: hours(back + length) });
    rows.push({ ...scope, deviceKey: "mac-key", state: "online", reason: null, at: hours(back) });
    back += length + 4;
  }
  return rows;
}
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

describe("usual absences", () => {
  it("learns the usual absence once seven returns are recorded", () => {
    expect(usualPcAbsenceMs(absences([8, 8, 8, 8, 8, 8]))).toBeNull();
    expect(pcAwayNoticeAfterMs(absences([8, 8, 8, 8, 8, 8]))).toBe(PC_AWAY_NOTICE_MS);
    // The 80th percentile: one long weekend among nights does not set the habit.
    const nights = absences([8, 9, 10, 8, 9, 10, 8, 9, 10, 60]);
    expect(usualPcAbsenceMs(nights)).toBe(10 * 3600_000);
    expect(pcAwayNoticeAfterMs(nights)).toBe(12 * 3600_000);
    // Never later than a day before the work's 7-day wait ends.
    expect(pcAwayNoticeAfterMs(absences([200, 200, 200, 200, 200, 200, 200]))).toBe(6 * 24 * 3600_000);
  });

  it("never counts an update, and ignores short absences", () => {
    expect(usualPcAbsenceMs(absences([1, 1, 1, 1, 1, 1, 1], 30, { state: "offline", reason: "update" }))).toBeNull();
    expect(usualPcAbsenceMs(absences([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]))).toBeNull();
    // Sleep and quit count like an unannounced absence.
    expect(usualPcAbsenceMs(absences([5, 5, 5, 5, 5, 5, 5], 30, { state: "offline", reason: "sleep" }))).toBe(5 * 3600_000);
    expect(usualPcAbsenceMs(absences([5, 5, 5, 5, 5, 5, 5], 30, { state: "offline", reason: "quit" }))).toBe(5 * 3600_000);
  });

  it("dates the alert from the last sight plus the threshold, after an update's grace", () => {
    const nights = absences([8, 9, 10, 8, 9, 10, 8, 9, 10, 60]);
    expect(pcAwayNoticeAt({ lastSeenAt: hours(3) }, nights)).toEqual(new Date(hours(3).getTime() + 12 * 3600_000));
    expect(pcAwayNoticeAt({ lastSeenAt: hours(3), state: "away" }, [])).toEqual(new Date(hours(3).getTime() + PC_AWAY_NOTICE_MS));
    // Left to install an update: the absence starts only when the update took too long.
    const updating = { lastSeenAt: hours(3), state: "offline", stateReason: "update", stateAt: hours(3) };
    expect(pcAwayFrom(updating)).toEqual(new Date(hours(3).getTime() + PC_AWAY_UPDATE_GRACE_MS));
    expect(pcAwayNoticeAt(updating, nights)).toEqual(new Date(hours(3).getTime() + PC_AWAY_UPDATE_GRACE_MS + 12 * 3600_000));
  });
});

describe("sweepPcAwayNotices", () => {
  it("notifies a PC away longer than usual before a day has passed", async () => {
    const away = { ...mac, lastSeenAt: hours(11), state: "away", stateAt: hours(11) };
    const { sweep, deliver, prisma } = fixture({
      devices: [away],
      runs: [routineRun({ waitingSince: hours(10) })],
      presence: absences([8, 8, 8, 8, 8, 8, 8], 12),
    });
    // Usually back within 8 h: due after 10 h.
    await expect(sweep()).resolves.toEqual({ sent: 1, closed: 0 });
    expect(deliver.mock.calls[0]![0].requestId)
      .toBe(pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: away.lastSeenAt }));
    expect(prisma.desktopDevicePresence.findMany).toHaveBeenCalledOnce();
  });

  it("stays quiet within the usual absence, and reads no history for a fresh one", async () => {
    const recent = fixture({
      devices: [{ ...mac, lastSeenAt: hours(1) }], runs: [routineRun()], presence: absences([8, 8, 8, 8, 8, 8, 8]),
    });
    await expect(recent.sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    expect(recent.prisma.desktopDevicePresence.findMany).not.toHaveBeenCalled();
    const usual = fixture({
      devices: [{ ...mac, lastSeenAt: hours(9) }], runs: [routineRun()], presence: absences([8, 8, 8, 8, 8, 8, 8], 12),
    });
    await expect(usual.sweep()).resolves.toEqual({ sent: 0, closed: 0 });
  });

  it("gives a PC that left for an update its grace before the absence counts", async () => {
    const updating = { ...mac, lastSeenAt: hours(10.5), state: "offline", stateReason: "update", stateAt: hours(10.5) };
    const { sweep, deliver } = fixture({
      devices: [updating],
      runs: [routineRun()],
      presence: absences([8, 8, 8, 8, 8, 8, 8], 12),
    });
    // 10.5 h away, but counted from the end of the update's hour: 9.5 h, under the 10 h due.
    await expect(sweep()).resolves.toEqual({ sent: 0, closed: 0 });
    await expect(sweep(new Date(now.getTime() + PC_AWAY_UPDATE_GRACE_MS))).resolves.toEqual({ sent: 1, closed: 0 });
    expect(deliver.mock.calls[0]![0].requestId)
      .toBe(pcAwayNoticeId({ ...scope, deviceKey: "mac-key", awaySince: updating.lastSeenAt }));
  });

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
