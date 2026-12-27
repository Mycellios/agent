import {
  PROACTIVE_LOOK_CLAIM_TTL_MS,
  PROACTIVE_LOOK_IDLE_MS,
  PROACTIVE_LOOK_ROUTINE_NAME,
  OPEN_LOOPS_SOURCE,
  PENDING_REVIEW_SOURCE,
  PROACTIVE_LOOK_SOURCE,
  proactiveLookPrompt,
  ROUTINE_TEST_NONCE_PREFIX,
} from "@mycellios/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluateScheduledLook,
  classifyManagedRoutineRun,
  isProactiveLookRun,
  pauseProactiveLook,
  proactiveLookStatus,
  updateProactiveLook,
} from "./proactive-look.js";
import { createScheduleFromTool } from "./schedule-tools.js";

vi.mock("./schedule-tools.js", () => ({ createScheduleFromTool: vi.fn() }));

const scope = { spaceId: "s1", botId: "b1", userId: "u1" };
const on: Record<string, string | undefined> = { MYCELLIOS_PROACTIVE_LOOKS: "1" };
const NOW = new Date("2026-12-15T09:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;

type Row = {
  id: string;
  active: boolean;
  createdAt: Date;
  createdByTokenName: string | null;
  timezone?: string;
  crons?: string[];
  prompt?: string;
  nextRunAt?: Date | null;
};
type RunRow = { createdAt: Date; clientNonce: string | null; status: string; quiet: boolean };
/** A turn that started in a chat: only the person's own triggers count as using the product. */
type MessageRow = { createdAt: Date; threadId: string; trigger: string };

/**
 * One in-memory Mico. Transactions only take turns through the row lock the code asks for with
 * `SELECT ... FOR UPDATE`: without that statement concurrent callers interleave and the duplicate
 * and lost-update tests fail, as they would on Postgres.
 */
function mico(start: { prefs?: unknown; routines?: Row[]; botMissing?: boolean; runs?: RunRow[]; messages?: MessageRow[] } = {}) {
  const db = {
    prefs: structuredClone(start.prefs ?? null) as unknown,
    routines: [...(start.routines ?? [])],
    runs: start.runs ?? [],
    messages: start.messages ?? [],
  };
  let tail: Promise<void> = Promise.resolve();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const prismaBase = {
    routine: {
      deleteMany: vi.fn(async ({ where }: { where: { active: boolean; createdAt: { gte: Date } } }) => {
        const before = db.routines.length;
        db.routines = db.routines.filter((row) => !(row.active === where.active && row.createdAt >= where.createdAt.gte));
        return { count: before - db.routines.length };
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.routines.find((row) => row.id === where.id) ?? null),
      findFirst: vi.fn(async () => db.routines.find((row) => row.createdByTokenName === PROACTIVE_LOOK_SOURCE) ?? null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        Object.assign(db.routines.find((row) => row.id === where.id)!, data);
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; active?: boolean }; data: Partial<Row> }) => {
        const row = db.routines.find((item) => item.id === where.id && (where.active === undefined || item.active === where.active));
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      }),
    },
    thread: { findFirst: vi.fn(async () => ({ id: "t1" })) },
    bot: {
      findFirst: vi.fn(async () => (start.botMissing ? null : { micoPreferences: structuredClone(db.prefs) })),
    },
    run: {
      findMany: vi.fn(async ({ where, orderBy }: { where: { routineId: string; status?: string; quiet?: boolean; createdAt?: { gte: Date } }; orderBy?: unknown }) => {
        const rows = db.runs.filter(
          (run) =>
            (where.status === undefined || run.status === where.status) &&
            (where.quiet === undefined || run.quiet === where.quiet) &&
            (where.createdAt === undefined || run.createdAt >= where.createdAt.gte),
        );
        return orderBy ? [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()) : rows;
      }),
      findFirst: vi.fn(async ({ where }: { where: { threadId?: string; AND: Array<{ OR?: Array<Record<string, unknown>> }> } }) => {
        // The query must admit only the person's own turns: user/call_end, or a follow-up from a user message; never a
        // Space member's (requestedByUserId) nor an outside chat.
        const [triggers, requester, chat] = where.AND as [{ OR: Array<{ trigger: unknown; sourceMessage?: unknown }> }, { OR: Array<{ requestedByUserId: string | null }> }, { thread: { externalConversationId: null } }];
        expect(requester.OR).toEqual([{ requestedByUserId: null }, { requestedByUserId: "u1" }]);
        expect(chat).toEqual({ thread: { externalConversationId: null } });
        const allowed = triggers.OR.flatMap((entry) => (typeof entry.trigger === "string" ? [entry.trigger] : (entry.trigger as { in: string[] }).in));
        const rows = db.messages
          .filter((turn) => allowed.includes(turn.trigger) && (!where.threadId || turn.threadId === where.threadId))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return rows[0] ?? null;
      }),
    },
  };
  const prisma = {
    ...prismaBase,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      let release!: () => void;
      const mine = new Promise<void>((resolve) => (release = resolve));
      let locked = false;
      const tx = {
        $queryRaw: async (strings: TemplateStringsArray) => {
          expect(strings.join("?")).toMatch(/FROM bots WHERE id = \? FOR UPDATE/);
          const before = tail;
          tail = mine;
          await before;
          locked = true;
          return [];
        },
        bot: {
          findFirst: async () => {
            await tick();
            return start.botMissing ? null : { micoPreferences: structuredClone(db.prefs) };
          },
          update: async ({ data }: { data: { micoPreferences: unknown } }) => {
            expect(locked).toBe(true);
            await tick();
            db.prefs = structuredClone(data.micoPreferences);
          },
        },
        routine: {
          update: prismaBase.routine.update,
          findFirst: async () => {
            await tick();
            return db.routines.find((row) => row.createdByTokenName === PROACTIVE_LOOK_SOURCE) ?? null;
          },
        },
      };
      try {
        return await fn(tx);
      } finally {
        release();
      }
    },
  };
  const jobs = { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) };
  return { db, prisma, jobs, deps: { prisma, jobs, events: {} } as never };
}

