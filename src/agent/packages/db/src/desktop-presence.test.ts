import { describe, expect, it, vi } from "vitest";
import {
  DESKTOP_PRESENCE_HISTORY_LIMIT,
  DESKTOP_PRESENCE_HISTORY_MS,
  recordDesktopPresence,
} from "./desktop-presence.js";

function fakeDb(count: number, beyond: { id: string }[] = []) {
  return {
    desktopDevice: { updateMany: vi.fn(async () => ({ count })) },
    desktopDevicePresence: {
      create: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      findMany: vi.fn(async () => beyond),
    },
  };
}

const at = new Date("2026-12-05T20:00:00.000Z");
const pc = { spaceId: "space-1", userId: "user-1", deviceKey: "a".repeat(64) };

describe("recordDesktopPresence", () => {
  it("updates only a registered PC whose state or reason changed, never back in time", async () => {
    const db = fakeDb(1);
    await expect(recordDesktopPresence(db as never, { ...pc, state: "offline", reason: "update", at })).resolves.toBe(true);
    expect(db.desktopDevice.updateMany).toHaveBeenCalledWith({
      where: {
        ...pc,
        AND: [
          { OR: [{ stateAt: null }, { stateAt: { lte: at } }] },
          {
            OR: [
              { state: null },
              { state: { not: "offline" } },
              { OR: [{ stateReason: null }, { stateReason: { not: "update" } }] },
            ],
          },
        ],
      },
      data: { state: "offline", stateReason: "update", stateAt: at },
    });
    expect(db.desktopDevicePresence.create).toHaveBeenCalledWith({
      data: { ...pc, state: "offline", reason: "update", at },
    });
  });

  it("keeps a reason only for an offline PC", async () => {
    const db = fakeDb(1);
    await recordDesktopPresence(db as never, { ...pc, state: "away", reason: "sleep", at });
    const update = (db.desktopDevice.updateMany.mock.calls[0] as unknown as [{ where: { AND: unknown[] }; data: unknown }])[0];
    expect(update.data).toEqual({ state: "away", stateReason: null, stateAt: at });
    expect(update.where.AND[1]).toEqual({
      OR: [{ state: null }, { state: { not: "away" } }, { stateReason: { not: null } }],
    });
    expect(db.desktopDevicePresence.create).toHaveBeenCalledWith({ data: { ...pc, state: "away", reason: null, at } });
  });

  it("writes no history when nothing changed or the PC never registered", async () => {
    const db = fakeDb(0);
    await expect(recordDesktopPresence(db as never, { ...pc, state: "online", at })).resolves.toBe(false);
    expect(db.desktopDevicePresence.create).not.toHaveBeenCalled();
    expect(db.desktopDevicePresence.deleteMany).not.toHaveBeenCalled();
  });

  it("trims history older than 30 days and beyond the newest 60", async () => {
    const db = fakeDb(1, [{ id: "old-1" }, { id: "old-2" }]);
    await recordDesktopPresence(db as never, { ...pc, state: "online", at });
    expect(db.desktopDevicePresence.deleteMany).toHaveBeenNthCalledWith(1, {
      where: { ...pc, at: { lt: new Date(at.getTime() - DESKTOP_PRESENCE_HISTORY_MS) } },
    });
    expect(db.desktopDevicePresence.findMany).toHaveBeenCalledWith({
      where: pc,
      orderBy: [{ at: "desc" }, { id: "desc" }],
      skip: DESKTOP_PRESENCE_HISTORY_LIMIT,
      take: DESKTOP_PRESENCE_HISTORY_LIMIT,
      select: { id: true },
    });
    expect(db.desktopDevicePresence.deleteMany).toHaveBeenNthCalledWith(2, { where: { id: { in: ["old-1", "old-2"] } } });
  });
});
