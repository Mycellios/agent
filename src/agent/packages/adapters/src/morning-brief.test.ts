import type { MorningBriefSetting, NeedsYouItem } from "@mycellios/contracts";
import {
  MORNING_BRIEF_IDLE_MS,
  MORNING_BRIEF_PROMPT,
  MORNING_BRIEF_ROUTINE_NAME,
  MORNING_BRIEF_SOURCE,
  morningBriefFingerprint,
  morningBriefJitterMinute,
  ROUTINE_TEST_NONCE_PREFIX,
} from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateMorningBrief, loadMorningBriefContext, morningBriefStatus, updateMorningBrief } from "./morning-brief.js";
import { needsYouView } from "./needs-you-state.js";
import { classifyManagedRoutineRun } from "./proactive-look.js";
import { createScheduleFromTool } from "./schedule-tools.js";

vi.mock("./schedule-tools.js", () => ({ createScheduleFromTool: vi.fn() }));
vi.mock("./needs-you-state.js", () => ({ needsYouView: vi.fn() }));

const on = { MYCELLIOS_CHIEF_OF_STAFF: "true", MYCELLIOS_MORNING_BRIEF: "true" };
const person = { spaceId: "s1", userId: "u1" };
// Monday 2026-12-14 08:05 in Madrid.
const NOW = new Date("2026-12-14T07:05:00.000Z");
const DAY = 24 * 3_600_000;

type Routine = {
  id: string; botId: string; spaceId: string; userId: string; active: boolean; createdAt: Date;
  createdByTokenName: string | null; timezone: string; crons: string[]; nextRunAt: Date | null;
};
type RunRow = { routineId: string; status: string; createdAt: Date; clientNonce: string | null };

const item = (patch: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  key: "run:r1", kind: "question", level: "now", botId: "b1", botName: "Ana", botColor: "green",
  detail: "Which supplier?", count: 1, since: "2026-12-13T07:00:00.000Z", threadId: null, ...patch,
});
const setting = (patch: Partial<MorningBriefSetting> = {}): MorningBriefSetting => ({ enabled: true, hour: 8, days: "weekdays", ...patch });

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key];
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; gte?: Date };
      if (c.in) return c.in.includes(value);
      if (c.gte) return value instanceof Date && value >= c.gte;
      return true;
    }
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
} = {}) {
  const db = {
    bots: new Map(Object.entries(start.bots ?? { b1: {} }).map(([id, prefs]) => [id, structuredClone(prefs)])),
    routines: (start.routines ?? []).map((row, index) => ({
      id: `r${index + 1}`, botId: "b1", spaceId: "s1", userId: "u1", active: true, createdAt: new Date(NOW.getTime() - DAY * (index + 1)),
      createdByTokenName: MORNING_BRIEF_SOURCE, timezone: "Europe/Madrid", crons: ["7 8 * * 1-5"], nextRunAt: null, ...row,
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
        db.bots.has(where.id) ? { micoPreferences: structuredClone(db.bots.get(where.id)) } : null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: { micoPreferences: unknown } }) => {
        db.bots.set(where.id, structuredClone(data.micoPreferences));
      }),
    },
    routine: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        db.routines.filter((row) => matches(row, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.routines.find((row) => row.id === where.id) ?? null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Routine> }) => {
        Object.assign(db.routines.find((row) => row.id === where.id)!, data);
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
      findFirst: vi.fn(async () => (activity ? { createdAt: activity } : null)),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => db.runs.filter((row) => matches(row, where))),
    },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray | { strings?: string[] }) => {
      db.statements.push(Array.isArray(strings) ? strings.join("?") : String((strings as { strings?: string[] }).strings?.join("?") ?? strings));
      return [];
    }),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  const jobs = { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) };
  const deps = { prisma: prisma as never, jobs: jobs as never, events: { append: vi.fn(async () => undefined) } as never };
  const record = (botId = "b1") => (db.bots.get(botId) as { morningBrief?: MorningBriefSetting } | null)?.morningBrief;
  return { db, prisma, deps, jobs, record };
}

const routineOf = (w: ReturnType<typeof world>) => w.db.routines[0]!;

beforeEach(() => {
  vi.mocked(needsYouView).mockReset();
  vi.mocked(needsYouView).mockResolvedValue({ items: [item()], held: [], truncated: false });
  vi.mocked(createScheduleFromTool).mockReset();
});

