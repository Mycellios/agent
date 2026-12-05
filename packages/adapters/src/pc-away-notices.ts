import { createHash } from "node:crypto";
import type { AdapterContext, NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ANY_PC } from "./pc-away.js";

/**
 * The `pc_away` push (specs/pc-away-work, phases 1 and 3): one notice per PC and absence once work
 * has waited for a PC away longer than usual (its learned absence plus 2 h, else a day), or for a
 * key that never registered. It closes on every device when the PC returns or nothing waits for
 * it any more. Switching a PC off notifies nothing by itself, and each waiting run is never
 * notified on its own.
 */

/** A PC away this long, with work waiting for it, gets its notice while its habits are unknown. */
export const PC_AWAY_NOTICE_MS = 24 * 60 * 60_000;
/** Returns recorded before a PC's usual absence replaces the fixed day. */
export const PC_AWAY_LEARNED_RETURNS = 7;
/** How much longer than usual a PC may stay away before its notice. */
export const PC_AWAY_MARGIN_MS = 2 * 60 * 60_000;
/** Work waits 7 days; a learned notice comes before that, whatever the PC's habits. */
const PC_AWAY_LEARNED_MAX_MS = 6 * 24 * 60 * 60_000;
/** Absences shorter than this (a flap, a quick restart) say nothing about the PC's habits. */
const PC_AWAY_MIN_ABSENCE_MS = 10 * 60_000;
/** A PC that left to install an update counts as away only once the update took this long. */
export const PC_AWAY_UPDATE_GRACE_MS = 60 * 60_000;

type PresenceRow = { state: string; reason: string | null; at: Date };

/**
 * The PC's usual absence, learned from its presence history (specs/pc-away-work/spec.md §6): the
 * 80th percentile of how long it stayed away before it came back. Leaving to install an update
 * never starts an absence, and very short ones are ignored. Null with fewer than
 * PC_AWAY_LEARNED_RETURNS returns.
 */
export function usualPcAbsenceMs(history: readonly PresenceRow[]): number | null {
  const durations: number[] = [];
  let leftAt: number | undefined;
  for (const row of [...history].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (row.state === "online") {
      if (leftAt !== undefined && row.at.getTime() - leftAt >= PC_AWAY_MIN_ABSENCE_MS) {
        durations.push(row.at.getTime() - leftAt);
      }
      leftAt = undefined;
    } else if (!(row.state === "offline" && row.reason === "update")) {
      leftAt ??= row.at.getTime();
    }
  }
  if (durations.length < PC_AWAY_LEARNED_RETURNS) return null;
  durations.sort((a, b) => a - b);
  return durations[Math.ceil(durations.length * 0.8) - 1]!;
}

/** How long this PC may be away, with work waiting for it, before its notice is due. */
export function pcAwayNoticeAfterMs(history: readonly PresenceRow[]): number {
  const usual = usualPcAbsenceMs(history);
  if (usual === null) return PC_AWAY_NOTICE_MS;
  return Math.min(usual + PC_AWAY_MARGIN_MS, PC_AWAY_LEARNED_MAX_MS);
}

/** A registered PC as its row records it (desktop_devices). */
export type PcAwayDevice = { lastSeenAt: Date; state?: string | null; stateReason?: string | null; stateAt?: Date | null };

/**
 * When this PC's absence began for the away notices: when it was last seen, or, when it left to
 * install an update, only once the update has taken longer than PC_AWAY_UPDATE_GRACE_MS.
 */
export function pcAwayFrom(device: PcAwayDevice): Date {
  if (device.state === "offline" && device.stateReason === "update" && device.stateAt) {
    const graceEnds = device.stateAt.getTime() + PC_AWAY_UPDATE_GRACE_MS;
    return new Date(Math.max(device.lastSeenAt.getTime(), graceEnds));
  }
  return device.lastSeenAt;
}

/**
 * From when a registered PC away with work waiting for it needs the person: the same moment its
 * `pc_away` push is due, which "Needs you" also uses (specs/pc-away-work, phase 3).
 */
export function pcAwayNoticeAt(device: PcAwayDevice, history: readonly PresenceRow[]): Date {
  return new Date(pcAwayFrom(device).getTime() + pcAwayNoticeAfterMs(history));
}

/** Waiting PCs, and open notices, looked at per pass. */
const SWEEP_LIMIT = 200;

/** Closed notices stay this long, so a PC still away is not notified twice for one absence. */
const CLOSED_RETENTION_MS = 30 * 24 * 60 * 60_000;

type Deps = { prisma: PrismaClient; notifications: NotificationProvider; now?: Date };

/** The same PC and absence always give the same id, which every channel uses as the notice id. */
export function pcAwayNoticeId(input: {
  userId: string;
  spaceId: string;
  deviceKey: string;
  awaySince: Date | null;
}): string {
  const absence = input.awaySince ? input.awaySince.toISOString() : "never";
  const digest = createHash("sha256")
    .update(`${input.userId}\n${input.spaceId}\n${input.deviceKey}\n${absence}`)
    .digest("hex");
  return `pcaway-${digest.slice(0, 40)}`;
}

