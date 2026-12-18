import type { MorningBriefSetting, NeedsYouItem } from "@mycellios/contracts";
import {
  MORNING_BRIEF_IDLE_MS,
  MORNING_BRIEF_PROMPT,
  MORNING_BRIEF_ROUTINE_NAME,
  MORNING_BRIEF_SOURCE,
  morningBriefRunNonce,
} from "@mycellios/core";
import { morningBriefFingerprint, morningBriefJitterMinute } from "@mycellios/core/node/morning-brief-hash";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimMorningBriefRun,
  evaluateMorningBrief,
  loadMorningBriefContext,
  morningBriefStatus,
  prepareMorningBriefTurn,
  queueManualMorningBrief,
  updateMorningBrief,
} from "./morning-brief.js";
import { needsYouView } from "./needs-you-state.js";
import { classifyManagedRoutineRun } from "./proactive-look.js";

vi.mock("./needs-you-state.js", () => ({ needsYouView: vi.fn() }));

const on = { MYCELLIOS_CHIEF_OF_STAFF: "true", MYCELLIOS_MORNING_BRIEF: "true" };
const person = { spaceId: "s1", userId: "u1" };
// Monday 2026-12-14 08:05 in Madrid.
const NOW = new Date("2026-12-14T07:05:00.000Z");
const DAY = 24 * 3_600_000;

type Routine = {
  id: string; botId: string; spaceId: string; userId: string; active: boolean; createdAt: Date;
  createdByTokenName: string | null; createdByTokenId: string | null; timezone: string; crons: string[]; nextRunAt: Date | null;
  name?: string; threadId?: string | null; prompt?: string;
};
type RunRow = {
  id: string; routineId: string | null; status: string; createdAt: Date; clientNonce: string | null; quiet: boolean;
  userId: string; spaceId: string; botId: string; trigger: string; threadId?: string;
};
const runRow = (patch: Partial<RunRow>): RunRow => ({
  id: "run-x", routineId: "r1", status: "completed", createdAt: NOW, clientNonce: null, quiet: false,
  userId: "u1", spaceId: "s1", botId: "b1", trigger: "routine", ...patch,
});

const item = (patch: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  key: "run:r1", kind: "question", level: "now", botId: "b1", botName: "Ana", botColor: "green",
  detail: "Which supplier?", count: 1, since: "2026-12-13T07:00:00.000Z", threadId: null, ...patch,
});
const setting = (patch: Partial<MorningBriefSetting> = {}): MorningBriefSetting => ({ enabled: true, hour: 8, days: "weekdays", ...patch });

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key];
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; notIn?: unknown[]; gte?: Date; startsWith?: string; endsWith?: string; not?: unknown };
      if (c.in) return c.in.includes(value);
      if (c.notIn) return !c.notIn.includes(value);
      if (c.gte) return value instanceof Date && value >= c.gte;
      if (c.startsWith !== undefined || c.endsWith !== undefined) {
        return typeof value === "string" && value.startsWith(c.startsWith ?? "") && value.endsWith(c.endsWith ?? "");
      }
      return true;
    }
    if (condition === null) return value === null || value === undefined;
    if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
    return value === condition;
  });
}

/** In-memory Micos, routines and runs of one person; every mock resolves (none rejects). */
function world(start: {
  bots?: Record<string, unknown>;
  routines?: Partial<Routine>[];
  runs?: RunRow[];
  timezone?: string | null;
  role?: string | null;
  activity?: Date | null;
  /** Agent engine per Mico (default pi). */
  engines?: Record<string, string>;
  /** Micos without a main chat. */
  noChat?: string[];
} = {}) {
  const db = {
    bots: new Map(Object.entries(start.bots ?? { b1: {} }).map(([id, prefs]) => [id, structuredClone(prefs)])),
    routines: (start.routines ?? []).map((row, index) => ({
      id: `r${index + 1}`, botId: "b1", spaceId: "s1", userId: "u1", active: true, createdAt: new Date(NOW.getTime() - DAY * (index + 1)),
      createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null, timezone: "Europe/Madrid", crons: ["7 8 * * 1-5"], nextRunAt: null, ...row,
    })) as Routine[],
    runs: start.runs ?? [],
    statements: [] as string[],
  };
  const timezone = start.timezone === undefined ? "Europe/Madrid" : start.timezone;
  const role = start.role === undefined ? "owner" : start.role;
  const activity = start.activity === undefined ? new Date(NOW.getTime() - DAY) : start.activity;
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ timezone })) },
    spaceMember: { findUnique: vi.fn(async () => (role ? { role } : null)) },
    thread: { findFirst: vi.fn(async ({ where }: { where: { botId: string } }) => ({ id: `t-${where.botId}` })) },
    bot: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        db.bots.has(where.id)
          ? {
              micoPreferences: structuredClone(db.bots.get(where.id)),
              agentEngine: start.engines?.[where.id] ?? "pi",
              thread: start.noChat?.includes(where.id) ? null : { id: `t-${where.id}` },
            }
          : null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { micoPreferences: unknown } }) => {
        db.bots.set(where.id, structuredClone(data.micoPreferences));
      }),
    },
    routine: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        db.routines.filter((row) => matches(row, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.routines.find((row) => row.id === where.id) ?? null),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => db.routines.find((row) => matches(row, where)) ?? null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Routine> }) => {
        Object.assign(db.routines.find((row) => row.id === where.id)!, data);
      }),
      create: vi.fn(async ({ data }: { data: Partial<Routine> }) => {
        const row = { id: `new-${db.routines.length + 1}`, createdAt: new Date(NOW.getTime() + db.routines.length), ...data } as Routine;
        db.routines.push(row);
        return { id: row.id };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<Routine> }) => {
        const rows = db.routines.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = db.routines.length;
        db.routines = db.routines.filter((row) => !matches(row, where));
        return { count: before - db.routines.length };
      }),
    },
    run: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ("id" in where || "clientNonce" in where) return db.runs.find((row) => matches(row, where)) ?? null;
        return activity ? { createdAt: activity } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => db.runs.filter((row) => matches(row, where))),
      create: vi.fn(async ({ data }: { data: Partial<RunRow> }) => {
        const row = runRow({ id: `run-${db.runs.length + 1}`, status: "queued", createdAt: NOW, ...data });
        db.runs.push(row);
        return row;
      }),
    },
    task: { create: vi.fn(async () => ({ id: `task-${db.runs.length + 1}` })) },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray | { strings?: string[] }) => {
      db.statements.push(Array.isArray(strings) ? strings.join("?") : String((strings as { strings?: string[] }).strings?.join("?") ?? strings));
      return [];
    }),
    // A failed transaction leaves nothing behind, as in PostgreSQL.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const saved = { bots: structuredClone(db.bots), routines: structuredClone(db.routines), runs: structuredClone(db.runs) };
      try {
        return await fn(prisma);
      } catch (error) {
        Object.assign(db, saved);
        throw error;
      }
    },
  };
  const jobs = { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) };
  const events = { append: vi.fn(async () => undefined) };
  const deps = { prisma: prisma as never, jobs: jobs as never, events: events as never };
  const record = (botId = "b1") => (db.bots.get(botId) as { morningBrief?: MorningBriefSetting } | null)?.morningBrief;
  return { db, prisma, deps, jobs, events, record };
}

