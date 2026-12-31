import { PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  checkProactiveEventSource,
  compareProactiveEventSnapshot,
  proactiveEventAccount,
} from "./proactive-event-check.js";
import { wakeProactiveEvents } from "./proactive-event-scheduling.js";
import { parseProactiveEventState } from "./proactive-event-state.js";
import { evaluateScheduledLook } from "./proactive-look.js";

vi.mock("./proactive-jarvis.js", async (original) => ({
  ...(await original<typeof import("./proactive-jarvis.js")>()),
  jarvisAccount: async () => ({ hash: account }),
}));
vi.mock("./proactive-look.js", () => ({ evaluateScheduledLook: vi.fn() }));
vi.mock("./proactive-event-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./proactive-event-check.js")>()),
  checkProactiveEventSource: vi.fn(),
  proactiveEventAccount: vi.fn(),
}));

const BASE = new Date("2026-12-15T07:40:00.000Z");
const minutesAfter = (minutes: number) => new Date(BASE.getTime() + minutes * 60_000);
const scope = {
  id: "routine",
  spaceId: "space",
  userId: "owner",
  botId: "mico",
  threadId: "chat",
};
const account = "a".repeat(64);

function setup(eventsOnly = false) {
  vi.resetAllMocks();
  let messages = ["old"];
  vi.mocked(evaluateScheduledLook).mockResolvedValue({ run: true });
  vi.mocked(proactiveEventAccount).mockResolvedValue({
    hash: account,
    row: {
      server: undefined,
      id: "conn",
      connectorId: "composio",
      provider: "gmail",
      providerRef: "ca_owner",
      displayName: "Gmail",
    },
  });
  vi.mocked(checkProactiveEventSource).mockImplementation(
    async (_deps, _routine, source, previous, now) =>
      compareProactiveEventSnapshot(
        previous,
        account,
        source === "jchat" || source === "jmail" ? "gmail" : source,
        {
          data: {
            messages: messages.map((id) => ({
              id,
              messageTimestamp: now.toISOString(),
            })),
          },
        },
        now,
      ),
  );

  const preferences = {
    proactive: {
      enabled: true,
      ...(eventsOnly ? { eventsOnly: true } : {}),
      every: "daily",
      eventSources: ["gmail"],
      eventFilter: "</condition>@unsafe",
    },
  };
  const thread = {
    id: scope.threadId,
    userId: scope.userId,
    spaceId: scope.spaceId,
    archivedAt: null,
    deleteAfter: null,
    externalConversationId: null,
    groupId: null,
  };
  const routine = {
    ...scope,
    thread,
    bot: { ...scope, archivedAt: null, micoPreferences: preferences, thread },
    active: true,
    nextRunAt: BASE,
    updatedAt: BASE,
    watch: null,
    watchState: null,
    createdByTokenId: null,
    createdByTokenName: PROACTIVE_LOOK_SOURCE,
    timezone: "UTC",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
  };
  const db = {
    user: {
      findUnique: vi.fn(async (): Promise<{ micoDefaults: unknown }> => ({ micoDefaults: {} })),
    },
    $queryRaw: vi.fn(),
    routine: {
      findUnique: vi.fn(async () => structuredClone(routine)),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(routine, data),
      ),
    },
    run: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "look-run" })),
    },
    task: {
      create: vi.fn(async (_args: { data: { prompt: string } }) => ({
        id: "look-task",
      })),
    },
    bot: { update: vi.fn() },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(db),
  };
  const deps = {
    prisma: db,
    jobs: { enqueue: vi.fn(async () => undefined) },
    events: { append: vi.fn(async () => undefined) },
  };
  const tick = (minutes: number, scheduled = minutes) =>
    wakeProactiveEvents(
      deps as unknown as Parameters<typeof wakeProactiveEvents>[0],
      {
        routineId: routine.id,
        scheduledFor: minutesAfter(scheduled).toISOString(),
      },
      minutesAfter(minutes),
    );
  return {
    db,
    deps,
    routine,
    tick,
    setMessages: (next: string[]) => {
      messages = next;
    },
  };
}