/** Shown only with previews on; hidden previews use the fixed copy of each channel. */
export function pcAwayNoticeText(input: { name: string | null; registered: boolean; count: number }) {
  const items = input.count === 1 ? "1 item waits" : `${input.count} items wait`;
  return {
    title: input.name ? `${input.name} is away` : "A PC is away",
    body: input.registered
      ? `${items} for it. Turn it on, or move its Micos to another PC.`
      : `${items} for a PC that has not connected to this account. Move its Micos to another PC.`,
  };
}

/**
 * The job reconciler's step, inside the system context: closes the notices whose PC returned or
 * whose work no longer waits, then sends the ones now due.
 */
export async function sweepPcAwayNotices(deps: Deps): Promise<{ sent: number; closed: number }> {
  const now = deps.now ?? new Date();
  const closed = await closePcAwayNotices(deps, now);
  const sent = await sendPcAwayNotices(deps, now);
  await deps.prisma.pcAwayNotice.deleteMany({
    where: { resolvedAt: { lt: new Date(now.getTime() - CLOSED_RETENTION_MS) } },
  });
  return { sent, closed };
}

async function closePcAwayNotices(deps: Deps, now: Date): Promise<number> {
  const open = await deps.prisma.pcAwayNotice.findMany({
    where: { resolvedAt: null },
    orderBy: { createdAt: "asc" },
    take: SWEEP_LIMIT,
    select: {
      id: true, userId: true, spaceId: true, deviceKey: true, awaySince: true,
      botId: true, threadId: true, sentAt: true,
    },
  });
  let closed = 0;
  for (const notice of open) {
    const device = await deps.prisma.desktopDevice.findUnique({
      where: { spaceId_userId_deviceKey: { spaceId: notice.spaceId, userId: notice.userId, deviceKey: notice.deviceKey } },
      select: { lastSeenAt: true },
    });
    // Seen after the absence began (or registered at last, for a key that never had).
    const returned = device
      ? !notice.awaySince || device.lastSeenAt.getTime() > notice.awaySince.getTime()
      : false;
    const waits = !returned && Boolean(await deps.prisma.run.findFirst({
      where: { userId: notice.userId, spaceId: notice.spaceId, status: "queued", waitingForDevice: notice.deviceKey },
      select: { id: true },
    }));
    if (waits) continue;
    const resolved = await deps.prisma.pcAwayNotice.updateMany({
      where: { id: notice.id, resolvedAt: null },
      data: { resolvedAt: now },
    });
    if (resolved.count !== 1) continue;
    closed += 1;
    if (!notice.sentAt) continue;
    await deps.notifications.dismiss?.({
      userId: notice.userId, spaceId: notice.spaceId, botId: notice.botId, threadId: notice.threadId,
      requestId: notice.id,
    }).catch((error: unknown) => getLogger().warn("pc_away.notice_close_failed", { error: errorName(error) }));
  }
  return closed;
}