const routineOf = (w: ReturnType<typeof world>) => w.db.routines[0]!;

beforeEach(() => {
  vi.mocked(needsYouView).mockReset();
  vi.mocked(needsYouView).mockResolvedValue({ items: [item()], held: [], truncated: false });
});

describe("evaluateMorningBrief", () => {
  it("does nothing and reads nothing while a switch is off", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    for (const env of [{}, { MYCELLIOS_CHIEF_OF_STAFF: "true" }, { MYCELLIOS_MORNING_BRIEF: "true", MYCELLIOS_CHIEF_OF_STAFF: "false" }, { MYCELLIOS_MORNING_BRIEF: "yes" }]) {
      expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), env, NOW)).toEqual({ run: false, reason: "off" });
    }
    expect(w.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(needsYouView).not.toHaveBeenCalled();
  });

  it("admits a weekday morning without writing anything: the day is consumed only with the run", async () => {
    const w = world({ bots: { b1: { localScripts: true, morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, NOW))
      .toEqual({ run: true, fingerprint: morningBriefFingerprint([item()]), date: "2026-12-14" });
    expect(w.record()).toEqual(setting());
    expect(w.prisma.bot.update).not.toHaveBeenCalled();
  });

  it("skips a weekend, a time outside the morning and a second brief the same local day", async () => {
    const saturday = new Date("2026-12-19T07:05:00.000Z");
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, saturday)).toEqual({ run: false, reason: "outside_window" });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, new Date("2026-12-14T13:00:00.000Z"))).toEqual({ run: false, reason: "outside_window" });
    const done = world({ bots: { b1: { morningBrief: setting({ lastDate: "2026-12-14", lastAt: new Date(NOW.getTime() - 60_000).toISOString() }) } }, routines: [{}] });
    expect(await evaluateMorningBrief(done.prisma as never, routineOf(done), done.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "same_day" });
    expect(needsYouView).not.toHaveBeenCalled();
  });

  it("counts a brief the person already had today in another Space or Mico, or asked for themselves", async () => {
    const elsewhere = runRow({ id: "other", spaceId: "s2", botId: "b9", routineId: "r9", clientNonce: morningBriefRunNonce("u1", NOW), createdAt: new Date(NOW.getTime() - 30 * 60_000) });
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], runs: [elsewhere] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "same_day" });
  });

  it("stays quiet after two weeks without the person, writing nothing, and starts again after their next turn", async () => {
    const idle = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], activity: new Date(NOW.getTime() - MORNING_BRIEF_IDLE_MS) });
    expect(await evaluateMorningBrief(idle.prisma as never, routineOf(idle), idle.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "inactive" });
    expect(idle.record()).toEqual(setting());
    expect(routineOf(idle).active).toBe(true);
    const back = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], activity: new Date(NOW.getTime() - 60_000) });
    expect(await evaluateMorningBrief(back.prisma as never, routineOf(back), back.db.bots.get("b1"), on, NOW)).toMatchObject({ run: true });
  });

  it("is quiet when nothing needs the person, and when the list is the one of the last delivered brief", async () => {
    vi.mocked(needsYouView).mockResolvedValue({ items: [], held: [item({ kind: "raised_look" })], truncated: false });
    const empty = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(empty.prisma as never, routineOf(empty), empty.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "nothing" });
    expect(empty.record()).toEqual(setting());

    vi.mocked(needsYouView).mockResolvedValue({ items: [item()], held: [], truncated: false });
    const fingerprint = morningBriefFingerprint([item()]);
    const lastAt = new Date(NOW.getTime() - 3 * DAY);
    const attempt = setting({ lastDate: "2026-12-11", lastAt: lastAt.toISOString(), attemptRunId: "brief-1", attemptFingerprint: fingerprint });
    // The attempt's own run completed with a message: delivered, so the same list stays quiet.
    const same = world({ bots: { b1: { morningBrief: attempt } }, routines: [{}], runs: [runRow({ id: "brief-1", createdAt: lastAt })] });
    expect(await evaluateMorningBrief(same.prisma as never, routineOf(same), same.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "unchanged" });
    // It failed, ended quiet without a message, or is still running: never delivered, the list is told again.
    for (const status of [{ status: "failed" }, { status: "completed", quiet: true }, { status: "running" }]) {
      const again = world({ bots: { b1: { morningBrief: attempt } }, routines: [{}], runs: [runRow({ id: "brief-1", createdAt: lastAt, ...status })] });
      expect(await evaluateMorningBrief(again.prisma as never, routineOf(again), again.db.bots.get("b1"), on, NOW)).toMatchObject({ run: true });
    }
    // A delivery recorded earlier still counts after a later attempt that did not complete.
    const kept = world({ bots: { b1: { morningBrief: { ...attempt, attemptFingerprint: "c".repeat(16), deliveredRunId: "brief-0", deliveredFingerprint: fingerprint } } }, routines: [{}], runs: [runRow({ id: "brief-1", status: "failed" })] });
    expect(await evaluateMorningBrief(kept.prisma as never, routineOf(kept), kept.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "unchanged" });
    // Something new: runs.
    vi.mocked(needsYouView).mockResolvedValue({ items: [item(), item({ key: "run:r2" })], held: [], truncated: false });
    const changed = world({ bots: { b1: { morningBrief: attempt } }, routines: [{}], runs: [runRow({ id: "brief-1", createdAt: lastAt })] });
    expect(await evaluateMorningBrief(changed.prisma as never, routineOf(changed), changed.db.bots.get("b1"), on, NOW)).toMatchObject({ run: true });
  });

  it("never runs on preferences it cannot read, and never rewrites them", async () => {
    const broken = { morningBrief: setting(), unknownKey: 1 };
    const w = world({ bots: { b1: broken }, routines: [{}] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), broken, on, NOW)).toEqual({ run: false, reason: "paused" });
    expect(w.db.bots.get("b1")).toEqual(broken);
    expect(w.prisma.bot.update).not.toHaveBeenCalled();
  });

  it("reads the list only for the Space's owner, and follows a changed time zone", async () => {
    const member = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], role: "member" });
    expect(await evaluateMorningBrief(member.prisma as never, routineOf(member), member.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "not_owner" });
    expect(needsYouView).not.toHaveBeenCalled();
    const moved = world({ bots: { b1: { morningBrief: setting() } }, routines: [{ timezone: "UTC" }] });
    expect(await evaluateMorningBrief(moved.prisma as never, routineOf(moved), moved.db.bots.get("b1"), on, NOW))
      .toEqual({ run: false, reason: "timezone_changed", realignTimezone: "Europe/Madrid" });
    const none = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], timezone: null });
    expect(await evaluateMorningBrief(none.prisma as never, routineOf(none), none.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "no_timezone" });
  });

  it("skips, without reading the list, when its Mico now answers with a CLI engine", async () => {
    const cli = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], engines: { b1: "codex" } });
    expect(await evaluateMorningBrief(cli.prisma as never, routineOf(cli), cli.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "engine" });
    expect(needsYouView).not.toHaveBeenCalled();
  });
});