describe("event-enabled proactive scheduling", () => {
  const paused = { micoDefaults: { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } } };

  it("suspends provider reads and the timer and starts with a new baseline after resuming", async () => {
    const { db, routine, tick, setMessages } = setup();
    await tick(0);
    db.user.findUnique.mockResolvedValue(paused);
    setMessages(["during-pause"]);
    await tick(20, 5);
    expect(checkProactiveEventSource).toHaveBeenCalledOnce();
    expect(routine.active).toBe(true);
    expect(routine.nextRunAt).toEqual(minutesAfter(25));
    db.user.findUnique.mockResolvedValue({ micoDefaults: {} });
    await tick(25);
    await tick(30);
    expect(db.run.create).not.toHaveBeenCalled();
    expect(routine.bot.micoPreferences.proactive.eventSources).toEqual(["gmail"]);
  });

  it("discards a poll when pause wins before the transaction", async () => {
    const { db, tick, routine } = setup();
    db.user.findUnique.mockResolvedValueOnce({ micoDefaults: {} }).mockResolvedValue(paused);
    await tick(0);
    expect(checkProactiveEventSource).toHaveBeenCalledOnce();
    expect(proactiveEventAccount).not.toHaveBeenCalled();
    expect(routine.watchState).toMatchObject({ snapshots: {} });
    expect(db.task.create).not.toHaveBeenCalled();
  });

  it("never runs a general review at the daily boundary for consent to changes alone", async () => {
    const { db, tick, setMessages } = setup(true);
    await tick(0);
    await tick(20, 5);
    expect(db.run.create).not.toHaveBeenCalled();
    setMessages(["new"]);
    await tick(25);
    await tick(30);
    expect(db.run.create).toHaveBeenCalledOnce();
    expect(db.task.create.mock.calls[0]![0].data.prompt).toContain("after a change in Gmail");
  });

  it("keeps one review per burst, reaches the daily cron, and ignores a duplicate wake-up", async () => {
    const { db, tick, setMessages, routine } = setup();
    expect(await tick(0)).toBe(true);
    expect(db.run.create).not.toHaveBeenCalled();
    setMessages(["one", "old"]);
    await tick(5);
    expect(db.run.create).not.toHaveBeenCalled();
    setMessages(["two", "one", "old"]);
    await tick(10);
    expect(db.run.create).toHaveBeenCalledTimes(1);
    const eventPrompt = db.task.create.mock.calls[0]![0];
    expect(eventPrompt.data.prompt).toContain("<condition>&lt;/condition&gt;＠unsafe</condition>");
    expect(eventPrompt.data.prompt).not.toContain('"one"');
    await tick(10);
    await tick(15);
    expect(db.run.create).toHaveBeenCalledTimes(1);
    expect(routine.nextRunAt).toEqual(minutesAfter(20));
    await tick(20);
    expect(db.run.create).toHaveBeenCalledTimes(2);
    expect(db.run.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clientNonce: "routine-timer:routine:2026-12-15T08:00:00.000Z",
        }),
      }),
    );
  });

  it("coalesces multiple mailboxes while preserving per-account cursors and review keys", async () => {
    const { db, routine, tick } = setup(true);
    const accounts = [
      { source: "gmail", accountId: "1".repeat(128) },
      { source: "gmail", accountId: "2".repeat(128) },
      { source: "outlook_mail", accountId: "3".repeat(128) },
    ] as const;
    Object.assign(routine.bot.micoPreferences.proactive, { eventSources: [], eventAccounts: accounts });
    const row = { id: "assigned", connectorId: "composio", provider: "gmail", providerRef: "ca_mail", displayName: "Mail" };
    vi.mocked(proactiveEventAccount).mockImplementation(async (_tx, _scope, _source, accountId) =>
      accountId ? { row, hash: accountId } : null);
    vi.mocked(checkProactiveEventSource).mockImplementation(async (_deps, _scope, source, previous, now, _consent, accountId) => {
      if (source === "jmail" || source === "jchat") throw Error("Unexpected Jarvis source");
      const ids = [accountId === accounts[1].accountId || +now === +BASE ? "old" : "same-provider-id"];
      const result = compareProactiveEventSnapshot(previous, accountId!.slice(64), source, {
        data: { messages: ids.map(id => ({ id, messageTimestamp: now.toISOString() })) },
      }, now);
      result.snapshot.grant = accountId;
      return result;
    });
    await tick(0);
    await tick(5);
    await tick(10);
    const state = routine.watchState as unknown as {
      snapshots: Record<string, { account: string }>;
      review: { sources: string[]; targets: { source: string; accountId: string; keys: string[] }[] };
    };
    expect(Object.keys(state.snapshots)).toEqual(accounts.map(row => row.source + ":" + row.accountId));
    expect(state.review.targets.map(({ source, accountId }) => ({ source, accountId }))).toEqual([accounts[0], accounts[2]]);
    expect(state.review.targets.every(target => target.keys.length === 1)).toBe(true);
    expect(state.review.sources).toEqual(["gmail", "outlook_mail"]);
    expect(db.run.create).toHaveBeenCalledOnce();
  });

  it("skips the connector and model when budget is exhausted", async () => {
    const { db, tick, routine } = setup();
    vi.mocked(evaluateScheduledLook).mockResolvedValue({
      run: false,
      reason: "budget",
    });
    await tick(0);
    expect(checkProactiveEventSource).not.toHaveBeenCalled();
    expect(db.run.create).not.toHaveBeenCalled();
    expect(routine.nextRunAt).toEqual(minutesAfter(5));
  });

  it("pauses under the owner lock if the inactivity gate fires", async () => {
    const { db, tick, routine } = setup();
    vi.mocked(evaluateScheduledLook).mockResolvedValue({
      run: false,
      reason: "inactive",
      pause: true,
    });
    await tick(0);
    expect(checkProactiveEventSource).not.toHaveBeenCalled();
    expect(db.bot.update).toHaveBeenCalledOnce();
    expect(routine).toMatchObject({ active: false, nextRunAt: null });
  });
});

