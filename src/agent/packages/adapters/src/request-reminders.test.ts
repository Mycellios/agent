import type { NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import { NotificationSettingsSchema, type NotificationSettings } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import {
  REQUEST_REMINDER_COOLDOWN_MS, REQUEST_REMINDER_DELAY_MS, sweepRequestReminders,
} from "./request-reminders.js";

const now = new Date("2027-01-02T12:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const later = (ms: number) => new Date(now.getTime() + ms);

type Pending = {
  userId: string; spaceId: string; botId: string; threadId: string; runId: string; eventId: string;
  createdAt: Date; groupId: string | null; taskBotId: string | null; taskKey: string | null;
};
type Marker = { id: string; userId: string; spaceId: string; runId: string; eventId: string; createdAt: Date; resolvedAt: Date };

const request = (id: string, values: Partial<Pending> = {}): Pending => ({
  userId: "user-1", spaceId: "space-1", botId: "bot-1", threadId: `thread-${id}`, runId: `run-${id}`,
  eventId: `event-${id}`, createdAt: ago(REQUEST_REMINDER_DELAY_MS), groupId: null, taskBotId: null, taskKey: null,
  ...values,
});

/**
 * The pending rows stand for what the SQL returns (the filters in SQL need the PostgreSQL test);
 * the fake applies only the "already recorded" and cooldown rules to them.
 */
function fixture(pending: Pending[], options: { settings?: Partial<NotificationSettings>; recipient?: boolean } = {}) {
  const markers: Marker[] = [];
  let clock = now;
  const tx = {
    $queryRaw: vi.fn(async (_query: unknown, ids: string[] | string) =>
      Array.isArray(ids) ? pending.filter(row => ids.includes(row.eventId)) : []),
    notificationRequest: {
      deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
        for (const marker of [...markers]) if (where.id.in.includes(marker.id)) markers.splice(markers.indexOf(marker), 1);
      }),
      createMany: vi.fn(async (args: { data: Marker[] }) => {
        const fresh = args.data.filter((row) =>
          !markers.some((marker) => marker.runId === row.runId && marker.eventId === row.eventId));
        markers.push(...fresh);
        return { count: fresh.length };
      }),
    },
  };
  const prisma = {
    notificationRequest: tx.notificationRequest,
    $queryRaw: vi.fn(async () => pending.filter((row) =>
      !markers.some((marker) => marker.runId === `reminder:${row.runId}` && marker.eventId === row.eventId)
      && !markers.some((marker) => marker.userId === row.userId && marker.spaceId === row.spaceId
        && marker.createdAt.getTime() > clock.getTime() - REQUEST_REMINDER_COOLDOWN_MS))),
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  } as unknown as PrismaClient;
  const deliver = vi.fn(async (_message: NotificationMessage) => "delivered" as "delivered" | "undeliverable");
  const notifications = {
    deliver, hasPushRecipient: vi.fn(async () => options.recipient ?? true),
  } as unknown as NotificationProvider;
  const settings = NotificationSettingsSchema.parse(options.settings ?? {});
  const sweep = (at = now) => {
    clock = at;
    return sweepRequestReminders({ prisma, notifications, settings: async () => settings, now: at });
  };
  return { sweep, deliver, markers };
}