describe("updateMorningBrief", () => {
  const make = world;
  const managed = (w: ReturnType<typeof world>) => w.db.routines.filter((row) => row.createdByTokenName === MORNING_BRIEF_SOURCE && !row.createdByTokenId);

  it("refuses to turn on while a switch is off, and turning off is always allowed", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, {}, NOW)).toEqual({ ok: false, code: "off" });
    expect(await updateMorningBrief(w.deps, person, { enabled: false }, {}, NOW)).toEqual({ ok: true });
    expect(routineOf(w).active).toBe(false);
    expect(w.record()?.enabled).toBe(false);
  });

  it("needs a saved time zone to turn on", async () => {
    const w = make({ timezone: null });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: false, code: "no_timezone" });
    expect(w.db.routines).toHaveLength(0);
  });

  it("makes one managed routine in the chosen Mico's main chat, in the person's time zone, in one transaction under the person's lock", async () => {
    const w = make();
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true, hour: 9, days: "every_day" }, on, NOW)).toEqual({ ok: true });
    const minute = morningBriefJitterMinute("u1", "s1");
    expect(w.db.routines).toEqual([expect.objectContaining({
      botId: "b1", threadId: "t-b1", name: MORNING_BRIEF_ROUTINE_NAME, prompt: MORNING_BRIEF_PROMPT, active: true,
      timezone: "Europe/Madrid", crons: [`${minute} 9 * * *`], createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null,
      nextRunAt: expect.any(Date),
    })]);
    expect(w.record()).toEqual({ enabled: true, hour: 9, days: "every_day", since: NOW.toISOString() });
    expect(w.db.statements[0]).toContain("pg_advisory_xact_lock");
    // The wake-up and the chat signal come after the commit.
    expect(w.jobs.enqueue).toHaveBeenCalledTimes(1);
    expect(w.events.append).toHaveBeenCalledWith(expect.objectContaining({ threadId: "t-b1", type: "routine.created" }));
  });

  it("never rewrites a Mico's preferences it cannot read", async () => {
    const broken = { unknownKey: true };
    const w = make({ bots: { b1: broken } });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: false, code: "unreadable" });
    expect(w.db.bots.get("b1")).toEqual(broken);
    expect(w.db.routines).toHaveLength(0);
  });

  it("drops a creation claim an older release left behind and never waits for it (there is no claim any more)", async () => {
    const w = make({ bots: { b1: { morningBrief: setting({ creatingAt: new Date(NOW.getTime() - 60_000).toISOString(), attemptManual: true }) } } });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: true });
    expect(w.record()).not.toHaveProperty("creatingAt");
    expect(w.record()).not.toHaveProperty("attemptManual");
    expect(managed(w)).toHaveLength(1);
  });

  it("moves the brief to another Mico: the old routine and record go, the hour and days come along", async () => {
    const w = make({ bots: { b1: { morningBrief: setting({ hour: 10, days: "every_day" }) }, b2: {} }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines.map((row) => row.botId)).toEqual(["b2"]);
    expect(w.record("b1")).toBeUndefined();
    expect(w.record("b2")).toMatchObject({ enabled: true, hour: 10, days: "every_day" });
    expect(w.jobs.cancel).toHaveBeenCalled();
  });

  it("moves the brief with its own record (day, attempt, delivery), never a stale one left on the new Mico", async () => {
    const own = setting({ hour: 10, lastDate: "2026-12-14", lastAt: NOW.toISOString(), attemptRunId: "brief-1", attemptFingerprint: "a".repeat(16), deliveredRunId: "brief-0", deliveredFingerprint: "b".repeat(16) });
    const stale = setting({ enabled: false, hour: 6, lastDate: "2026-11-01", deliveredRunId: "old", deliveredFingerprint: "c".repeat(16) });
    const w = make({ bots: { b1: { morningBrief: own }, b2: { morningBrief: stale } }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: true });
    expect(w.record("b2")).toEqual(own);
    expect(w.record("b1")).toBeUndefined();
  });

  it("keeps the brief where it was when the new Mico refuses its routine: a routine of the same name, a limit, no main chat", async () => {
    const own = setting({ hour: 10, lastDate: "2026-12-14", attemptRunId: "brief-1", attemptFingerprint: "a".repeat(16) });
    const stale = setting({ enabled: false, hour: 6 });
    const refusals: Parameters<typeof world>[0][] = [
      { bots: { b1: { morningBrief: own }, b2: { morningBrief: stale } }, routines: [{}, { id: "same", botId: "b2", name: "morning brief", createdByTokenName: null }] },
      { bots: { b1: { morningBrief: own }, b2: { morningBrief: stale } }, routines: [{}, ...Array.from({ length: 50 }, (_, index) => ({ id: `busy-${index}`, botId: "b2", name: `R${index}`, createdByTokenName: null }))] },
      { bots: { b1: { morningBrief: own }, b2: { morningBrief: stale } }, routines: [{}], noChat: ["b2"] },
    ];
    for (const start of refusals) {
      const w = make(start);
      const before = w.db.routines.map((row) => row.id);
      expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toMatchObject({ ok: false, code: "failed", message: expect.any(String) });
      // Before: the origin's routine and record were deleted before the destination existed.
      expect(w.db.routines.map((row) => row.id)).toEqual(before);
      expect(w.record("b1")).toEqual(own);
      expect(w.record("b2")).toEqual(stale);
      expect(w.jobs.cancel).not.toHaveBeenCalled();
      expect(w.jobs.enqueue).not.toHaveBeenCalled();
    }
  });

  it("never schedules a routine without a saved time zone (no UTC guess), even when moving it while off", async () => {
    const w = make({ bots: { b1: { morningBrief: setting({ enabled: false }) }, b2: {} }, routines: [{ active: false }], timezone: null });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: false, code: "no_timezone" });
    expect(w.db.routines.map((row) => row.botId)).toEqual(["b1"]);
    expect(w.record("b1")).toEqual(setting({ enabled: false }));
    expect(w.record("b2")).toBeUndefined();
  });

  it("never takes or removes a routine an outside credential made, even one that carries the brief's name", async () => {
    const w = make({ bots: { b1: {}, b2: {} }, routines: [{ id: "token-made", botId: "b2", createdByTokenId: "tok-1", createdAt: new Date(NOW.getTime() + 60_000) }] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines.map((row) => row.id).sort()).toEqual(["new-2", "token-made"]);
  });

  it("does not move or delete anything when the new Mico's preferences cannot be read", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() }, b2: { unknownKey: 1 } }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: false, code: "unreadable" });
    expect(w.db.routines.map((row) => row.botId)).toEqual(["b1"]);
    expect(w.record("b1")).toEqual(setting());
  });

  it("changes the hour of the existing routine and schedules its next occurrence", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { hour: 7 }, on, NOW)).toEqual({ ok: true });
    expect(routineOf(w).crons).toEqual([`${morningBriefJitterMinute("u1", "s1")} 7 * * 1-5`]);
    expect(routineOf(w).nextRunAt).toBeInstanceOf(Date);
    expect(w.jobs.enqueue).toHaveBeenCalled();
    expect(w.record()?.hour).toBe(7);
  });

  it("removes leftover routines an older release made in a race, and their records, in the same change", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() }, b2: { morningBrief: setting({ hour: 6 }) } }, routines: [{ id: "newest", botId: "b1", createdAt: NOW }, { id: "older", botId: "b2" }] });
    expect(await updateMorningBrief(w.deps, person, { hour: 9 }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines.map((row) => row.id)).toEqual(["newest"]);
    expect(w.record("b2")).toBeUndefined();
    expect(w.jobs.cancel).toHaveBeenCalledWith(expect.stringContaining("older"));
  });

  it("is never set up on a Mico that answers with a CLI engine (it cannot hold the output ceiling); turning off still works", async () => {
    const fresh = make({ engines: { b1: "claude" } });
    expect(await updateMorningBrief(fresh.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: false, code: "engine" });
    expect(fresh.db.routines).toHaveLength(0);
    const move = make({ bots: { b1: { morningBrief: setting() }, b2: {} }, routines: [{}], engines: { b2: "codex" } });
    expect(await updateMorningBrief(move.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: false, code: "engine" });
    expect(move.db.routines.map((row) => row.botId)).toEqual(["b1"]);
    const off = make({ bots: { b1: { morningBrief: setting() } }, routines: [{}], engines: { b1: "codex" } });
    expect(await updateMorningBrief(off.deps, person, { enabled: false }, on, NOW)).toEqual({ ok: true });
    expect(routineOf(off).active).toBe(false);
  });

  it("refuses the routine list's edit of a brief that moved meanwhile, and changes nothing on the new Mico", async () => {
    // Before: the edit's on/off went through without the routine it read, so after a move it turned
    // the OTHER Mico's brief off while its name and notifications were refused with NOT_FOUND.
    const w = make({ bots: { b1: {}, b2: { morningBrief: setting() } }, routines: [{ id: "moved-here", botId: "b2", name: "Morning brief", notify: true } as never] });
    expect(await updateMorningBrief(w.deps, person, { routineId: "original", enabled: false, notify: false, name: "Brief" }, on, NOW))
      .toEqual({ ok: false, code: "not_found" });
    expect(routineOf(w)).toMatchObject({ id: "moved-here", active: true, notify: true, name: "Morning brief" });
    expect(w.record("b2")).toEqual(setting());
    expect(w.jobs.cancel).not.toHaveBeenCalled();
  });

  it("applies the whole routine list's edit (on/off, name, notifications) in the one change, or none of it", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() } }, routines: [{ name: "Morning brief", notify: true } as never] });
    expect(await updateMorningBrief(w.deps, person, { routineId: "r1", enabled: false, notify: false, name: "Brief" }, on, NOW)).toEqual({ ok: true });
    expect(routineOf(w)).toMatchObject({ active: false, notify: false, name: "Brief", nextRunAt: null });
    expect(w.record()?.enabled).toBe(false);
    // Only the name: those columns, never the schedule or the record (works on a CLI Mico and while off too).
    const rename = make({ bots: { b1: { morningBrief: setting() } }, routines: [{ name: "Morning brief", notify: true, nextRunAt: NOW } as never], engines: { b1: "codex" } });
    expect(await updateMorningBrief(rename.deps, person, { routineId: "r1", name: "Daily" }, {}, NOW)).toEqual({ ok: true });
    expect(routineOf(rename)).toMatchObject({ name: "Daily", nextRunAt: NOW, active: true });
    expect(rename.prisma.bot.update).not.toHaveBeenCalled();
  });

  it("switches an older row's outside triggers off whenever the brief is saved", async () => {
    // Before: only the change trigger was checked; an older brief routine with a webhook, GitHub or a
    // messaging trigger kept it after every save.
    const w = make({ bots: { b1: { morningBrief: setting() } }, routines: [{ webhookEnabled: true, githubEnabled: true, messageProvider: "telegram" } as never] });
    expect(await updateMorningBrief(w.deps, person, { hour: 9 }, on, NOW)).toEqual({ ok: true });
    expect(routineOf(w)).toMatchObject({ webhookEnabled: false, githubEnabled: false, messageProvider: null });
  });

  it("keeps the name and notifications the person gave the brief's routine when it moves", async () => {
    const w = make({ bots: { b1: { morningBrief: setting() }, b2: {} }, routines: [{ name: "Mañanas", notify: false } as never] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines).toEqual([expect.objectContaining({ botId: "b2", name: "Mañanas", notify: false })]);
  });
});