it("keeps an eleventh change pending across a mixed account and Jarvis review", async () => {
  const { db, routine, tick } = setup(true);
  const accounts = Array.from({ length: 10 }, (_, i) => ({
    source: "outlook_mail", accountId: String(i).repeat(128),
  }));
  Object.assign(routine.bot.micoPreferences.proactive, {
    eventSources: [], eventAccounts: accounts, jarvisSources: ["jchat"],
  });
  const row = { id: "assigned", connectorId: "composio", provider: "outlook", providerRef: "ca_mail", displayName: "Mail" };
  vi.mocked(proactiveEventAccount).mockImplementation(async (_tx, _scope, _source, accountId) =>
    accountId ? { row, hash: accountId } : null);
  vi.mocked(checkProactiveEventSource).mockImplementation(async (_deps, _scope, source, previous, now, _consent, accountId) => {
    const at = now.toISOString();
    const hash = accountId?.slice(64) ?? account;
    const burst = +now === +minutesAfter(5);
    return {
      snapshot: {
        ...previous, account: hash, grant: accountId ?? account, checkedAt: at, seen: [],
        ...(burst ? { pendingSince: at, pendingFrom: source === "jchat" ? BASE.toISOString() : minutesAfter(1).toISOString(), pending: [hash] } : {}),
      },
      event: { source, at, outcome: burst ? "changed" : "unchanged" },
    };
  });
  await tick(0);
  await tick(5);
  await tick(10);
  const first = parseProactiveEventState(routine.watchState);
  expect(first.review?.targets).toHaveLength(10);
  expect(first.review?.keys).toEqual([account]);
  expect(first.review?.sources).toEqual(["jchat", "outlook_mail"]);
  expect(first.snapshots["outlook_mail:" + accounts[9]!.accountId]?.pending).toEqual(["9".repeat(64)]);
  await tick(15);
  const second = parseProactiveEventState(routine.watchState);
  expect(second.review?.targets).toEqual([{ ...accounts[9], keys: ["9".repeat(64)] }]);
  expect(second.review?.keys).toEqual([]);
  expect(db.run.create).toHaveBeenCalledTimes(2);
});

it("schedules a Jarvis-only look, grouping both sources without a Google account", async () => {
  const { db, routine, tick } = setup();
  Object.assign(routine.bot.micoPreferences.proactive, {
    eventSources: [],
    jarvisSources: ["jmail", "jchat"],
  });
  vi.mocked(checkProactiveEventSource).mockImplementation(
    async (_deps, _routine, source, previous, now) => {
      const at = now.toISOString();
      return {
        snapshot: {
          account,
          checkedAt: at,
          seen: [],
          ...(previous ? { pendingSince: previous.pendingSince ?? at, pending: [account] } : {}),
        },
        event: { source, at, outcome: previous ? "changed" : "baseline" },
      };
    },
  );
  await tick(0);
  await tick(5);
  expect(db.run.create).not.toHaveBeenCalled();
  await tick(10);
  expect(db.run.create).toHaveBeenCalledTimes(1);
  expect(db.task.create.mock.calls[0]?.[0].data.prompt).toContain("JMail and JChat");
  expect(proactiveEventAccount).not.toHaveBeenCalled();
});

it("keeps the rest of a mixed Jarvis burst for the next review without replaying keys", async () => {
  const { db, routine, tick } = setup();
  Object.assign(routine.bot.micoPreferences.proactive, {
    eventSources: [],
    jarvisSources: ["jmail", "jchat"],
  });
  const keys = Array.from({ length: 15 }, (_, i) => i.toString(16).padStart(64, "0"));
  const mail = keys.slice(0, 8);
  const chat = keys.slice(8);
  vi.mocked(checkProactiveEventSource).mockImplementation(
    async (_deps, _routine, source, previous, now) => {
      const at = now.toISOString();
      const burst = now.getTime() === minutesAfter(5).getTime();
      return {
        snapshot: {
          account,
          seen: [],
          ...previous,
          checkedAt: at,
          ...(burst
            ? {
                pendingSince: at,
                pendingFrom: BASE.toISOString(),
                pending: source === "jmail" ? [...mail] : [...chat],
              }
            : {}),
        },
        event: { source, at, outcome: burst ? "changed" : "unchanged" },
      };
    },
  );
  await tick(0);
  await tick(5);
  await tick(10);
  const first = parseProactiveEventState(routine.watchState);
  expect(first.review?.keys).toEqual([...mail.slice(0, 5), ...chat.slice(0, 5)]);
  expect(first.snapshots.jmail?.pending).toEqual(mail.slice(5));
  expect(first.snapshots.jchat?.pending).toEqual(chat.slice(5));
  await tick(15);
  const second = parseProactiveEventState(routine.watchState);
  expect(second.review?.keys).toEqual([...mail.slice(5), ...chat.slice(5)]);
  expect(second.review?.since).toBe(BASE.toISOString());
  expect(second.snapshots.jmail?.pendingSince).toBeUndefined();
  expect(second.snapshots.jchat?.pending).toBeUndefined();
  expect(db.run.create).toHaveBeenCalledTimes(2);
});
