import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS, type AssistanceView } from "@mycellios/contracts";
import { type PrismaClient } from "@mycellios/db";
import {
  meetingFeedback,
  meetingOffers,
  meetingWindow,
  wakeProactiveMeetings,
} from "./proactive-meetings.js";
import { proactiveEventAccount, readProactiveCalendarWindow } from "./proactive-event-check.js";

vi.mock("./follow-ups.js", () => ({
  followUpsOn: () => true,
  access: async () => ({
    scope: { userId: "user", spaceId: "space", botId: "bot" },
    settings: { commitment: true },
  }),
}));
vi.mock("./proactive-look.js", () => ({ evaluateScheduledLook: async () => ({ run: true }) }));
vi.mock("./proactive-event-check.js", () => ({
  proactiveEventAccount: vi.fn(),
  readProactiveCalendarWindow: vi.fn(),
}));

const accountId = "a".repeat(128);
const now = Date.parse("2026-12-23T08:00:00Z");
const hour = 3_600_000;
const at = (offset: number) => ({ dateTime: new Date(now + offset * hour).toISOString() });
const google = {
  id: "private-provider-id",
  summary: "Revisión",
  status: "confirmed",
  attendees: [{ self: true, responseStatus: "accepted" }, { responseStatus: "needsAction" }],
  description: "secret",
  start: at(6),
  end: at(7),
};
const outlook = {
  id: "outlook-id",
  subject: "Preparación",
  sensitivity: "normal",
  isAllDay: false,
  isCancelled: false,
  responseStatus: { response: "accepted" },
  attendees: [{ emailAddress: { address: "private@example.org" } }],
  start: { dateTime: "2026-12-23T14:30:00.0000000", timeZone: "UTC" },
  end: at(8),
};
const googleWindow = (patch = {}) =>
  meetingWindow("calendar", accountId, { data: { items: [{ ...google, ...patch }] } }, now);
const outlookWindow = (patch = {}) =>
  meetingWindow(
    "outlook_calendar",
    accountId,
    { data: { value: [{ ...outlook, ...patch }] } },
    now,
  );

describe("calendar follow-ups", () => {
  it("keeps only future timed meetings with another person in the next 48 hours", () => {
    for (const patch of [
      { start: at(0) },
      { start: at(48), end: at(49) },
      { start: { date: "2026-12-24" } },
      { end: at(6) },
      { visibility: "private" },
      { visibility: "confidential" },
      { status: "cancelled" },
      { eventType: "focusTime" },
      { transparency: "transparent" },
      { attendees: [{ self: true }] },
      { attendees: [{ resource: true, responseStatus: "accepted" }] },
      { attendees: [{ self: true, responseStatus: "declined" }, { responseStatus: "accepted" }] },
    ])
      expect(googleWindow(patch)).toEqual([]);
    for (const patch of [
      { isAllDay: true },
      { isCancelled: true },
      { sensitivity: "private" },
      { sensitivity: undefined },
      { showAs: "oof" },
      { subject: "Focus time" },
      { responseStatus: { response: "declined" } },
      { attendees: [] },
      { type: "seriesMaster" },
    ])
      expect(outlookWindow(patch)).toEqual([]);
    expect(googleWindow({ start: at(47), end: at(49) })).toHaveLength(1);
  });

  it("projects only title, times and stable fingerprints and distinguishes touching intervals", () => {
    const rows = [...googleWindow(), ...outlookWindow()];
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/secret|private|outlook-id/);
    const conflicts = meetingOffers(rows, now, "UTC");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: "conflict", due: at(6).dateTime });
    expect(conflicts[0]?.sources).toHaveLength(2);
    const adjacent = meetingOffers(
      [...googleWindow(), ...outlookWindow({ start: at(7) })],
      now,
      "UTC",
    );
    expect(adjacent.map((o) => o.kind)).toEqual(["commitment", "commitment"]);
    expect(meetingOffers(rows, now + 8 * hour, "UTC")).toEqual([]);
  });

  it("paces explicit grants, preserves a snooze across rescheduling without a primary and hides revoked grants", async () => {
    const owner = { userId: "user", spaceId: "space" };
    const thread = { ...owner, botId: "bot", threadId: "thread" };
    const proactive = {
      enabled: true,
      every: "daily",
      eventAccounts: [{ source: "calendar", accountId }],
    };
    let row: Record<string, unknown> | null = null;
    const db = {
      routine: {
        findFirst: async () => ({
          ...thread,
          thread,
          id: "routine",
          updatedAt: new Date(now),
          bot: { ...owner, micoPreferences: { proactive } },
        }),
      },
      localMemoryReview: {
        findFirst: async () => row && structuredClone(row),
        findMany: async () => (row ? [structuredClone(row)] : []),
        create: async ({ data }: { data: Record<string, unknown> }) => {
          row = data;
        },
        update: async ({ data }: { data: Record<string, unknown> }) => {
          row = { ...row, ...data };
        },
      },
      $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    } as unknown as PrismaClient;
    vi.mocked(proactiveEventAccount).mockResolvedValue({
      hash: accountId,
      row: {
        id: "c",
        server: undefined,
        provider: "googlecalendar",
        displayName: "Calendar",
        connectorId: "composio",
        providerRef: "ca_owner",
      },
    });
    let event = google;
    vi.mocked(readProactiveCalendarWindow).mockImplementation(async () => ({
      raw: { data: { items: [event] } },
      guard: async () => {},
      hash: accountId,
    }));
    const wake = (time: number) =>
      wakeProactiveMeetings(
        { prisma: db },
        { routineId: "routine", scheduledFor: new Date(time).toISOString() },
        new Date(time),
      );
    const list = async (time: number) => {
      const view = {
        settings: DEFAULT_FOLLOW_UP_SETTINGS,
        zone: "UTC",
        primaryId: null,
        offers: [],
        history: [],
      } as unknown as AssistanceView;
      await meetingFeedback(db, owner, view, time);
      return view;
    };
    proactive.enabled = false;
    await wake(now);
    expect(readProactiveCalendarWindow).not.toHaveBeenCalled();
    proactive.enabled = true;
    await wake(now);
    await wake(now + hour);
    expect(readProactiveCalendarWindow).toHaveBeenCalledTimes(1);
    const view = await list(now + hour);
    const id = view.offers[0]!.id;
    await meetingFeedback(db, owner, view, now + hour, { kind: "rate", id, action: "later" });
    event = { ...google, start: at(8), end: at(9) };
    await wake(now + 2 * hour);
    expect((await list(now + 2 * hour)).offers[0]).toMatchObject({
      id,
      due: at(8).dateTime,
      laterUntil: now + 3 * hour,
    });
    vi.mocked(proactiveEventAccount).mockResolvedValue(null);
    expect((await list(now + 2 * hour)).offers).toEqual([]);
  });
});