describe("morningBriefStatus", () => {
  it("reports on, the time zone in use and a pause for inactivity or a missing time zone", async () => {
    const active = world({ bots: { b1: { morningBrief: setting({ lastAt: NOW.toISOString() }) } }, routines: [{ nextRunAt: NOW }] });
    expect(await morningBriefStatus(active.prisma as never, person, on, NOW)).toEqual({
      available: true, enabled: true, botId: "b1", hour: 8, days: "weekdays", timezone: "Europe/Madrid",
      pausedReason: null, nextRunAt: NOW.toISOString(), lastBriefAt: NOW.toISOString(), unreadable: false,
    });
    const idle = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], activity: new Date(NOW.getTime() - MORNING_BRIEF_IDLE_MS - 1) });
    expect((await morningBriefStatus(idle.prisma as never, person, on, NOW)).pausedReason).toBe("inactive");
    const noZone = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], timezone: null });
    expect(await morningBriefStatus(noZone.prisma as never, person, on, NOW)).toMatchObject({ pausedReason: "no_timezone", timezone: null });
    const cli = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], engines: { b1: "codex" } });
    expect(await morningBriefStatus(cli.prisma as never, person, on, NOW)).toMatchObject({ enabled: true, pausedReason: "engine" });
  });

  it("is off when the routine was deleted, and says when the preferences cannot be read", async () => {
    const deleted = world({ bots: { b1: { morningBrief: setting() } } });
    expect(await morningBriefStatus(deleted.prisma as never, person, on, NOW)).toMatchObject({ enabled: false, botId: null });
    const broken = world({ bots: { b1: { unknownKey: 1 } }, routines: [{}] });
    expect(await morningBriefStatus(broken.prisma as never, person, {}, NOW)).toMatchObject({ available: false, enabled: false, unreadable: true });
  });
});