function routineMade(db: { routines: Row[] }) {
  vi.mocked(createScheduleFromTool).mockImplementation((async () => {
    db.routines.push({ id: `r${db.routines.length + 1}`, active: true, createdAt: new Date(), createdByTokenName: PROACTIVE_LOOK_SOURCE, timezone: "UTC" });
    return { ok: true, routineId: "r1" };
  }) as never);
}
const proactive = (patch: object = {}) => ({ enabled: true, every: "daily", since: ago(HOUR).toISOString(), ...patch });
const lookRow = (): Row => ({ id: "r1", active: true, createdAt: ago(30 * 24 * HOUR), createdByTokenName: PROACTIVE_LOOK_SOURCE, timezone: "UTC", crons: ["0 8 * * *"] });

describe("updateProactiveLook", () => {
  beforeEach(() => vi.mocked(createScheduleFromTool).mockReset());

  it("refuses to turn a look on while the operator switch is off, but lets the person turn one off", async () => {
    const m = mico({ prefs: { proactive: proactive() }, routines: [lookRow()] });
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, { MYCELLIOS_PROACTIVE_LOOKS: "false" }, NOW)).toEqual({ ok: false, code: "off" });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
    expect(await updateProactiveLook(m.deps, scope, { enabled: false }, { MYCELLIOS_PROACTIVE_LOOKS: "false" }, NOW)).toEqual({ ok: true });
    expect(m.db.routines[0]!.active).toBe(false);
    expect(m.jobs.cancel).toHaveBeenCalled();
  });

  it("reports a missing Mico", async () => {
    expect(await updateProactiveLook(mico({ botMissing: true }).deps, scope, { enabled: true }, on, NOW)).toEqual({ ok: false, code: "not_found" });
  });

  it("leaves preferences it cannot read exactly as they are and makes nothing", async () => {
    const odd = { showPlan: false, aFutureKey: 1 };
    const m = mico({ prefs: odd });
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)).toEqual({ ok: false, code: "unreadable" });
    expect(m.db.prefs).toEqual(odd);
    expect(createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("makes one managed routine in the main chat, marked in its provenance, and records the setting", async () => {
    const m = mico({ prefs: { showPlan: false } });
    routineMade(m.db);
    expect(await updateProactiveLook(m.deps, scope, { enabled: true, every: "every_4h", focus: "  my   inbox " }, on, NOW)).toEqual({ ok: true });
    expect(createScheduleFromTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...scope,
        runIn: "chat",
        name: PROACTIVE_LOOK_ROUTINE_NAME,
        prompt: proactiveLookPrompt("my inbox"),
        schedule: { cron: "0 */4 * * *" },
        provenance: { createdByTokenName: PROACTIVE_LOOK_SOURCE },
      }),
    );
    // Other preferences survive; the claim is gone once the routine exists.
    expect(m.db.prefs).toEqual({ showPlan: false, proactive: { enabled: true, every: "every_4h", focus: "my inbox", since: NOW.toISOString() } });
  });

  it("makes exactly one routine when several turn-ons arrive at once", async () => {
    const m = mico();
    routineMade(m.db);
    const results = await Promise.all(Array.from({ length: 4 }, () => updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)));
    // The later calls either find the claim ("busy") or the finished routine (a plain update).
    for (const result of results) expect(result.ok || (!result.ok && result.code === "busy")).toBe(true);
    expect(m.db.routines).toHaveLength(1);
    expect(createScheduleFromTool).toHaveBeenCalledTimes(1);
  });

  it("does not lose a concurrent edit of another preference to the lock-free read", async () => {
    const m = mico({ prefs: { proactive: proactive() }, routines: [lookRow()] });
    await Promise.all([
      updateProactiveLook(m.deps, scope, { focus: "customers" }, on, NOW),
      updateProactiveLook(m.deps, scope, { every: "hourly" }, on, NOW),
    ]);
    expect(m.db.prefs).toMatchObject({ proactive: { focus: "customers", every: "hourly" } });
  });

  it("takes over a claim abandoned by a crash, and waits while a live one exists", async () => {
    const claimed = { proactive: { enabled: true, every: "daily", creatingAt: NOW.toISOString() } };
    const busy = mico({ prefs: claimed });
    expect(await updateProactiveLook(busy.deps, scope, { enabled: true }, on, new Date(NOW.getTime() + 60_000))).toEqual({ ok: false, code: "busy" });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
    const stale = mico({ prefs: claimed });
    routineMade(stale.db);
    expect(await updateProactiveLook(stale.deps, scope, { enabled: true }, on, new Date(NOW.getTime() + PROACTIVE_LOOK_CLAIM_TTL_MS + 1))).toEqual({ ok: true });
    expect(stale.db.routines).toHaveLength(1);
  });

  it("releases the claim and drops a half-made row when creation fails, so the person can retry", async () => {
    const m = mico();
    vi.mocked(createScheduleFromTool).mockImplementationOnce((async () => {
      m.db.routines.push({ id: "half", active: false, createdAt: NOW, createdByTokenName: PROACTIVE_LOOK_SOURCE });
      return { error: "Could not schedule the reminder. Try again." };
    }) as never);
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)).toMatchObject({ ok: false, code: "failed" });
    expect(m.db.routines).toHaveLength(0);
    expect(m.db.prefs).toMatchObject({ proactive: { enabled: false } });
    expect((m.db.prefs as { proactive: { creatingAt?: string } }).proactive.creatingAt).toBeUndefined();
    routineMade(m.db);
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)).toEqual({ ok: true });
  });

  it("a routine the owner deleted stays deleted: only turning it on again makes a new one", async () => {
    // The setting says on, but no routine exists any more.
    const m = mico({ prefs: { proactive: proactive() } });
    expect((await proactiveLookStatus(m.prisma as never, scope, on, NOW))?.enabled).toBe(false);
    expect(createScheduleFromTool).not.toHaveBeenCalled();
    // Changing the frequency or focus never remakes it.
    expect(await updateProactiveLook(m.deps, scope, { every: "hourly" }, on, NOW)).toEqual({ ok: true });
    expect(createScheduleFromTool).not.toHaveBeenCalled();
    routineMade(m.db);
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)).toEqual({ ok: true });
    expect(createScheduleFromTool).toHaveBeenCalledTimes(1);
  });

  it("turning it on again is the only way out of a pause: it clears the reason and restarts the count", async () => {
    const paused = { proactive: { enabled: false, every: "daily", pausedReason: "unanswered", since: "2026-11-01T00:00:00.000Z" } };
    const m = mico({ prefs: paused, routines: [{ ...lookRow(), active: false, nextRunAt: null }] });
    expect(await updateProactiveLook(m.deps, scope, { every: "hourly" }, on, NOW)).toEqual({ ok: true });
    expect((m.db.prefs as { proactive: { pausedReason?: string } }).proactive.pausedReason).toBe("unanswered");
    expect(m.db.routines[0]!.active).toBe(false);
    expect(await updateProactiveLook(m.deps, scope, { enabled: true }, on, NOW)).toEqual({ ok: true });
    expect(m.db.prefs).toEqual({ proactive: { enabled: true, every: "hourly", since: NOW.toISOString() } });
    expect(m.db.routines[0]).toMatchObject({ active: true, crons: ["0 * * * *"] });
    expect(m.db.routines[0]!.nextRunAt).toBeInstanceOf(Date);
    expect(m.jobs.enqueue).toHaveBeenCalled();
  });

  it("adds an earlier internal check when sources are enabled and restores the cron when cleared", async () => {
    const m = mico({ prefs: { proactive: proactive() }, routines: [lookRow()] });
    await updateProactiveLook(m.deps, scope, { eventSources: ["gmail"], eventFilter: " urgent   requests " }, on, NOW);
    expect(m.db.routines[0]!.nextRunAt?.toISOString()).toBe("2026-12-15T09:05:00.000Z");
    expect(await proactiveLookStatus(m.prisma as never, scope, on, NOW)).toMatchObject({
      nextRunAt: "2026-12-16T08:00:00.000Z",
      eventSources: ["gmail"],
      eventFilter: "urgent requests",
      recentEvents: [],
    });
    await updateProactiveLook(m.deps, scope, { eventSources: [], eventFilter: "" }, on, NOW);
    expect(m.db.routines[0]!.nextRunAt?.toISOString()).toBe("2026-12-16T08:00:00.000Z");
  });

  it("brings the routine in line when the frequency or the focus changes", async () => {
    const m = mico({ prefs: { proactive: proactive() }, routines: [lookRow()] });
    await updateProactiveLook(m.deps, scope, { every: "twice_daily", focus: "invoices <b>" }, on, NOW);
    expect(m.db.routines[0]).toMatchObject({ crons: ["0 8,18 * * *"], prompt: proactiveLookPrompt("invoices <b>"), active: true });
    await updateProactiveLook(m.deps, scope, { focus: "" }, on, NOW);
    expect(m.db.routines[0]!.prompt).toBe(proactiveLookPrompt());
  });
});