describe("evaluateMorningBrief", () => {
  it("does nothing and reads nothing while a switch is off", async () => {
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    for (const env of [{}, { MYCELLIOS_MORNING_BRIEF: "true" }, { MYCELLIOS_CHIEF_OF_STAFF: "true" }]) {
      expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), env, NOW)).toEqual({ run: false, reason: "off" });
    }
    expect(w.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(needsYouView).not.toHaveBeenCalled();
  });

  it("starts on a weekday morning and records the local day and the list before the turn", async () => {
    const w = world({ bots: { b1: { localScripts: true, morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, NOW)).toEqual({ run: true });
    expect(w.record()).toMatchObject({ lastDate: "2026-12-14", lastFingerprint: morningBriefFingerprint([item()]), lastAt: NOW.toISOString() });
    // The rest of the preferences are kept, and the write happened under the Mico's row lock.
    expect((w.db.bots.get("b1") as { localScripts?: boolean }).localScripts).toBe(true);
    expect(w.db.statements.some((sql) => /FROM bots WHERE id = \? FOR UPDATE/.test(sql))).toBe(true);
  });

  it("skips a weekend, a time outside the morning and a second brief the same local day", async () => {
    const saturday = new Date("2026-12-19T07:05:00.000Z");
    const w = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, saturday)).toEqual({ run: false, reason: "outside_window" });
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), w.db.bots.get("b1"), on, new Date("2026-12-14T13:00:00.000Z"))).toEqual({ run: false, reason: "outside_window" });
    const done = world({ bots: { b1: { morningBrief: setting({ lastDate: "2026-12-14" }) } }, routines: [{}] });
    expect(await evaluateMorningBrief(done.prisma as never, routineOf(done), done.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "same_day" });
    expect(needsYouView).not.toHaveBeenCalled();
  });

  it("re-checks the day under the lock, so a second wake-up that read old preferences starts nothing", async () => {
    const w = world({ bots: { b1: { morningBrief: setting({ lastDate: "2026-12-14" }) } }, routines: [{}] });
    const stale = { morningBrief: setting() };
    expect(await evaluateMorningBrief(w.prisma as never, routineOf(w), stale, on, NOW)).toEqual({ run: false, reason: "same_day" });
    expect(w.record()?.lastAt).toBeUndefined();
  });

  it("stays quiet after two weeks without the person, writing nothing, and starts again after their next turn", async () => {
    const idle = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], activity: new Date(NOW.getTime() - MORNING_BRIEF_IDLE_MS) });
    expect(await evaluateMorningBrief(idle.prisma as never, routineOf(idle), idle.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "inactive" });
    expect(idle.record()).toEqual(setting());
    expect(routineOf(idle).active).toBe(true);
    const back = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}], activity: new Date(NOW.getTime() - 60_000) });
    expect(await evaluateMorningBrief(back.prisma as never, routineOf(back), back.db.bots.get("b1"), on, NOW)).toEqual({ run: true });
  });

  it("is quiet when nothing needs the person, and when the list is the one of the last completed brief", async () => {
    vi.mocked(needsYouView).mockResolvedValue({ items: [], held: [item({ kind: "raised_look" })], truncated: false });
    const empty = world({ bots: { b1: { morningBrief: setting() } }, routines: [{}] });
    expect(await evaluateMorningBrief(empty.prisma as never, routineOf(empty), empty.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "nothing" });
    expect(empty.record()).toEqual(setting());

    vi.mocked(needsYouView).mockResolvedValue({ items: [item()], held: [], truncated: false });
    const lastAt = new Date(NOW.getTime() - DAY);
    const last = setting({ lastDate: "2026-12-11", lastFingerprint: morningBriefFingerprint([item()]), lastAt: lastAt.toISOString() });
    const same = world({ bots: { b1: { morningBrief: last } }, routines: [{}], runs: [{ routineId: "r1", status: "completed", createdAt: new Date(lastAt.getTime() + 1000), clientNonce: null }] });
    expect(await evaluateMorningBrief(same.prisma as never, routineOf(same), same.db.bots.get("b1"), on, NOW)).toEqual({ run: false, reason: "unchanged" });
    // Only a "Run now" completed since: the scheduled one failed, so the same list is told again.
    const failed = world({ bots: { b1: { morningBrief: last } }, routines: [{}], runs: [{ routineId: "r1", status: "completed", createdAt: new Date(lastAt.getTime() + 1000), clientNonce: `${ROUTINE_TEST_NONCE_PREFIX}x` }] });
    expect(await evaluateMorningBrief(failed.prisma as never, routineOf(failed), failed.db.bots.get("b1"), on, NOW)).toEqual({ run: true });
    // Something new: runs.
    vi.mocked(needsYouView).mockResolvedValue({ items: [item(), item({ key: "run:r2" })], held: [], truncated: false });
    const changed = world({ bots: { b1: { morningBrief: last } }, routines: [{}], runs: [{ routineId: "r1", status: "completed", createdAt: new Date(lastAt.getTime() + 1000), clientNonce: null }] });
    expect(await evaluateMorningBrief(changed.prisma as never, routineOf(changed), changed.db.bots.get("b1"), on, NOW)).toEqual({ run: true });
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
});