describe("the turn's data", () => {
  it("is the person's list as they see it, only for the owner, and unavailable while switched off", async () => {
    const w = world();
    expect(await loadMorningBriefContext(w.prisma as never, person, {}, NOW)).toContain("unavailable");
    expect(needsYouView).not.toHaveBeenCalled();
    const member = world({ role: "member" });
    expect(await loadMorningBriefContext(member.prisma as never, person, on, NOW)).toContain("unavailable");
    expect(needsYouView).not.toHaveBeenCalled();
    const note = await loadMorningBriefContext(w.prisma as never, person, on, NOW);
    expect(note).toContain("Mico: Ana");
    expect(note).toContain("chat: /app/b1?respond=1");
    expect(needsYouView).toHaveBeenCalledWith(w.prisma, person, NOW);
  });

  it("classifies a run of the brief routine as a brief for any trigger, and a deleted one fails closed", async () => {
    const prisma = { routine: { findUnique: vi.fn(async () => ({ spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null })) } };
    const run = { routineId: "r1", spaceId: "s1", userId: "u1", botId: "b1" };
    for (const trigger of ["routine", "webhook", "user"]) expect(await classifyManagedRoutineRun(prisma as never, { ...run, trigger })).toBe("brief");
    const gone = { routine: { findUnique: vi.fn(async () => null) } };
    expect(await classifyManagedRoutineRun(gone as never, { ...run, trigger: "routine" })).toBe("review");
  });

  it("keeps a brief run read-only after its routine was deleted: its own nonce says brief, never a review", async () => {
    const gone = { routine: { findUnique: vi.fn(async () => null) } };
    const orphan = { routineId: null, trigger: "routine", spaceId: "s1", userId: "u1", botId: "b1", clientNonce: morningBriefRunNonce("u1", NOW) };
    // Before: routineId null with trigger routine was classified "review" (it may change and remove items).
    expect(await classifyManagedRoutineRun(gone as never, orphan)).toBe("brief");
    expect(gone.routine.findUnique).not.toHaveBeenCalled();
    // A routine made by an outside credential is ordinary even with a colliding name.
    const token = { routine: { findUnique: vi.fn(async () => ({ spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: "tok-1" })) } };
    expect(await classifyManagedRoutineRun(token as never, { routineId: "r1", trigger: "routine", spaceId: "s1", userId: "u1", botId: "b1" })).toBeNull();
  });
});