describe("proactiveLookStatus", () => {
  it("reports unavailable while the switch is off, and unreadable preferences without touching them", async () => {
    const odd = { aFutureKey: 1 };
    const m = mico({ prefs: odd });
    expect(await proactiveLookStatus(m.prisma as never, scope, { MYCELLIOS_PROACTIVE_LOOKS: "false" }, NOW)).toMatchObject({ available: false, enabled: false, unreadable: true });
    expect(m.db.prefs).toEqual(odd);
  });

  it("is available by default with the switch unset, while a Mico's own look stays off until turned on", async () => {
    const m = mico();
    expect(await proactiveLookStatus(m.prisma as never, scope, {}, NOW)).toMatchObject({ available: true, enabled: false, unreadable: false });
    expect(await evaluateScheduledLook(m.prisma as never, { id: "r1", spaceId: "s1", userId: "u1", botId: "b1", threadId: "t1" }, null, {}, NOW)).toMatchObject({ run: false, reason: "paused" });
  });

  it("counts only scheduled looks of the last 24 hours, never a Run now", async () => {
    const m = mico({
      prefs: { proactive: proactive() },
      routines: [lookRow()],
      runs: [
        { createdAt: ago(HOUR), clientNonce: "routine-timer:r1:x", status: "completed", quiet: true },
        { createdAt: ago(2 * HOUR), clientNonce: null, status: "completed", quiet: true },
        { createdAt: ago(3 * HOUR), clientNonce: `${ROUTINE_TEST_NONCE_PREFIX}abc`, status: "completed", quiet: false },
        { createdAt: ago(25 * HOUR), clientNonce: "routine-timer:r1:y", status: "completed", quiet: true },
      ],
    });
    expect(await proactiveLookStatus(m.prisma as never, scope, on, NOW)).toMatchObject({ available: true, enabled: true, looksToday: 2, dailyLimit: 24, routineId: "r1" });
  });
});