describe("sweepRequestReminders", () => {
  it("sends one notice for the batch and never repeats it", async () => {
    const { sweep, deliver, markers } = fixture([
      request("1"), request("2", { botId: "bot-2" }),
    ]);

    expect(await sweep()).toEqual({ sent: 1 });
    expect(await sweep(later(REQUEST_REMINDER_COOLDOWN_MS + 1))).toEqual({ sent: 0 });

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![0]).toMatchObject({
      kind: "help", title: "Mycellios", body: "2 requests are still waiting for your answer.",
      threadId: "thread-1", requestReminder: { count: 2 },
    });
    expect(markers).toHaveLength(2);
    expect(markers.every((marker) => marker.resolvedAt !== null)).toBe(true);
  });

  it("leaves a fresh question out of a due batch", async () => {
    const { sweep, markers } = fixture([request("1"), request("2", { createdAt: ago(60_000) })]);
    expect(await sweep()).toEqual({ sent: 1 });
    expect(markers.map(row => row.runId)).toEqual(["reminder:run-1"]);
  });

  it("waits until the oldest request is due", async () => {
    const { sweep, deliver, markers } = fixture([request("1", { createdAt: ago(REQUEST_REMINDER_DELAY_MS - 1) })]);

    expect(await sweep()).toEqual({ sent: 0 });
    expect(deliver).not.toHaveBeenCalled();
    expect(markers).toHaveLength(0);
  });

  it("holds a later batch until the cooldown ends", async () => {
    const pending = [request("1")];
    const { sweep, deliver } = fixture(pending);
    await sweep();
    pending.push(request("2", { createdAt: ago(REQUEST_REMINDER_DELAY_MS) }));

    expect(await sweep(later(REQUEST_REMINDER_COOLDOWN_MS - 1))).toEqual({ sent: 0 });
    expect(await sweep(later(REQUEST_REMINDER_COOLDOWN_MS + 1))).toEqual({ sent: 1 });
    expect(deliver.mock.calls[1]![0]).toMatchObject({ threadId: "thread-2", requestReminder: { count: 1 } });
  });

  it("keeps each account and Space apart", async () => {
    const { sweep, deliver } = fixture([
      request("1"), request("2", { spaceId: "space-2" }), request("3", { userId: "user-2" }),
    ]);

    expect(await sweep()).toEqual({ sent: 3 });
    expect(deliver.mock.calls.map(([message]) => [message.threadId, message.body])).toEqual([
      ["thread-1", "1 request is still waiting for your answer."],
      ["thread-2", "1 request is still waiting for your answer."],
      ["thread-3", "1 request is still waiting for your answer."],
    ]);
  });

  it("leaves a muted Mico out of the batch", async () => {
    const { sweep, deliver, markers } = fixture(
      [request("1", { botId: "muted" }), request("2")],
      { settings: { bots: { muted: "off" } } },
    );

    await sweep();

    expect(deliver.mock.calls[0]![0]).toMatchObject({ threadId: "thread-2", requestReminder: { count: 1 } });
    expect(markers.map((marker) => marker.runId)).toEqual(["reminder:run-2"]);
  });

  it.each([
    ["switched off", { level: "off" as const }],
    ["paused", { mutedUntil: later(60_000).toISOString() }],
  ])("sends nothing while notifications are %s", async (_name, settings) => {
    const { sweep, deliver, markers } = fixture([request("1")], { settings });

    expect(await sweep()).toEqual({ sent: 0 });
    expect(deliver).not.toHaveBeenCalled();
    expect(markers).toHaveLength(0);
  });

  it("records nothing while there is no device to tell", async () => {
    const { sweep, deliver, markers } = fixture([request("1")], { recipient: false });

    await sweep();

    expect(deliver).not.toHaveBeenCalled();
    expect(markers).toHaveLength(0);
  });

  it("releases the claim only after a definitive rejection", async () => {
    const { sweep, deliver, markers } = fixture([request("1")]);
    deliver.mockResolvedValueOnce("undeliverable");
    expect(await sweep()).toEqual({ sent: 0 });
    expect(markers).toHaveLength(0);
    expect(await sweep()).toEqual({ sent: 1 });
  });

  it("does not repeat a failed send", async () => {
    const { sweep, deliver } = fixture([request("1")]);
    deliver.mockRejectedValueOnce(new Error("unavailable"));

    expect(await sweep()).toEqual({ sent: 0 });
    expect(await sweep(later(REQUEST_REMINDER_COOLDOWN_MS + 1))).toEqual({ sent: 0 });
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});