describe("claimMorningBriefRun", () => {
  const claimInput = (w: ReturnType<typeof world>, patch: Record<string, unknown> = {}) => ({
    routine: routineOf(w), scheduledAt: SCHEDULED, nextRunAt: new Date(SCHEDULED.getTime() + DAY), threadId: "t-b1",
    prompt: MORNING_BRIEF_PROMPT, fingerprint: morningBriefFingerprint([item()]), env: on, now: NOW, ...patch,
  });
  const SCHEDULED = new Date("2026-12-14T07:05:00.000Z");

  it("claims the schedule, makes the run with its instant's nonce and records the attempt in one go", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{ nextRunAt: SCHEDULED }] });
    const claim = await claimMorningBriefRun(w.prisma as never, claimInput(w));
    expect(claim && "run" in claim ? claim.run.clientNonce : null).toBe(morningBriefRunNonce("u1", NOW));
    expect(routineOf(w).nextRunAt).toEqual(new Date(SCHEDULED.getTime() + DAY));
    expect(w.record()).toMatchObject({ lastDate: "2026-12-14", lastAt: NOW.toISOString(), attemptRunId: "run-1", attemptFingerprint: morningBriefFingerprint([item()]) });
    // The person's lock first, then the Mico's row.
    const lock = w.db.statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock"));
    const row = w.db.statements.findIndex((sql) => /FROM bots WHERE id = \? FOR UPDATE/.test(sql));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(row).toBeGreaterThan(lock);
  });

  it("does nothing when another wake-up already claimed the occurrence", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{ nextRunAt: new Date(SCHEDULED.getTime() + DAY) }] });
    expect(await claimMorningBriefRun(w.prisma as never, claimInput(w))).toBeNull();
    expect(w.db.runs).toHaveLength(0);
    expect(w.record()).toEqual(setting());
  });

  it("checks the day again under the lock: a brief made meanwhile in another Space wins", async () => {
    const elsewhere = runRow({ id: "other", spaceId: "s2", clientNonce: morningBriefRunNonce("u1", NOW), createdAt: new Date(NOW.getTime() - 60_000) });
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{ nextRunAt: SCHEDULED }], runs: [elsewhere] });
    expect(await claimMorningBriefRun(w.prisma as never, claimInput(w))).toEqual({ skipped: "same_day", advanced: true });
    expect(w.db.runs).toHaveLength(1);
  });

  it("promotes a completed attempt to the delivery before recording the new one", async () => {
    const w = world({
      bots: { b1: { morningBrief: setting({ lastDate: "2026-12-11", attemptRunId: "brief-1", attemptFingerprint: "a".repeat(16), lastAt: "2026-12-11T07:05:00.000Z" }) } },
      routines: [{ nextRunAt: SCHEDULED }], runs: [runRow({ id: "brief-1", createdAt: new Date("2026-12-11T07:05:00.000Z") })],
    });
    await claimMorningBriefRun(w.prisma as never, claimInput(w));
    expect(w.record()).toMatchObject({ attemptRunId: "run-2", deliveredRunId: "brief-1", deliveredFingerprint: "a".repeat(16), deliveredAt: "2026-12-11T07:05:00.000Z" });
  });

  it("moves the schedule on without a run when its Mico now answers with a CLI engine", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{ nextRunAt: SCHEDULED }], engines: { b1: "opencode" } });
    expect(await claimMorningBriefRun(w.prisma as never, claimInput(w))).toEqual({ skipped: "engine", advanced: true });
    expect(w.db.runs).toHaveLength(0);
  });
});