describe("evaluateScheduledLook", () => {
  const routine = { id: "r1", spaceId: "s1", userId: "u1", botId: "b1", threadId: "t1" };
  const timer = (age: number, quiet = true): RunRow => ({ createdAt: ago(age), clientNonce: "routine-timer:r1:z", status: "completed", quiet });
  const userSaid = (age: number): MessageRow => ({ createdAt: ago(age), threadId: "t1", trigger: "user" });
  const evaluate = (m: ReturnType<typeof mico>, prefs: unknown, env = on) => evaluateScheduledLook(m.prisma as never, routine, prefs, env, NOW);

  it("starts a look when the person is active and nothing holds it back", async () => {
    const m = mico({ messages: [userSaid(HOUR)] });
    expect(await evaluate(m, { proactive: proactive() })).toEqual({ run: true });
  });

  it("does nothing while the switch is off or the setting is off, paused or unreadable", async () => {
    const m = mico({ messages: [userSaid(HOUR)] });
    expect(await evaluate(m, { proactive: proactive() }, { MYCELLIOS_PROACTIVE_LOOKS: "false" })).toMatchObject({ run: false, reason: "off" });
    expect(await evaluate(m, { proactive: proactive() }, { MYCELLIOS_PROACTIVE_LOOKS: "0" })).toMatchObject({ run: false, reason: "off" });
    expect(await evaluate(m, null)).toMatchObject({ run: false, reason: "paused" });
    expect(await evaluate(m, { proactive: proactive({ enabled: false }) })).toMatchObject({ run: false, reason: "paused" });
    expect(await evaluate(m, { proactive: proactive({ pausedReason: "inactive" }) })).toMatchObject({ run: false, reason: "paused" });
    expect(await evaluate(m, { aFutureKey: 1 })).toMatchObject({ run: false, reason: "paused" });
    expect(m.prisma.run.findMany).not.toHaveBeenCalled();
  });

  it("holds back at the daily limit and a Run now never uses it up", async () => {
    const full = mico({ messages: [userSaid(HOUR)], runs: Array.from({ length: 24 }, (_, i) => timer(i * 1000 + 1000)) });
    expect(await evaluate(full, { proactive: proactive() })).toEqual({ run: false, reason: "budget" });
    const one = mico({ messages: [userSaid(HOUR)], runs: [...Array.from({ length: 23 }, (_, i) => timer(i * 1000 + 1000)), { createdAt: ago(500), clientNonce: `${ROUTINE_TEST_NONCE_PREFIX}now`, status: "completed", quiet: false }] });
    expect(await evaluate(one, { proactive: proactive() })).toEqual({ run: true });
  });

  it("pauses after two weeks without the person using the product", async () => {
    const m = mico({ messages: [userSaid(PROACTIVE_LOOK_IDLE_MS + HOUR)] });
    const prefs = { proactive: proactive({ since: ago(PROACTIVE_LOOK_IDLE_MS + 2 * HOUR).toISOString() }) };
    expect(await evaluate(m, prefs)).toEqual({ run: false, reason: "inactive", pause: true });
    const recent = mico({ messages: [userSaid(PROACTIVE_LOOK_IDLE_MS - HOUR)] });
    expect(await evaluate(recent, prefs)).toEqual({ run: true });
  });

  it("a webhook or messaging payload stored as a message is not the person using the product", async () => {
    const m = mico({ messages: [{ ...userSaid(HOUR), trigger: "webhook" }, { ...userSaid(2 * HOUR), trigger: "routine" }] });
    const prefs = { proactive: proactive({ since: ago(PROACTIVE_LOOK_IDLE_MS + 2 * HOUR).toISOString() }) };
    expect(await evaluate(m, prefs)).toMatchObject({ pause: true, reason: "inactive" });
  });

  it("the person's follow-up reply counts as an answer", async () => {
    const raised = [timer(5 * HOUR, false), timer(10 * HOUR, false)];
    const prefs = { proactive: proactive({ since: ago(20 * HOUR).toISOString() }) };
    const m = mico({ runs: raised, messages: [{ ...userSaid(7 * HOUR), trigger: "follow_up" }] });
    expect(await evaluate(m, prefs)).toEqual({ run: true });
  });

  it("pauses when two raised looks in a row got no answer, not when the person answered one", async () => {
    const raised = [timer(5 * HOUR, false), timer(10 * HOUR, false)];
    const prefs = { proactive: proactive({ since: ago(20 * HOUR).toISOString() }) };
    // The person is active elsewhere but never replied in this chat after those looks.
    const silent = mico({ runs: raised, messages: [{ ...userSaid(15 * HOUR), threadId: "other" }, userSaid(30 * HOUR)] });
    expect(await evaluate(silent, prefs)).toEqual({ run: false, reason: "unanswered", pause: true });
    const answered = mico({ runs: raised, messages: [userSaid(7 * HOUR)] });
    expect(await evaluate(answered, prefs)).toEqual({ run: true });
    // One raised look is not enough, and quiet looks are not raised ones.
    const one = mico({ runs: [timer(5 * HOUR, false), timer(10 * HOUR, true)], messages: [userSaid(30 * HOUR)] });
    expect(await evaluate(one, prefs)).toEqual({ run: true });
  });

  it("does not pause after two Today events but counts two urgent interruptions", async () => {
    const runs = [5,10].map((age,i)=>({...timer(age*HOUR,false),id:String(i),clientNonce:"look-event:r1:"+i}));
    const m=mico({runs,messages:[userSaid(30*HOUR)]});
    const prefs={proactive:proactive({since:ago(20*HOUR).toISOString()})};
    const findMany=vi.fn().mockResolvedValueOnce([{runId:"0"},{runId:"1"}]).mockResolvedValueOnce([]);
    Object.assign(m.prisma,{event:{findMany}});
    expect(await evaluate(m,prefs)).toEqual({run:true});
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({payload:{path:["notice"],string_starts_with:"look:today:"}})}));
    expect(await evaluate(m,prefs)).toMatchObject({reason:"unanswered",pause:true});
  });

  it("does not count looks raised before the person last turned it on", async () => {
    const m = mico({ runs: [timer(5 * HOUR, false), timer(10 * HOUR, false)], messages: [userSaid(30 * HOUR)] });
    const prefs = { proactive: proactive({ since: ago(2 * HOUR).toISOString() }) };
    expect(await evaluate(m, prefs)).toEqual({ run: true });
  });
});