async function sendPcAwayNotices(deps: Deps, now: Date): Promise<number> {
  // The partial index on waiting runs keeps this small: queued runs that wait for a named PC.
  // Work of a Mico without a home (ANY_PC) names no PC to tell the person about.
  const waiting = await deps.prisma.$queryRaw<
    Array<{ userId: string; spaceId: string; deviceKey: string; count: number; since: Date | null }>
  >`
    SELECT "userId", "spaceId", "waitingForDevice" AS "deviceKey", count(*)::int AS count, min("waitingSince") AS since
    FROM runs
    WHERE status = 'queued' AND "waitingForDevice" IS NOT NULL AND "waitingForDevice" <> ${ANY_PC}
    GROUP BY "userId", "spaceId", "waitingForDevice"
    ORDER BY min("waitingSince") ASC NULLS LAST
    LIMIT ${SWEEP_LIMIT}`;
  if (!waiting.length) return 0;
  const devices = await deps.prisma.desktopDevice.findMany({
    where: { OR: waiting.map(({ userId, spaceId, deviceKey }) => ({ userId, spaceId, deviceKey })) },
    select: {
      userId: true, spaceId: true, deviceKey: true, name: true, lastSeenAt: true,
      state: true, stateReason: true, stateAt: true,
    },
  });
  const pcKey = (pc: { userId: string; spaceId: string; deviceKey: string }) =>
    `${pc.userId}:${pc.spaceId}:${pc.deviceKey}`;
  const known = new Map(devices.map(device => [pcKey(device), device]));
  // When the absence began. A PC that never registered counts from the oldest work waiting for
  // it; one that left to install an update counts only once the update has taken too long.
  const awayFrom = (pc: (typeof waiting)[number]): Date | null => {
    const device = known.get(pcKey(pc));
    return device ? pcAwayFrom(device) : pc.since;
  };
  // Only PCs away longer than the shortest learned threshold need their history read.
  const candidates = waiting.filter((pc) => {
    const from = awayFrom(pc);
    return known.has(pcKey(pc)) && from !== null && now.getTime() - from.getTime() >= PC_AWAY_MARGIN_MS;
  });
  const history = new Map<string, PresenceRow[]>();
  if (candidates.length) {
    const rows = await deps.prisma.desktopDevicePresence.findMany({
      where: { OR: candidates.map(({ userId, spaceId, deviceKey }) => ({ userId, spaceId, deviceKey })) },
      orderBy: { at: "asc" },
      take: candidates.length * 64,
      select: { userId: true, spaceId: true, deviceKey: true, state: true, reason: true, at: true },
    });
    for (const row of rows) {
      const list = history.get(pcKey(row));
      if (list) list.push(row);
      else history.set(pcKey(row), [row]);
    }
  }
  const due = waiting.flatMap((pc) => {
    const device = known.get(pcKey(pc));
    const from = awayFrom(pc);
    const after = device ? pcAwayNoticeAfterMs(history.get(pcKey(pc)) ?? []) : PC_AWAY_NOTICE_MS;
    if (!from || now.getTime() - from.getTime() < after) return [];
    const awaySince = device?.lastSeenAt ?? null;
    return [{ ...pc, name: device?.name ?? null, awaySince, id: pcAwayNoticeId({ ...pc, awaySince }) }];
  });
  if (!due.length) return 0;
  const noticed = new Set((await deps.prisma.pcAwayNotice.findMany({
    where: { id: { in: due.map(pc => pc.id) } },
    select: { id: true },
  })).map(notice => notice.id));
  let sent = 0;
  for (const pc of due) {
    if (noticed.has(pc.id)) continue;
    if (await sendPcAwayNotice(deps, pc)) sent += 1;
  }
  return sent;
}

async function sendPcAwayNotice(
  deps: Deps,
  pc: { id: string; userId: string; spaceId: string; deviceKey: string; count: number; name: string | null; awaySince: Date | null },
): Promise<boolean> {
  // Nobody to tell: decide again on a later pass, once the person turns notifications on.
  if (deps.notifications.hasPushRecipient && !(await deps.notifications.hasPushRecipient(pc.userId))) return false;
  const first = await deps.prisma.run.findFirst({
    where: { userId: pc.userId, spaceId: pc.spaceId, status: "queued", waitingForDevice: pc.deviceKey },
    orderBy: [{ waitingSince: "asc" }, { id: "asc" }],
    select: { botId: true, threadId: true, thread: { select: { groupId: true, taskBotId: true } } },
  });
  if (!first) return false;
  // Claimed once across workers; the row is also what keeps the absence from notifying again.
  const claimed = await deps.prisma.pcAwayNotice.createMany({
    data: [{
      id: pc.id, userId: pc.userId, spaceId: pc.spaceId, deviceKey: pc.deviceKey,
      awaySince: pc.awaySince, botId: first.botId, threadId: first.threadId,
    }],
    skipDuplicates: true,
  });
  if (claimed.count !== 1) return false;
  const message: NotificationMessage = {
    kind: "pc_away",
    pcAway: { noticeId: pc.id },
    requestId: pc.id,
    ...pcAwayNoticeText({ name: pc.name, registered: Boolean(pc.awaySince), count: pc.count }),
    botId: first.botId,
    threadId: first.threadId,
    ...(first.thread.groupId ? { groupId: first.thread.groupId }
      : first.thread.taskBotId === first.botId ? { taskThreadId: first.threadId } : {}),
  };
  const context: AdapterContext = {
    operationId: `pc-away:${pc.id}`, traceId: pc.id, userId: pc.userId, spaceId: pc.spaceId,
    botId: first.botId, signal: AbortSignal.timeout(20_000),
  };
  try {
    const outcome = deps.notifications.deliver
      ? await deps.notifications.deliver(message, context)
      : (await deps.notifications.send(message, context), "delivered" as const);
    // Not delivered (paused, off, no device left) still counts: one notice per absence at most.
    if (outcome !== "delivered") return false;
    await deps.prisma.pcAwayNotice.updateMany({ where: { id: pc.id }, data: { sentAt: new Date() } });
    getLogger().info("pc_away.notified", { "pc.registered": Boolean(pc.awaySince), "pc.waiting": pc.count });
    return true;
  } catch (error) {
    // The channels were unreachable: release the claim so a later pass tries again.
    await deps.prisma.pcAwayNotice.deleteMany({ where: { id: pc.id, sentAt: null } }).catch(() => undefined);
    getLogger().warn("pc_away.notice_failed", { error: errorName(error) });
    return false;
  }
}

function errorName(error: unknown) {
  return error instanceof Error ? error.name : "unknown";
}