describe("queueManualMorningBrief", () => {
  const routine = { id: "r1", botId: "b1", active: true };
  const queue = (w: ReturnType<typeof world>, env: Record<string, string> = on) =>
    queueManualMorningBrief(w.prisma as never, { person, routine, threadId: "t-b1", prompt: MORNING_BRIEF_PROMPT, env, now: NOW });

  it("never reaches the model with a switch off, without a time zone, with nothing listed or with the brief off", async () => {
    const off = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await queue(off, {})).toEqual({ ok: false, code: "off" });
    const noZone = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], timezone: null });
    expect(await queue(noZone)).toEqual({ ok: false, code: "no_timezone" });
    vi.mocked(needsYouView).mockResolvedValueOnce({ items: [], held: [], truncated: false });
    const empty = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await queue(empty)).toEqual({ ok: false, code: "nothing" });
    const paused = world({ bots: { b1: { morningBrief: setting({ enabled: false }) } }, routines: [{}] });
    expect(await queue(paused)).toEqual({ ok: false, code: "paused" });
    for (const w of [off, noZone, empty, paused]) expect(w.db.runs).toHaveLength(0);
  });

  it("shares the person's one turn a day with the schedule and every other Space", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await queue(w)).toEqual({ ok: true, runId: "run-1", created: true });
    expect(w.record()).toMatchObject({ attemptRunId: "run-1", lastDate: "2026-12-14", lastAt: NOW.toISOString() });
    // Its own nonce says the person asked for it (the history shows Run now, not scheduled).
    expect(w.db.runs[0]!.clientNonce).toBe(morningBriefRunNonce("u1", NOW, true));
    // A repeat in this Space returns today's run; no second turn.
    expect(await queue(w)).toEqual({ ok: true, runId: "run-1", created: false });
    expect(w.db.runs).toHaveLength(1);
    const elsewhere = runRow({ id: "other", spaceId: "s2", clientNonce: morningBriefRunNonce("u1", NOW), createdAt: new Date(NOW.getTime() - 60_000) });
    const second = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], runs: [elsewhere] });
    expect(await queue(second)).toEqual({ ok: false, code: "same_day" });
  });

  it("returns only a run of today in the zone in force on a repeat press, never yesterday's after a zone change", async () => {
    // Before: the repeat was found by a nonce naming the local date, so a Run now at 00:30 in London
    // (23:30 the day before in the Azores) was handed back as today's after the zone became the Azores.
    const londonAsk = new Date("2026-12-16T00:30:00.000Z");
    const azoresAsk = new Date("2026-12-16T09:00:00.000Z");
    const yesterday = runRow({ id: "london", clientNonce: morningBriefRunNonce("u1", londonAsk, true), createdAt: londonAsk });
    const w = world({ bots: { b1: { morningBrief: setting({ lastAt: londonAsk.toISOString(), attemptRunId: "london" }) } }, routines: [{}], runs: [yesterday], timezone: "Atlantic/Azores" });
    const press = () => queueManualMorningBrief(w.prisma as never, { person, routine, threadId: "t-b1", prompt: MORNING_BRIEF_PROMPT, env: on, now: azoresAsk });
    expect(await press()).toEqual({ ok: true, runId: "run-2", created: true });
    expect(w.db.runs[1]!.clientNonce).toBe(morningBriefRunNonce("u1", azoresAsk, true));
    // A second press the same Azores day returns that run.
    expect(await press()).toEqual({ ok: true, runId: "run-2", created: false });
    expect(w.db.runs).toHaveLength(2);
  });

  it("refuses on a Mico that answers with a CLI engine, before any run", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], engines: { b1: "claude" } });
    expect(await queue(w)).toEqual({ ok: false, code: "engine" });
    expect(w.db.runs).toHaveLength(0);
  });
});