describe("pauseProactiveLook", () => {
  it("records why, turns the routine off and cancels its next wake-up", async () => {
    const m = mico({ prefs: { showPlan: true, proactive: proactive() }, routines: [lookRow()] });
    await pauseProactiveLook(m.deps, { id: "r1", ...scope }, "unanswered");
    expect(m.db.prefs).toMatchObject({ showPlan: true, proactive: { enabled: false, pausedReason: "unanswered" } });
    expect(m.db.routines[0]).toMatchObject({ active: false, nextRunAt: null });
    expect(m.jobs.cancel).toHaveBeenCalled();
  });

  it("never rewrites preferences it cannot read, yet still stops the routine", async () => {
    const odd = { aFutureKey: 1 };
    const m = mico({ prefs: odd, routines: [lookRow()] });
    await pauseProactiveLook(m.deps, { id: "r1", ...scope }, "inactive");
    expect(m.db.prefs).toEqual(odd);
    expect(m.db.routines[0]!.active).toBe(false);
  });
});

describe("isProactiveLookRun", () => {
  const run = { routineId: "r1", spaceId: "s1", userId: "u1", botId: "b1" };
  const row = { spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: PROACTIVE_LOOK_SOURCE };
  const prismaWith = (value: object | null) => ({ routine: { findUnique: vi.fn(async () => value) } }) as never;

  it("recognises the managed routine by its provenance, so a rename changes nothing", async () => {
    expect(await isProactiveLookRun(prismaWith({ ...row, name: "Mi revisión" }), run)).toBe(true);
  });

  it("is false for a routine that only shares the name, another owner or another Mico", async () => {
    expect(await isProactiveLookRun(prismaWith({ ...row, createdByTokenName: null, name: PROACTIVE_LOOK_ROUTINE_NAME }), run)).toBe(false);
    expect(await isProactiveLookRun(prismaWith({ ...row, userId: "u2" }), run)).toBe(false);
    expect(await isProactiveLookRun(prismaWith({ ...row, botId: "b2" }), run)).toBe(false);
    expect(await isProactiveLookRun(prismaWith(null), run)).toBe(false);
    expect(await isProactiveLookRun({} as never, { ...run, routineId: null })).toBe(false);
  });
});