describe("updateMorningBrief", () => {
  beforeEach(() => {
    vi.mocked(createScheduleFromTool).mockImplementation(async (deps, input) => {
      const db = (deps.prisma as unknown as { __db: ReturnType<typeof world>["db"] }).__db;
      db.routines.push({
        id: `new-${db.routines.length + 1}`, botId: input.botId, spaceId: input.spaceId, userId: input.userId, active: true,
        createdAt: new Date(NOW.getTime() + db.routines.length), createdByTokenName: input.provenance?.createdByTokenName ?? null,
        timezone: input.timezone ?? "UTC", crons: [String(input.schedule.cron)], nextRunAt: NOW,
      });
      return { ok: true, routineId: `new-${db.routines.length}` } as never;
    });
  });
  const make = (start: Parameters<typeof world>[0] = {}) => {
    const w = world(start);
    Object.assign(w.prisma, { __db: w.db });
    return w;
  };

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
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("makes one managed routine in the chosen Mico's main chat, in the person's time zone, under the person's lock", async () => {
    const w = make();
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true, hour: 9, days: "every_day" }, on, NOW)).toEqual({ ok: true });
    const minute = morningBriefJitterMinute("u1", "s1");
    expect(createScheduleFromTool).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      botId: "b1", threadId: "t-b1", runIn: "chat", name: MORNING_BRIEF_ROUTINE_NAME, prompt: MORNING_BRIEF_PROMPT,
      timezone: "Europe/Madrid", schedule: { cron: `${minute} 9 * * *` }, provenance: { createdByTokenName: MORNING_BRIEF_SOURCE },
    }));
    expect(w.record()).toEqual({ enabled: true, hour: 9, days: "every_day", since: NOW.toISOString() });
    expect(w.db.statements.some((sql) => sql.includes("pg_advisory_xact_lock"))).toBe(true);
  });

  it("never rewrites a Mico's preferences it cannot read", async () => {
    const broken = { unknownKey: true };
    const w = make({ bots: { b1: broken } });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: false, code: "unreadable" });
    expect(w.db.bots.get("b1")).toEqual(broken);
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("is busy while another change is making the routine", async () => {
    const w = make({ bots: { b1: { morningBrief: setting({ creatingAt: new Date(NOW.getTime() - 60_000).toISOString() }) } } });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: false, code: "busy" });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("moves the brief to another Mico: the old routine and record go, the hour and days come along", async () => {
    const w = make({ bots: { b1: { morningBrief: setting({ hour: 10, days: "every_day" }) }, b2: {} }, routines: [{}] });
    expect(await updateMorningBrief(w.deps, person, { botId: "b2" }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines.map((row) => row.botId)).toEqual(["b2"]);
    expect(w.record("b1")).toBeUndefined();
    expect(w.record("b2")).toMatchObject({ enabled: true, hour: 10, days: "every_day" });
    expect(w.jobs.cancel).toHaveBeenCalled();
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

  it("keeps only the newest routine if two were made at once", async () => {
    const w = make({ bots: { b1: {}, b2: {} } });
    // A racing change on another Mico made its routine while this one was being made.
    vi.mocked(createScheduleFromTool).mockImplementationOnce(async () => {
      const base = { spaceId: "s1", userId: "u1", active: true, createdByTokenName: MORNING_BRIEF_SOURCE, timezone: "Europe/Madrid", crons: [], nextRunAt: NOW };
      w.db.routines.push({ ...base, id: "mine", botId: "b1", createdAt: NOW }, { ...base, id: "racing", botId: "b2", createdAt: new Date(NOW.getTime() + 10_000) });
      return { ok: true, routineId: "mine" } as never;
    });
    expect(await updateMorningBrief(w.deps, person, { botId: "b1", enabled: true }, on, NOW)).toEqual({ ok: true });
    expect(w.db.routines.map((row) => row.id)).toEqual(["racing"]);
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
    const prisma = { routine: { findUnique: vi.fn(async () => ({ spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: MORNING_BRIEF_SOURCE })) } };
    const run = { routineId: "r1", spaceId: "s1", userId: "u1", botId: "b1" };
    for (const trigger of ["routine", "webhook", "user"]) expect(await classifyManagedRoutineRun(prisma as never, { ...run, trigger })).toBe("brief");
    const gone = { routine: { findUnique: vi.fn(async () => null) } };
    expect(await classifyManagedRoutineRun(gone as never, { ...run, trigger: "routine" })).toBe("review");
  });
});