describe("prepareMorningBriefTurn", () => {
  const nonce = morningBriefRunNonce("u1", NOW);
  const run = (patch: Record<string, unknown> = {}) => ({
    id: "brief-1", spaceId: "s1", userId: "u1", botId: "b1", routineId: "r1", trigger: "routine", clientNonce: nonce, createdAt: NOW, ...patch,
  });
  const admitted = setting({ lastDate: "2026-12-14", lastAt: NOW.toISOString(), attemptRunId: "brief-1", attemptFingerprint: morningBriefFingerprint([item()]) });

  it("gives the list to an admitted brief still in its morning", async () => {
    const w = world({ bots: { b1: { morningBrief: admitted } }, routines: [{}] });
    const turn = await prepareMorningBriefTurn(w.prisma as never, run(), on, new Date(NOW.getTime() + 60_000));
    expect(turn.ok && turn.note).toContain("Mico: Ana");
  });

  it("ends quiet, before any model call, when it no longer applies", async () => {
    const at = new Date(NOW.getTime() + 60_000);
    const w = world({ bots: { b1: { morningBrief: admitted } }, routines: [{}] });
    expect(await prepareMorningBriefTurn(w.prisma as never, run(), {}, at)).toEqual({ ok: false, reason: "off" });
    expect(await prepareMorningBriefTurn(w.prisma as never, run({ clientNonce: "routine-timer:r1:x" }), on, at)).toEqual({ ok: false, reason: "not_admitted" });
    expect(await prepareMorningBriefTurn(w.prisma as never, run({ id: "brief-2" }), on, at)).toEqual({ ok: false, reason: "not_admitted" });
    expect(await prepareMorningBriefTurn(w.prisma as never, run({ routineId: null }), on, at)).toEqual({ ok: false, reason: "routine_gone" });
    // A usage-limit wait that ends at noon.
    expect(await prepareMorningBriefTurn(w.prisma as never, run(), on, new Date("2026-12-14T11:30:00.000Z"))).toEqual({ ok: false, reason: "outside_window" });
    const off = world({ bots: { b1: { morningBrief: { ...admitted, enabled: false } } }, routines: [{}] });
    expect(await prepareMorningBriefTurn(off.prisma as never, run(), on, at)).toEqual({ ok: false, reason: "paused" });
    const paused = world({ bots: { b1: { morningBrief: admitted } }, routines: [{ active: false }] });
    expect(await prepareMorningBriefTurn(paused.prisma as never, run(), on, at)).toEqual({ ok: false, reason: "paused" });
    const noZone = world({ bots: { b1: { morningBrief: admitted } }, routines: [{}], timezone: null });
    expect(await prepareMorningBriefTurn(noZone.prisma as never, run(), on, at)).toEqual({ ok: false, reason: "no_timezone" });
    vi.mocked(needsYouView).mockResolvedValueOnce({ items: [], held: [], truncated: false });
    expect(await prepareMorningBriefTurn(w.prisma as never, run(), on, at)).toEqual({ ok: false, reason: "nothing" });
  });

  it("ends a scheduled brief quiet when the list went back to the one already delivered; one the person asked for is told", async () => {
    // Before: only the admission compared with the last delivery. A question arrived (new list), the
    // brief was admitted, the question was answered before the turn: the list was the delivered one
    // again and the model was still called (and billed).
    const fingerprint = morningBriefFingerprint([item()]);
    const record = { ...admitted, attemptFingerprint: "d".repeat(16), deliveredRunId: "brief-0", deliveredFingerprint: fingerprint };
    const at = new Date(NOW.getTime() + 60_000);
    const w = world({ bots: { b1: { morningBrief: record } }, routines: [{}] });
    expect(await prepareMorningBriefTurn(w.prisma as never, run(), on, at)).toEqual({ ok: false, reason: "unchanged" });
    const asked = world({ bots: { b1: { morningBrief: record } }, routines: [{}] });
    const manualTurn = await prepareMorningBriefTurn(asked.prisma as never, run({ clientNonce: morningBriefRunNonce("u1", NOW, true) }), on, at);
    expect(manualTurn.ok).toBe(true);
  });

  it("lets only the person's first brief run of the day (any Space, zone in force) reach the model", async () => {
    // Asked for at 00:30 UTC under London, then the zone became the Azores and another Space admitted
    // its own at 01:10 UTC (00:10 on the 16th there). Before: both reached the model on the 16th.
    const londonRun = new Date("2026-12-16T00:30:00.000Z");
    const azoresRun = new Date("2026-12-16T01:10:00.000Z");
    const first = runRow({ id: "brief-1", clientNonce: morningBriefRunNonce("u1", londonRun, true), createdAt: londonRun, status: "queued" });
    const other = runRow({ id: "brief-9", spaceId: "s2", botId: "b9", routineId: "r9", clientNonce: morningBriefRunNonce("u1", azoresRun, true), createdAt: azoresRun, status: "running" });
    const record = { ...admitted, lastDate: "2026-12-16", lastAt: londonRun.toISOString() };
    const w = world({ bots: { b1: { morningBrief: record } }, routines: [{}], runs: [first, other], timezone: "Atlantic/Azores" });
    // The London run was the 15th in the Azores: another day, quiet.
    expect(await prepareMorningBriefTurn(w.prisma as never, run({ clientNonce: first.clientNonce, createdAt: londonRun }), on, new Date("2026-12-16T01:12:00.000Z")))
      .toEqual({ ok: false, reason: "outside_window" });
    // Under London both are the 16th: only the earlier one, so the later one ends quiet.
    const later = runRow({ id: "brief-1", clientNonce: morningBriefRunNonce("u1", azoresRun, true), createdAt: azoresRun, status: "queued" });
    const earlier = runRow({ id: "brief-9", spaceId: "s2", botId: "b9", routineId: "r9", clientNonce: morningBriefRunNonce("u1", londonRun, true), createdAt: londonRun });
    const london = world({ bots: { b1: { morningBrief: { ...admitted, lastAt: azoresRun.toISOString() } } }, routines: [{}], runs: [later, earlier], timezone: "Europe/London" });
    expect(await prepareMorningBriefTurn(london.prisma as never, run({ clientNonce: later.clientNonce, createdAt: azoresRun }), on, new Date("2026-12-16T01:12:00.000Z")))
      .toEqual({ ok: false, reason: "same_day" });
  });

  it("ends quiet when its Mico now answers with a CLI engine", async () => {
    const w = world({ bots: { b1: { morningBrief: admitted } }, routines: [{}], engines: { b1: "codex" } });
    expect(await prepareMorningBriefTurn(w.prisma as never, run(), on, new Date(NOW.getTime() + 60_000))).toEqual({ ok: false, reason: "engine" });
    expect(needsYouView).not.toHaveBeenCalled();
  });

  it("keeps the list it gives in the attempt, so the next morning compares the right one", async () => {
    vi.mocked(needsYouView).mockResolvedValue({ items: [item(), item({ key: "run:r2" })], held: [], truncated: false });
    const w = world({ bots: { b1: { morningBrief: admitted } }, routines: [{}] });
    expect((await prepareMorningBriefTurn(w.prisma as never, run(), on, new Date(NOW.getTime() + 60_000))).ok).toBe(true);
    expect(w.record()?.attemptFingerprint).toBe(morningBriefFingerprint([item(), item({ key: "run:r2" })]));
  });
});