describe("classifyManagedRoutineRun", () => {
  const run = { routineId: "r1", trigger: "webhook", spaceId: "s1", userId: "u1", botId: "b1" };
  const row = { spaceId: "s1", userId: "u1", botId: "b1", createdByTokenName: PROACTIVE_LOOK_SOURCE };
  const prismaWith = (value: object | null) => {
    const findUnique = vi.fn(async () => value);
    return { prisma: { routine: { findUnique } } as never, findUnique };
  };

  it("restricts a webhook-started turn of the managed look, whatever the trigger", async () => {
    expect(await classifyManagedRoutineRun(prismaWith(row).prisma, run)).toBe("look");
    expect(await classifyManagedRoutineRun(prismaWith({ ...row, createdByTokenName: PENDING_REVIEW_SOURCE }).prisma, run)).toBe("review");
  });

  it("reads once and fails closed when the routine is already gone", async () => {
    const gone = prismaWith(null);
    expect(await classifyManagedRoutineRun(gone.prisma, run)).toBe("review");
    expect(gone.findUnique).toHaveBeenCalledTimes(1);
    expect(await classifyManagedRoutineRun({} as never, { ...run, trigger: "routine", routineId: null })).toBe("review");
  });

  it("leaves an ordinary run, another owner's routine and a run without a routine alone", async () => {
    expect(await classifyManagedRoutineRun(prismaWith({ ...row, createdByTokenName: null }).prisma, run)).toBeNull();
    expect(await classifyManagedRoutineRun(prismaWith({ ...row, userId: "u2" }).prisma, run)).toBeNull();
    expect(await classifyManagedRoutineRun({} as never, { ...run, trigger: "user", routineId: null })).toBeNull();
  });

  it("restricts the evening check of open loops by its provenance or its own nonce, and never a credential's routine", async () => {
    expect(await classifyManagedRoutineRun(prismaWith({ ...row, createdByTokenName: OPEN_LOOPS_SOURCE }).prisma, run)).toBe("loops");
    // Its run keeps the provenance on itself, also once its routine is gone.
    expect(await classifyManagedRoutineRun({} as never, { ...run, trigger: "routine", routineId: null, clientNonce: "mycellios:open-loops:b1:2026-12-16T18:00:00.000Z" })).toBe("loops");
    // The same name behind a credential is an ordinary routine; a deleted routine still fails closed.
    expect(await classifyManagedRoutineRun(prismaWith({ ...row, createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: "tok-1" }).prisma, run)).toBeNull();
    expect(await classifyManagedRoutineRun(prismaWith(null).prisma, { ...run, trigger: "routine" })).toBe("review");
  });
});
