import type { PrismaClient } from "./client.js";

/**
 * A PC's presence (specs/pc-away-work/spec.md §5): `online`, `offline` when it said why it
 * left (or an older Desktop released without a reason), `away` when its lease expired silently.
 */
export const DESKTOP_PRESENCE_STATES = ["online", "offline", "away"] as const;
export type DesktopPresenceState = (typeof DESKTOP_PRESENCE_STATES)[number];
/** The newest transitions kept per PC. */
export const DESKTOP_PRESENCE_HISTORY_LIMIT = 60;
/** Transitions older than this are removed. */
export const DESKTOP_PRESENCE_HISTORY_MS = 30 * 24 * 60 * 60_000;

export type DesktopPresenceTransition = {
  spaceId: string;
  userId: string;
  deviceKey: string;
  state: DesktopPresenceState;
  /** Only an offline PC has a reason (quit, update or sleep). */
  reason?: string | null;
  at: Date;
};

type PresenceDb = Pick<PrismaClient, "desktopDevice" | "desktopDevicePresence">;

/**
 * Records a transition of a PC this account registered, in the caller's tenant context. The PC's
 * row changes only when its state or reason does and never goes back in time; only then is a
 * history row added and the history trimmed. Returns whether it was a transition.
 */
export async function recordDesktopPresence(db: PresenceDb, input: DesktopPresenceTransition): Promise<boolean> {
  const reason = input.state === "offline" ? input.reason ?? null : null;
  const device = { spaceId: input.spaceId, userId: input.userId, deviceKey: input.deviceKey };
  const changed = await db.desktopDevice.updateMany({
    where: {
      ...device,
      AND: [
        { OR: [{ stateAt: null }, { stateAt: { lte: input.at } }] },
        {
          OR: [
            { state: null },
            { state: { not: input.state } },
            reason === null
              ? { stateReason: { not: null } }
              : { OR: [{ stateReason: null }, { stateReason: { not: reason } }] },
          ],
        },
      ],
    },
    data: { state: input.state, stateReason: reason, stateAt: input.at },
  });
  if (changed.count === 0) return false;
  await db.desktopDevicePresence.create({ data: { ...device, state: input.state, reason, at: input.at } });
  await db.desktopDevicePresence.deleteMany({
    where: { ...device, at: { lt: new Date(input.at.getTime() - DESKTOP_PRESENCE_HISTORY_MS) } },
  });
  const beyond = await db.desktopDevicePresence.findMany({
    where: device,
    orderBy: [{ at: "desc" }, { id: "desc" }],
    skip: DESKTOP_PRESENCE_HISTORY_LIMIT,
    take: DESKTOP_PRESENCE_HISTORY_LIMIT,
    select: { id: true },
  });
  if (beyond.length) await db.desktopDevicePresence.deleteMany({ where: { id: { in: beyond.map((row) => row.id) } } });
  return true;
}
