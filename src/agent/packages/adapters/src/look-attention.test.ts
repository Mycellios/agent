import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import {
  connectorSource,
  currentLook,
  immediateLook,
  lookMayNotify,
  lookReceipt,
} from "./look-attention.js";

const run = { id: "look1", spaceId: "s", botId: "b", threadId: "t", userId: "u", routineId: "r" };
const now = new Date("2026-12-27T09:00:00Z");

describe("scheduled attention", () => {
  it("limits deadlines to the next four hours and never interprets prose as urgency", () => {
    for (const dueAt of ["now!", "2026-12-27T11:00", "2026-12-27T09:00Z", "2026-12-27T13:01Z"])
      expect(immediateLook({ attention: "deadline", dueAt }, +now)).toBe(false);
    expect(immediateLook({ attention: "deadline", dueAt: "2026-12-27T14:00+01:00" }, +now)).toBe(
      true,
    );
    expect(immediateLook({ attention: "immediate_risk" }, +now)).toBe(true);
    expect(immediateLook({ title: "URGENT" }, +now)).toBe(false);
  });

  it("coalesces equivalent messages but admits a newly urgent decision once", async () => {
    const previous = lookReceipt("New   invitation", false);
    const tx = {
      user: { findUnique: async () => ({ micoDefaults: {} }) },
      routine: { findFirst: async () => ({ id: "r" }) },
      event: { findMany: vi.fn(async () => [{ payload: previous }]) },
    };
    const next = lookReceipt("new invitation", true, "gmail");
    expect(await currentLook(tx as never, run, lookReceipt("New invitation ", false), now)).toBe(
      false,
    );
    expect(await currentLook(tx as never, run, next, now)).toBe(true);
    tx.event.findMany.mockResolvedValue([{ payload: next }]);
    expect(await currentLook(tx as never, run, next, now)).toBe(false);
    expect(await currentLook(tx as never, run, lookReceipt("Different", false), now)).toBe(true);
  });

  it("withholds both a late result and its interruption after pause or unreadable defaults", async () => {
    for (const micoDefaults of [
      { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } },
      { future: true },
    ]) {
      const db = {
        user: { findUnique: async () => ({ micoDefaults }) },
        routine: { findFirst: async () => ({ id: "r" }) },
      };
      expect(await currentLook(db as never, run, lookReceipt("Update", true), now)).toBe(false);
      expect(await lookMayNotify(db as never, run)).toBe(false);
    }
  });

  it("keeps a muted result private without sending an alert", async () => {
    const db = {
      user: { findUnique: async () => ({ micoDefaults: { followUpAlerts: false } }) },
      routine: { findFirst: async () => ({ id: "r" }) },
      event: { findMany: async () => [] },
    };
    expect(await currentLook(db as never, run, lookReceipt("Update", true), now)).toBe(true);
    expect(await lookMayNotify(db as never, run)).toBe(false);
  });

  it("retains only the recognized connectors and respects held-back and paused looks", async () => {
    expect(connectorSource(undefined, "GMAIL_FETCH_EMAILS")).toBe("gmail");
    expect(connectorSource(undefined, "mcp__personal__jmail_sender_read_thread")).toBe("jmail");
    expect(connectorSource(undefined, "jarvis_chat_incoming")).toBe("jchat");
    expect(lookReceipt("Decision", false, "jchat").notice).toBe("look:today:jchat");
    expect(connectorSource("gmail", "GOOGLECALENDAR_EVENTS_LIST")).toBe("multiple");
    expect(connectorSource(undefined, "OUTLOOK_LIST_MESSAGES")).toBe("outlook_mail");
    expect(connectorSource(undefined, "OUTLOOK_LIST_EVENTS")).toBe("outlook_calendar");
    expect(connectorSource("outlook_calendar", "OUTLOOK_LIST_MESSAGES")).toBe("multiple");
    expect(connectorSource(undefined, "OUTLOOK_UNKNOWN")).toBeUndefined();
    expect(connectorSource(undefined, "demo_read")).toBeUndefined();
    const rows = [1, 2].map((n) => ({
      id: String(n),
      botId: run.botId,
      kind: "raised_look",
      feedback: "not_useful",
      itemKey: `look:${n}`,
      itemSince: new Date(),
      feedbackAt: new Date(),
      updatedAt: new Date(),
    }));
    const db = {
      user: { findUnique: async () => ({ micoDefaults: {}, timezone: "UTC" }) },
      localMemoryReview: { findFirst: async () => null },
      routine: { findFirst: vi.fn(async (): Promise<object | null> => ({ id: "r" })) },
      needsYouItemState: { findMany: vi.fn(async () => rows) },
    };
    expect(await lookMayNotify(db as never, run, now)).toBe(false);
    db.needsYouItemState.findMany.mockResolvedValue([]);
    expect(await lookMayNotify(db as never, run, now)).toBe(true);
    expect(await lookMayNotify(db as never, run, new Date("2026-12-27T08:59:59Z"))).toBe(false);
    expect(await lookMayNotify(db as never, run, new Date("2026-12-27T19:00:00Z"))).toBe(false);
    db.routine.findFirst.mockResolvedValue(null);
    expect(await lookMayNotify(db as never, run)).toBe(false);
  });
});
