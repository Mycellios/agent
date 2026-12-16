import { randomUUID } from "node:crypto";
import { isMorningBriefRun, localClock, MORNING_BRIEF_SOURCE, PROACTIVE_LOOK_SOURCE, unmanagedRoutineWhere } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, claimRoutineEvent, createDb, createSpaceForMember, failedWorkByBot, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  claimMorningBriefRun,
  evaluateMorningBrief,
  loadMorningBriefContext,
  morningBriefStatus,
  prepareMorningBriefTurn,
  queueManualMorningBrief,
  realignMorningBriefTimezone,
  updateMorningBrief,
} from "./morning-brief.js";
import { archiveBot, destroyBot } from "./child-bots.js";
import { collectNeedsYou } from "./needs-you.js";
import { classifyManagedRoutineRun } from "./proactive-look.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
type Routine = { id: string; spaceId: string; userId: string; botId: string; timezone: string };
const on = { MYCELLIOS_CHIEF_OF_STAFF: "true", MYCELLIOS_MORNING_BRIEF: "true" };
const MINUTE = 60_000;
// Two lists' fingerprints (the stored form: 16 hex characters).
const LIST_1 = "0123456789abcdef";
const LIST_2 = "fedcba9876543210";
const DAY = 24 * 60 * MINUTE;
/**
 * Every instant is relative to the database's own clock (some reads use now() in SQL), so the suite
 * never expires: `now` is the latest Wednesday 08:05 in Madrid at or before the database's now, the
 * occurrence five minutes earlier, and `today` its local date. Set in beforeAll.
 */
let now: Date;
let occurrence: Date;
let today: string;
const at = (days: number, from = now) => new Date(from.getTime() + days * DAY);
const localDate = (instant: Date, zone = "Europe/Madrid") => localClock(instant, zone)!.date;

/** The instant of hh:mm local time in a zone on a local date (YYYY-MM-DD), searched around that date. */
function localMoment(date: string, zone: string, hour: number, minute: number): Date {
  const midnightUtc = Date.parse(`${date}T00:00:00.000Z`);
  for (let delta = -18 * 60; delta <= 42 * 60; delta += 1) {
    const candidate = new Date(midnightUtc + delta * MINUTE);
    const clock = localClock(candidate, zone)!;
    if (clock.date === date && clock.minutes === hour * 60 + minute) return candidate;
  }
  throw new Error("no such local moment");
}
/** The local date `days` after a local date. */
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00.000Z`) + days * DAY).toISOString().slice(0, 10);

/**
 * The morning brief against real PostgreSQL, inside the owner's tenant context as the worker and
 * the API run it, with real concurrency (each call its own transaction on its own connection): the
 * person's lock, the Mico rows in id order, the managed routine and its record, one model turn a
 * day per person across Spaces (scheduled or asked for), the attempt kept apart from the last
 * delivery, a move between Micos that never loses the brief, and a failure the brief reports that
 * stays listed. Run once as a superuser and once as a role without BYPASSRLS.
 */
describePostgres("Morning brief (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];
  const spaces: string[] = [];

  async function provision(timezone: string | null = "Europe/Madrid"): Promise<Identity> {
    const address = `morning-brief-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("morning-brief fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    spaces.push(identity.spaceId);
    await system.user.update({ where: { id: identity.userId }, data: { timezone } });
    return identity;
  }
  /** Another Mico of the same person, with its main chat unless `chat` is false. */
  async function mico(who: Identity, spaceId = who.spaceId, chat = true): Promise<Identity> {
    const bot = await system.bot.create({ data: { userId: who.userId, spaceId, name: `Mico ${randomUUID().slice(0, 6)}`, color: "ink" } });
    const thread = chat ? await system.thread.create({ data: { userId: who.userId, spaceId, botId: bot.id } }) : null;
    return { userId: who.userId, spaceId, botId: bot.id, threadId: thread?.id ?? "" };
  }
  const scopeOf = (who: { spaceId: string; userId: string }) => ({ spaceId: who.spaceId, userId: who.userId });
  const deps = () => ({
    prisma: db.prisma,
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), close: vi.fn(async () => undefined) },
    events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) },
  });
  const update = (who: Identity, patch: Parameters<typeof updateMorningBrief>[2], when: Date = now) =>
    runAsTenant(scopeOf(who), () => updateMorningBrief(deps() as never, scopeOf(who), patch, on, when));
  async function run(who: Identity, data: Record<string, unknown>) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, taskId: task.id, trigger: "user", status: "queued", ...data } });
  }
  const waiting = (who: Identity) => run(who, { status: "waiting_input", createdAt: new Date(now.getTime() - 30 * MINUTE) });
  const routineOf = (who: { spaceId: string; userId: string }) =>
    system.routine.findFirstOrThrow({ where: { userId: who.userId, spaceId: who.spaceId, createdByTokenName: MORNING_BRIEF_SOURCE } });
  const prefsOf = async (botId: string) => (await system.bot.findUniqueOrThrow({ where: { id: botId }, select: { micoPreferences: true } })).micoPreferences as Record<string, unknown> | null;
  const recordOf = async (botId: string) => ((await prefsOf(botId)) ?? {}).morningBrief as Record<string, unknown> | undefined;
  const briefRuns = (userId: string) => system.run.findMany({ where: { userId, clientNonce: { startsWith: "mycellios:morning-brief:" } }, orderBy: { createdAt: "asc" } });

  /** The brief routine is due at `scheduledAt`, as the scheduler leaves it before a wake-up. */
  async function due(who: { spaceId: string; userId: string }, scheduledAt = occurrence) {
    const routine = await routineOf(who);
    await system.routine.update({ where: { id: routine.id }, data: { nextRunAt: scheduledAt } });
    return { ...routine, nextRunAt: scheduledAt };
  }
  /** One wake-up's claim, as wakeRoutine makes it. */
  function claim(who: Identity, routine: Routine & { threadId: string | null }, options: { scheduledAt?: Date; at?: Date; fingerprint?: string } = {}) {
    const when = options.at ?? now;
    return runAsTenant(scopeOf(who), () => claimMorningBriefRun(db.prisma, {
      routine: { id: routine.id, spaceId: routine.spaceId, userId: routine.userId, botId: routine.botId, timezone: routine.timezone },
      scheduledAt: options.scheduledAt ?? occurrence,
      nextRunAt: at(1, options.scheduledAt ?? occurrence),
      threadId: routine.threadId!,
      prompt: "brief",
      fingerprint: options.fingerprint ?? LIST_1,
      env: on,
      now: when,
    }));
  }
  function manual(who: Identity, routine: { id: string; botId: string; threadId: string | null }, when = now) {
    return runAsTenant(scopeOf(who), () => queueManualMorningBrief(db.prisma, {
      person: scopeOf(who), routine: { id: routine.id, botId: routine.botId, active: true }, threadId: routine.threadId!, prompt: "brief", env: on, now: when,
    }));
  }
  const runOf = (claimed: Awaited<ReturnType<typeof claim>>) => (claimed && "run" in claimed ? claimed.run : null);

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const clock = (await system.$queryRaw<{ clock: Date }[]>`SELECT now() AS clock`)[0]!.clock;
    // The latest Wednesday 08:05 in Madrid at or before the database's clock.
    for (let back = 0; back <= 8; back += 1) {
      const candidate = localMoment(plusDays(localDate(clock), -back), "Europe/Madrid", 8, 5);
      if (candidate.getTime() <= clock.getTime() && localClock(candidate, "Europe/Madrid")!.weekday === 3) {
        now = candidate;
        break;
      }
    }
    occurrence = new Date(now.getTime() - 5 * MINUTE);
    today = localDate(now);
  });

  /** A Madrid 08:05 within the last 23 hours of the database's clock (for reads that use SQL now()). */
  async function recentMorning(): Promise<Date> {
    const clock = (await system.$queryRaw<{ clock: Date }[]>`SELECT now() AS clock`)[0]!.clock;
    const from = new Date(clock.getTime() - 23 * 60 * MINUTE);
    for (const offset of [0, 1]) {
      const candidate = localMoment(plusDays(localDate(from), offset), "Europe/Madrid", 8, 5);
      if (candidate.getTime() > from.getTime()) return candidate;
    }
    throw new Error("no recent morning");
  }

  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: identities.map((identity) => identity.userId) } } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("is made by the owner, admits one brief on a weekday morning when something waits, and gives the turn the list", async () => {
    const owner = await provision();
    await system.bot.update({ where: { id: owner.botId }, data: { micoPreferences: { showPlan: false } } });
    expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
    const routine = await routineOf(owner);
    expect(routine).toMatchObject({ botId: owner.botId, threadId: owner.threadId, timezone: "Europe/Madrid", active: true, name: "Morning brief", createdByTokenId: null });
    expect(routine.crons[0]).toMatch(/^\d{1,2} 8 \* \* 1-5$/);
    expect(await prefsOf(owner.botId)).toEqual({ showPlan: false, morningBrief: { enabled: true, hour: 8, days: "weekdays", since: now.toISOString() } });

    const gate = (when = now) => runAsTenant(scopeOf(owner), async () => {
      const bot = await db.prisma.bot.findUniqueOrThrow({ where: { id: owner.botId }, select: { micoPreferences: true } });
      return evaluateMorningBrief(db.prisma, routine, bot.micoPreferences, on, when);
    });
    expect(await gate()).toEqual({ run: false, reason: "nothing" });

    // A question waits: the gate says run and writes nothing; the claim consumes the day with the run.
    await waiting(owner);
    const passed = await gate();
    expect(passed).toEqual({ run: true, fingerprint: expect.any(String), date: today });
    expect(await recordOf(owner.botId)).not.toHaveProperty("lastDate");
    const claimed = await claim(owner, await due(owner), { fingerprint: passed.run ? passed.fingerprint : "" });
    const brief = runOf(claimed)!;
    expect(brief).toMatchObject({ trigger: "routine", routineId: routine.id, clientNonce: `mycellios:morning-brief:${owner.userId}:${now.toISOString()}`, status: "queued" });
    expect(await recordOf(owner.botId)).toMatchObject({ lastDate: today, lastAt: now.toISOString(), attemptRunId: brief.id });
    expect((await routineOf(owner)).nextRunAt).toEqual(at(1, occurrence));
    expect(await gate(new Date(now.getTime() + 30 * MINUTE))).toEqual({ run: false, reason: "same_day" });

    // Its turn gets the list as data, inside the morning window; the record's attempt keeps that list.
    const turn = await runAsTenant(scopeOf(owner), () => prepareMorningBriefTurn(db.prisma, brief, on, new Date(now.getTime() + 2 * MINUTE)));
    expect(turn).toMatchObject({ ok: true, note: expect.stringMatching(/\[now\] question; Mico: .*; chat: \/app\//) });
    expect(await recordOf(owner.botId)).toMatchObject({ attemptFingerprint: passed.run ? passed.fingerprint : "" });
    // Four hours later the same turn (after a wait) is past its window: quiet, no model.
    expect(await runAsTenant(scopeOf(owner), () => prepareMorningBriefTurn(db.prisma, brief, on, new Date(now.getTime() + 4 * 60 * MINUTE))))
      .toEqual({ ok: false, reason: "outside_window" });

    // The next morning, after that brief completed with a message, the same list is not told again.
    await system.run.update({ where: { id: brief.id }, data: { status: "completed", quiet: false } });
    expect(await gate(at(1))).toEqual({ run: false, reason: "unchanged" });
    expect(await runAsTenant(scopeOf(owner), () => loadMorningBriefContext(db.prisma, scopeOf(owner), on, now))).toMatch(/\[now\] question/);
    expect(await runAsTenant(scopeOf(owner), () => morningBriefStatus(db.prisma, scopeOf(owner), on, now)))
      .toMatchObject({ available: true, enabled: true, botId: owner.botId, timezone: "Europe/Madrid", pausedReason: null, lastBriefAt: now.toISOString() });
  });

  it("keeps listing a failure in the sender's main chat after the brief that reports it", async () => {
    // Before: the brief's own run, newer in the same chat, made the failure look replaced.
    // The sidebar counts failures of the last day by the database's clock: this test lives near it.
    const morning = await recentMorning();
    const owner = await provision();
    const failed = await run(owner, { status: "failed", createdAt: new Date(morning.getTime() - 20 * MINUTE) });
    const list = () => runAsTenant(scopeOf(owner), () => collectNeedsYou(db.prisma, scopeOf(owner), new Date(morning.getTime() + 10 * MINUTE)));
    const sidebar = () => runAsTenant(scopeOf(owner), () => failedWorkByBot(db.prisma, owner.userId, [{ botId: owner.botId, threadId: owner.threadId }]));
    expect((await list()).items.map((item) => item.key)).toEqual([`failed:${failed.id}`]);
    await update(owner, { botId: owner.botId, enabled: true, days: "every_day" }, morning);
    const routine = await due(owner, new Date(morning.getTime() - 5 * MINUTE));
    const brief = runOf(await claim(owner, routine, { scheduledAt: routine.nextRunAt, at: morning }))!;
    await system.run.update({ where: { id: brief.id }, data: { status: "completed", quiet: false } });
    expect((await list()).items.map((item) => item.key)).toEqual([`failed:${failed.id}`]);
    expect((await sidebar()).get(owner.botId)).toMatchObject({ count: 1, latestRunId: failed.id });
    // A turn the person starts afterwards still replaces it, as before.
    await run(owner, { status: "completed", createdAt: new Date(morning.getTime() + 5 * MINUTE) });
    expect((await list()).items).toEqual([]);
    expect((await sidebar()).get(owner.botId)).toBeUndefined();
  });

  it("lets an ordinary routine run without a nonce replace a failure, in the list and in the sidebar", async () => {
    // Before: the brief's exclusion tested the nonce with LIKE, and NOT (TRUE AND NULL) is unknown, so a
    // later routine run with no nonce never counted as newer and the failure stayed listed.
    const morning = await recentMorning();
    const owner = await provision();
    const failed = await run(owner, { status: "failed", createdAt: new Date(morning.getTime() - 20 * MINUTE) });
    const list = () => runAsTenant(scopeOf(owner), () => collectNeedsYou(db.prisma, scopeOf(owner), new Date(morning.getTime() + 10 * MINUTE)));
    const sidebar = () => runAsTenant(scopeOf(owner), () => failedWorkByBot(db.prisma, owner.userId, [{ botId: owner.botId, threadId: owner.threadId }]));
    expect((await list()).items.map((item) => item.key)).toEqual([`failed:${failed.id}`]);
    expect((await sidebar()).get(owner.botId)).toMatchObject({ latestRunId: failed.id });
    const later = await run(owner, { trigger: "routine", clientNonce: null, status: "completed", createdAt: new Date(morning.getTime() - 10 * MINUTE) });
    expect(later.clientNonce).toBeNull();
    expect((await list()).items).toEqual([]);
    expect((await sidebar()).get(owner.botId)).toBeUndefined();
  });

  it("makes one run when two wake-ups of the same occurrence race", async () => {
    const owner = await provision();
    await waiting(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    const routine = await due(owner);
    const results = await Promise.all([claim(owner, routine), claim(owner, routine), claim(owner, routine)]);
    const made = results.map(runOf).filter(Boolean);
    expect(made).toHaveLength(1);
    expect(results.filter((result) => result === null)).toHaveLength(2);
    expect(await briefRuns(owner.userId)).toHaveLength(1);
    expect(await recordOf(owner.botId)).toMatchObject({ lastDate: today, attemptRunId: made[0]!.id });
    expect((await routineOf(owner)).nextRunAt).toEqual(at(1, occurrence));
  });

  it("admits one brief a day per person across Spaces and Micos, scheduled or asked for, even at the same moment", async () => {
    const owner = await provision();
    const secondSpace = (await runAsSystem("morning-brief fixture", () =>
      createSpaceForMember(db.prisma, { currentSpaceId: owner.spaceId, userId: owner.userId, name: "Second" }))).id;
    spaces.push(secondSpace);
    const there = await mico(owner, secondSpace);
    await waiting(owner);
    await waiting(there);
    await update(owner, { botId: owner.botId, enabled: true });
    await update(there, { botId: there.botId, enabled: true });
    const here = await due(owner);
    const away = await due(there);

    // Before: "Run now" only checked the switches, so each Space (and each press) reached the model.
    const asked = await Promise.all([manual(owner, here), manual(there, away), manual(owner, here)]);
    const created = asked.filter((result) => result.ok && result.created);
    expect(created).toHaveLength(1);
    expect(asked.filter((result) => !result.ok)).not.toHaveLength(0);
    for (const result of asked) if (!result.ok) expect(result.code).toBe("same_day");
    // The scheduled wake-ups of both Spaces the same morning are refused too, without a second run.
    const scheduled = await Promise.all([claim(owner, here), claim(there, away)]);
    for (const result of scheduled) expect(result).toMatchObject({ skipped: "same_day" });
    expect(await briefRuns(owner.userId)).toHaveLength(1);
    // A repeat of the run that was made, in its own Space, returns it.
    const winner = (await briefRuns(owner.userId))[0]!;
    const repeat = winner.spaceId === owner.spaceId ? await manual(owner, here) : await manual(there, away);
    expect(repeat).toEqual({ ok: true, runId: winner.id, created: false });
    // The next day, one more.
    expect(await manual(owner, here, at(1))).toMatchObject({ ok: true, created: true });
  });

  it("refuses a brief asked for with nothing waiting or without a time zone, before any run", async () => {
    const empty = await provision();
    await update(empty, { botId: empty.botId, enabled: true });
    expect(await manual(empty, await routineOf(empty))).toEqual({ ok: false, code: "nothing" });
    await waiting(empty);
    await system.user.update({ where: { id: empty.userId }, data: { timezone: null } });
    expect(await manual(empty, await routineOf(empty))).toEqual({ ok: false, code: "no_timezone" });
    expect(await runAsTenant(scopeOf(empty), () => queueManualMorningBrief(db.prisma, {
      person: scopeOf(empty), routine: { id: "x", botId: empty.botId, active: true }, threadId: empty.threadId, prompt: "brief", env: {}, now,
    }))).toEqual({ ok: false, code: "off" });
    expect(await briefRuns(empty.userId)).toHaveLength(0);
  });

  it("keeps the attempt apart from the last delivery: only a brief that completed with a message makes a list old news", async () => {
    // Before: the list's fingerprint was saved before the turn, so a failed or quiet brief made the next one "unchanged".
    const owner = await provision();
    await waiting(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    const wednesday = runOf(await claim(owner, await due(owner)))!;
    await system.run.update({ where: { id: wednesday.id }, data: { status: "failed" } });
    const thursdayAt = at(1, occurrence);
    const thursday = runOf(await claim(owner, await due(owner, thursdayAt), { scheduledAt: thursdayAt, at: at(1) }))!;
    expect(thursday).toBeTruthy();
    expect(await recordOf(owner.botId)).not.toHaveProperty("deliveredRunId");
    await system.run.update({ where: { id: thursday.id }, data: { status: "completed", quiet: true } });
    const fridayAt = at(2, occurrence);
    const friday = runOf(await claim(owner, await due(owner, fridayAt), { scheduledAt: fridayAt, at: at(2) }))!;
    expect(friday).toBeTruthy();
    await system.run.update({ where: { id: friday.id }, data: { status: "completed", quiet: false } });
    const mondayAt = at(5, occurrence);
    expect(await claim(owner, await due(owner, mondayAt), { scheduledAt: mondayAt, at: at(5) })).toEqual({ skipped: "unchanged", advanced: true });
    // A different list on Monday is told.
    const tuesdayAt = at(6, occurrence);
    const tuesday = await claim(owner, await due(owner, tuesdayAt), { scheduledAt: tuesdayAt, at: at(6), fingerprint: LIST_2 });
    expect(runOf(tuesday)).toBeTruthy();
    expect(await recordOf(owner.botId)).toMatchObject({ deliveredRunId: friday.id, deliveredFingerprint: LIST_1, attemptFingerprint: LIST_2 });
  });

  it("moves to another Mico with today's brief, makes the destination before removing the origin, and survives simultaneous changes", async () => {
    const owner = await provision();
    await waiting(owner);
    const other = await mico(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    const first = runOf(await claim(owner, await due(owner)))!;

    // A destination that cannot take it (no main chat) leaves the brief where it was.
    const noChat = await mico(owner, owner.spaceId, false);
    expect(await update(owner, { botId: noChat.botId })).toMatchObject({ ok: false, code: "failed" });
    expect((await routineOf(owner)).botId).toBe(owner.botId);
    expect(await recordOf(owner.botId)).toMatchObject({ enabled: true, lastDate: today, attemptRunId: first.id });
    expect(await recordOf(noChat.botId)).toBeUndefined();

    // Before: the origin's record was dropped, so the new Mico could send a second brief the same day.
    expect(await update(owner, { botId: other.botId })).toEqual({ ok: true });
    const moved = await routineOf(owner);
    expect(moved.botId).toBe(other.botId);
    expect(await recordOf(other.botId)).toMatchObject({ enabled: true, lastDate: today, attemptRunId: first.id });
    expect(await recordOf(owner.botId)).toBeUndefined();
    expect(await claim(owner, await due(owner))).toMatchObject({ skipped: "same_day" });

    // Simultaneous changes take turns on the person's lock (one transaction each): no deadlock, no
    // "busy", one routine, one record, on the same Mico.
    const results = await Promise.all([
      update(owner, { botId: owner.botId }),
      update(owner, { hour: 9 }),
      update(owner, { botId: other.botId, days: "every_day" }),
      update(owner, { botId: owner.botId }),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    const routines = await system.routine.findMany({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } });
    expect(routines).toHaveLength(1);
    const holder = routines[0]!.botId;
    const away = holder === owner.botId ? other.botId : owner.botId;
    expect(await recordOf(holder)).toMatchObject({ lastDate: today, hour: 9 });
    expect(await recordOf(away)).toBeUndefined();
    expect(await recordOf(holder)).not.toHaveProperty("creatingAt");
  });

  it("never loses a turn-off that races a move to another Mico (ten times)", async () => {
    // Before: the move made the destination in one transaction and removed the origin in another, so a
    // turn-off committed in between was dropped and the brief stayed on, on the new Mico.
    for (let round = 0; round < 10; round += 1) {
      const owner = await provision();
      const other = await mico(owner);
      expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
      const results = await Promise.all([update(owner, { botId: other.botId }), update(owner, { enabled: false })]);
      expect(results).toEqual([{ ok: true }, { ok: true }]);
      const routines = await system.routine.findMany({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } });
      expect(routines).toHaveLength(1);
      expect(routines[0]).toMatchObject({ active: false, nextRunAt: null });
      const holder = routines[0]!.botId;
      expect(await recordOf(holder)).toMatchObject({ enabled: false });
      expect(await recordOf(holder === owner.botId ? other.botId : owner.botId)).toBeUndefined();
    }
  });

  it("lets one brief a local day reach the model when a time zone change admitted two in different Spaces (ten times)", async () => {
    // Run now in London at 00:30 (Space 1); the zone becomes the Azores, where that was yesterday, so a
    // second Run now at 00:10 Azores time (Space 2) is admitted; the zone goes back to London, where
    // both are the same day. Before: each turn only checked its own Space's record, so both reached the model.
    for (let round = 0; round < 10; round += 1) {
      const owner = await provision("Europe/London");
      const secondSpace = (await runAsSystem("morning-brief fixture", () =>
        createSpaceForMember(db.prisma, { currentSpaceId: owner.spaceId, userId: owner.userId, name: "Second" }))).id;
      spaces.push(secondSpace);
      const there = await mico(owner, secondSpace);
      const londonAsk = localMoment(today, "Europe/London", 0, 30);
      const azoresAsk = localMoment(today, "Atlantic/Azores", 0, 10);
      expect(localDate(londonAsk, "Atlantic/Azores")).not.toBe(localDate(azoresAsk, "Atlantic/Azores"));
      for (const who of [owner, there]) await run(who, { status: "waiting_input", createdAt: new Date(londonAsk.getTime() - 30 * MINUTE) });
      await update(owner, { botId: owner.botId, enabled: true }, londonAsk);
      await update(there, { botId: there.botId, enabled: true }, londonAsk);
      expect(await manual(owner, await routineOf(owner), londonAsk)).toMatchObject({ ok: true, created: true });
      await system.user.update({ where: { id: owner.userId }, data: { timezone: "Atlantic/Azores" } });
      expect(await manual(there, await routineOf(there), azoresAsk)).toMatchObject({ ok: true, created: true });
      await system.user.update({ where: { id: owner.userId }, data: { timezone: "Europe/London" } });
      const [first, second] = await briefRuns(owner.userId);
      expect(first!.spaceId).toBe(owner.spaceId);
      const turnAt = new Date(azoresAsk.getTime() + 2 * MINUTE);
      const turns = await Promise.all([
        runAsTenant(scopeOf(there), () => prepareMorningBriefTurn(db.prisma, second!, on, turnAt)),
        runAsTenant(scopeOf(owner), () => prepareMorningBriefTurn(db.prisma, first!, on, turnAt)),
      ]);
      expect(turns.filter((turn) => turn.ok)).toHaveLength(1);
      expect(turns[1]).toMatchObject({ ok: true });
      expect(turns[0]).toEqual({ ok: false, reason: "same_day" });
    }
  });

  it("ends a scheduled brief quiet when the list went back to the one already told after admission", async () => {
    // Before: the list was checked only at admission, so a turn whose list had since gone back to the
    // delivered one still reached the model (and was billed) to say nothing new.
    const owner = await provision();
    await waiting(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    const routine = await routineOf(owner);
    const gate = (when: Date) => runAsTenant(scopeOf(owner), async () => {
      const bot = await db.prisma.bot.findUniqueOrThrow({ where: { id: owner.botId }, select: { micoPreferences: true } });
      return evaluateMorningBrief(db.prisma, routine, bot.micoPreferences, on, when);
    });
    const told = await gate(now);
    const wednesday = runOf(await claim(owner, await due(owner), { fingerprint: told.run ? told.fingerprint : "" }))!;
    await system.run.update({ where: { id: wednesday.id }, data: { status: "completed", quiet: false } });
    // Thursday something new waits, so the brief is admitted with the new list...
    const extra = await waiting(owner);
    const fresh = await gate(at(1));
    expect(fresh).toMatchObject({ run: true });
    const thursdayAt = at(1, occurrence);
    const thursday = runOf(await claim(owner, await due(owner, thursdayAt), { scheduledAt: thursdayAt, at: at(1), fingerprint: fresh.run ? fresh.fingerprint : "" }))!;
    expect(thursday).toBeTruthy();
    // ...but it is answered before the turn starts: the list is Wednesday's again.
    await system.run.update({ where: { id: extra.id }, data: { status: "completed" } });
    expect(await runAsTenant(scopeOf(owner), () => prepareMorningBriefTurn(db.prisma, thursday, on, new Date(at(1).getTime() + 2 * MINUTE))))
      .toEqual({ ok: false, reason: "unchanged" });
  });

  it("keeps a brief run a brief after its routine is deleted, and its turn never reaches the model", async () => {
    // Before: with routineId set null the run was classified as a pending review, with more tools.
    const owner = await provision();
    await waiting(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    const brief = runOf(await claim(owner, await due(owner)))!;
    await system.routine.delete({ where: { id: brief.routineId! } });
    const orphan = await system.run.findUniqueOrThrow({ where: { id: brief.id } });
    expect(orphan.routineId).toBeNull();
    expect(isMorningBriefRun(orphan)).toBe(true);
    expect(await runAsTenant(scopeOf(owner), () => classifyManagedRoutineRun(db.prisma, orphan))).toBe("brief");
    expect(await runAsTenant(scopeOf(owner), () => prepareMorningBriefTurn(db.prisma, orphan, on, new Date(now.getTime() + MINUTE))))
      .toEqual({ ok: false, reason: "routine_gone" });
  });

  it("never sends a second brief the same local day after the time zone changes", async () => {
    // Before: the day was compared as a date string, so a zone change could open a "new" day hours later.
    const owner = await provision("Pacific/Honolulu");
    await waiting(owner);
    await update(owner, { botId: owner.botId, enabled: true });
    // Wednesday 08:00 in Honolulu is Thursday 01:00 in Bangkok.
    const honolulu = localMoment(today, "Pacific/Honolulu", 8, 0);
    expect(runOf(await claim(owner, await due(owner, honolulu), { scheduledAt: honolulu, at: new Date(honolulu.getTime() + 5 * MINUTE) }))).toBeTruthy();
    await system.user.update({ where: { id: owner.userId }, data: { timezone: "Asia/Bangkok" } });
    const routine = await routineOf(owner);
    await system.routine.update({ where: { id: routine.id }, data: { timezone: "Asia/Bangkok" } });
    // Thursday 08:00 in Bangkok, the same Bangkok day as that brief.
    const bangkok = localMoment(plusDays(today, 1), "Asia/Bangkok", 8, 0);
    expect(localDate(bangkok, "Asia/Bangkok")).toBe(localDate(honolulu, "Asia/Bangkok"));
    expect(await claim(owner, { ...(await due(owner, bangkok)), timezone: "Asia/Bangkok" }, { scheduledAt: bangkok, at: new Date(bangkok.getTime() + 5 * MINUTE) }))
      .toMatchObject({ skipped: "same_day" });
    expect(await briefRuns(owner.userId)).toHaveLength(1);
  });

  it("refuses without a time zone and never rewrites preferences it cannot read", async () => {
    const noZone = await provision(null);
    expect(await update(noZone, { botId: noZone.botId, enabled: true })).toEqual({ ok: false, code: "no_timezone" });
    const broken = await provision();
    const odd = { aFutureKey: { nested: true } };
    await system.bot.update({ where: { id: broken.botId }, data: { micoPreferences: odd } });
    expect(await update(broken, { botId: broken.botId, enabled: true })).toEqual({ ok: false, code: "unreadable" });
    expect(await prefsOf(broken.botId)).toEqual(odd);
    expect(await system.routine.count({ where: { userId: broken.userId, createdByTokenName: MORNING_BRIEF_SOURCE } })).toBe(0);
  });

  it("holds no next time in any Space while the saved zone is cleared, and realigns when one is saved again", async () => {
    const owner = await provision();
    expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
    const secondSpace = (await runAsSystem("morning-brief fixture", () =>
      createSpaceForMember(db.prisma, { currentSpaceId: owner.spaceId, userId: owner.userId, name: "Second" }))).id;
    spaces.push(secondSpace);
    const elsewhere = await mico(owner, secondSpace);
    expect(await update(elsewhere, { botId: elsewhere.botId, enabled: true })).toEqual({ ok: true });
    const briefs = () => system.routine.findMany({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE }, orderBy: { id: "asc" } });
    expect((await briefs()).every((routine) => routine.nextRunAt !== null)).toBe(true);
    const status = () => runAsTenant(scopeOf(owner), () => morningBriefStatus(db.prisma, scopeOf(owner), on, now));

    // The person clears the zone: every brief stays on but holds no next time and its wake-up goes.
    await system.user.update({ where: { id: owner.userId }, data: { timezone: null } });
    const cleared = deps();
    const off = await runAsTenant(scopeOf(owner), () => realignMorningBriefTimezone(cleared, owner.userId, now));
    expect(off.wake).toEqual([]);
    expect(off.cancel).toHaveLength(2);
    expect(cleared.jobs.cancel).toHaveBeenCalledTimes(2);
    expect((await briefs()).map((routine) => [routine.active, routine.nextRunAt])).toEqual([[true, null], [true, null]]);
    expect(await status()).toMatchObject({ enabled: true, timezone: null, pausedReason: "no_timezone", nextRunAt: null });
    // An edit while there is no zone schedules nothing, and a repeat changes nothing.
    expect(await update(owner, { hour: 9 })).toEqual({ ok: true });
    expect((await routineOf(owner)).nextRunAt).toBeNull();
    expect(await runAsTenant(scopeOf(owner), () => realignMorningBriefTimezone(deps(), owner.userId, now))).toEqual({ wake: [], cancel: [] });
    // Nothing can be asked for or admitted without a zone, and no run is made.
    expect(await manual(owner, await routineOf(owner))).toEqual({ ok: false, code: "no_timezone" });
    expect(await briefRuns(owner.userId)).toHaveLength(0);

    // A zone is saved again: every brief follows it from now.
    await system.user.update({ where: { id: owner.userId }, data: { timezone: "America/New_York" } });
    const saved = deps();
    const back = await runAsTenant(scopeOf(owner), () => realignMorningBriefTimezone(saved, owner.userId, now));
    expect(back.wake).toHaveLength(2);
    expect(saved.jobs.enqueue).toHaveBeenCalledTimes(2);
    const realigned = await briefs();
    expect(realigned.map((routine) => routine.timezone)).toEqual(["America/New_York", "America/New_York"]);
    for (const routine of realigned) {
      expect(routine.nextRunAt!.getTime()).toBeGreaterThan(now.getTime());
      expect(Math.floor(localClock(routine.nextRunAt!, "America/New_York")!.minutes / 60)).toBe(routine.id === (await routineOf(owner)).id ? 9 : 8);
    }
    expect((await status()).nextRunAt).toBe((await routineOf(owner)).nextRunAt!.toISOString());
  });

  it("makes one routine when two turn-ons race on the same Mico", async () => {
    const owner = await provision();
    const results = await Promise.all([0, 1, 2].map(() => update(owner, { botId: owner.botId, enabled: true })));
    expect(results.filter((result) => result.ok)).not.toHaveLength(0);
    expect(await system.routine.count({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } })).toBe(1);
  });

  it("judges a zone change by instants: Tokyo then Los Angeles admits the new local day, and Run now never returns yesterday's run", async () => {
    // Before: the run's nonce named the local date. Tokyo then Los Angeles: the second day's brief was
    // admitted and then refused by the runs' unique key (same date string in the same Space). London then
    // the Azores: a Run now returned the earlier run although it was yesterday in the zone in force.
    const tokyo = await provision("Asia/Tokyo");
    await run(tokyo, { status: "waiting_input", createdAt: at(-8) });
    const lastWeek = plusDays(today, -7);
    const tokyoAt = localMoment(lastWeek, "Asia/Tokyo", 8, 5);
    await update(tokyo, { botId: tokyo.botId, enabled: true }, tokyoAt);
    expect(runOf(await claim(tokyo, await due(tokyo, tokyoAt), { scheduledAt: tokyoAt, at: tokyoAt }))).toBeTruthy();
    await system.user.update({ where: { id: tokyo.userId }, data: { timezone: "America/Los_Angeles" } });
    const routine = await routineOf(tokyo);
    await system.routine.update({ where: { id: routine.id }, data: { timezone: "America/Los_Angeles" } });
    const laAt = localMoment(lastWeek, "America/Los_Angeles", 8, 5);
    expect(localDate(laAt, "America/Los_Angeles")).toBe(localDate(tokyoAt, "Asia/Tokyo"));
    expect(localDate(tokyoAt, "America/Los_Angeles")).not.toBe(localDate(laAt, "America/Los_Angeles"));
    const second = await claim(tokyo, { ...(await due(tokyo, laAt)), timezone: "America/Los_Angeles" }, { scheduledAt: laAt, at: laAt, fingerprint: LIST_2 });
    expect(runOf(second)).toBeTruthy();
    expect(await briefRuns(tokyo.userId)).toHaveLength(2);

    const london = await provision("Europe/London");
    const londonAsk = localMoment(today, "Europe/London", 0, 30);
    const azoresAsk = localMoment(today, "Atlantic/Azores", 0, 10);
    await run(london, { status: "waiting_input", createdAt: new Date(londonAsk.getTime() - 30 * MINUTE) });
    await update(london, { botId: london.botId, enabled: true }, londonAsk);
    const briefRoutine = await routineOf(london);
    const first = await manual(london, briefRoutine, londonAsk);
    expect(first).toMatchObject({ ok: true, created: true });
    await system.user.update({ where: { id: london.userId }, data: { timezone: "Atlantic/Azores" } });
    expect(localDate(londonAsk, "Atlantic/Azores")).not.toBe(localDate(azoresAsk, "Atlantic/Azores"));
    const again = await manual(london, briefRoutine, azoresAsk);
    expect(again).toMatchObject({ ok: true, created: true });
    expect(again.ok && first.ok && again.runId).not.toBe(first.ok ? first.runId : "");
    // A repeat press the same Azores day returns that day's run.
    expect(await manual(london, briefRoutine, new Date(azoresAsk.getTime() + MINUTE))).toEqual({ ok: true, runId: again.ok ? again.runId : "", created: false });
  });

  it("never deadlocks archiving a Mico against turning its brief off or moving it (ten times each)", async () => {
    // Before: archiving locked the routines and then the Mico, the brief the Mico and then the routine,
    // so the two at once could deadlock (P2034).
    const lifecycle = () => ({ ...deps(), sandbox: {} as never, home: {} as never });
    const context = (who: Identity) => ({ operationId: randomUUID(), traceId: randomUUID(), spaceId: who.spaceId, userId: who.userId, botId: who.botId, signal: new AbortController().signal });
    for (let round = 0; round < 10; round += 1) {
      const owner = await provision();
      const other = await mico(owner);
      await waiting(owner);
      expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
      const bot = await system.bot.findUniqueOrThrow({ where: { id: owner.botId } });
      const change = round % 2 === 0 ? update(owner, { enabled: false }) : update(owner, { botId: other.botId });
      const [archived, changed] = await Promise.allSettled([
        runAsTenant(scopeOf(owner), () => archiveBot(lifecycle() as never, { ...bot, archivedAt: null }, context(owner))),
        change,
      ]);
      expect(archived.status).toBe("fulfilled");
      expect(changed.status).toBe("fulfilled");
      const routines = await system.routine.findMany({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } });
      expect(routines.length).toBeLessThanOrEqual(1);
      // Whatever went first, nothing of the brief runs on the archived Mico.
      for (const row of routines) if (row.botId === owner.botId) expect(row.active).toBe(false);
    }
    // Deleting the Mico takes the same order.
    for (let round = 0; round < 10; round += 1) {
      const owner = await provision();
      await mico(owner);
      expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
      const bot = await system.bot.findUniqueOrThrow({ where: { id: owner.botId } });
      const [deleted, changed] = await Promise.allSettled([
        runAsTenant(scopeOf(owner), () => destroyBot(lifecycle() as never, { ...bot, archivedAt: null }, context(owner), { deleteMemories: true })),
        update(owner, { enabled: false }),
      ]);
      expect(deleted.status).toBe("fulfilled");
      expect(changed.status).toBe("fulfilled");
      expect(await system.bot.count({ where: { id: owner.botId } })).toBe(0);
    }
  });

  it("applies an edit from the routine list all or nothing when the brief moves at the same time (ten times)", async () => {
    // Before: the edit turned the brief off without the routine it read, so after a move it turned the
    // new Mico's brief off and then answered NOT_FOUND for its name and notifications.
    for (let round = 0; round < 10; round += 1) {
      const owner = await provision();
      const other = await mico(owner);
      expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
      const original = await routineOf(owner);
      const [moved, edited] = await Promise.all([
        update(owner, { botId: other.botId }),
        update(owner, { routineId: original.id, enabled: false, notify: false, name: "Brief" }),
      ]);
      expect(moved).toEqual({ ok: true });
      const final = await routineOf(owner);
      expect(final.botId).toBe(other.botId);
      if (edited.ok) {
        // The edit went first: the move carried all of it.
        expect(final).toMatchObject({ active: false, notify: false, name: "Brief" });
        expect(await recordOf(other.botId)).toMatchObject({ enabled: false });
      } else {
        // The move went first: nothing of the edit landed on the new Mico.
        expect(edited).toEqual({ ok: false, code: "not_found" });
        expect(final).toMatchObject({ active: true, notify: true, name: "Morning brief" });
        expect(await recordOf(other.botId)).toMatchObject({ enabled: true });
      }
    }
  });

  it("keeps every outside entry away from a managed routine, an older one with a webhook included", async () => {
    // Before: only the change trigger was checked; an older look or brief with its webhook on took signed
    // events outside its schedule and budget.
    const owner = await provision();
    await update(owner, { botId: owner.botId, enabled: true });
    const brief = await routineOf(owner);
    const base = { spaceId: owner.spaceId, userId: owner.userId, botId: owner.botId, prompt: "x", crons: ["0 9 * * *"], timezone: "UTC", active: true, webhookEnabled: true };
    const look = await system.routine.create({ data: { ...base, name: "Look", createdByTokenName: PROACTIVE_LOOK_SOURCE } });
    const tokenRoutine = await system.routine.create({ data: { ...base, name: "Token", createdByTokenName: PROACTIVE_LOOK_SOURCE, createdByTokenId: "tok-1" } });
    const ordinary = await system.routine.create({ data: { ...base, name: "Ordinary" } });
    const named = await system.routine.create({ data: { ...base, name: "Named", createdByTokenName: "some token" } });
    await system.routine.update({ where: { id: brief.id }, data: { webhookEnabled: true } });
    // The filter every outside entry uses, as PostgreSQL evaluates it (a null name stays ordinary).
    const open = await system.routine.findMany({ where: { userId: owner.userId, AND: [unmanagedRoutineWhere()] }, select: { id: true } });
    expect(open.map((row) => row.id).sort()).toEqual([tokenRoutine.id, ordinary.id, named.id].sort());
    // A signed event for the older managed rows is refused before anything is recorded.
    for (const routine of [brief, look]) {
      await system.routineWebhookSecret.create({ data: { id: randomUUID(), spaceId: owner.spaceId, userId: owner.userId, routineId: routine.id, ciphertext: "x" } });
      const secret = await system.routineWebhookSecret.findFirstOrThrow({ where: { routineId: routine.id } });
      const claimed = await runAsTenant(scopeOf(owner), () => claimRoutineEvent(db.prisma, { routineId: routine.id, secretId: secret.id, keyDigest: "a".repeat(64), payload: {} }));
      expect(claimed).toEqual({ kind: "refused" });
      expect(await system.routineEventReceipt.count({ where: { routineId: routine.id } })).toBe(0);
    }
    // Saving the brief switches its outside triggers off.
    expect(await update(owner, { hour: 9 })).toEqual({ ok: true });
    expect(await system.routine.findUniqueOrThrow({ where: { id: brief.id } })).toMatchObject({ webhookEnabled: false, githubEnabled: false, messageProvider: null });
  });

  // KNOWN GAP (review round 3, finding 1): deleting the Mico that sent today's brief deletes its runs and
  // its record (Run and Bot cascade), so a brief turned on in another Mico the same day passes every
  // check and makes a second billable turn. Fixing it needs evidence per person that survives deleting
  // the Mico and its Space, which the schema has nowhere to keep without a migration (see the spec).
  // This test states the intended behaviour and is expected to fail until that store exists.
  it.fails("makes no second brief the same day after the Mico that sent the first is deleted (known gap)", async () => {
    const owner = await provision();
    const other = await mico(owner);
    await waiting(owner);
    await run(other, { status: "waiting_input", createdAt: new Date(now.getTime() - 30 * MINUTE) });
    expect(await update(owner, { botId: owner.botId, enabled: true })).toEqual({ ok: true });
    const first = runOf(await claim(owner, await due(owner)))!;
    await system.run.update({ where: { id: first.id }, data: { status: "completed", quiet: false } });
    await system.bot.delete({ where: { id: owner.botId } });
    expect(await update(other, { botId: other.botId, enabled: true })).toEqual({ ok: true });
    const later = new Date(now.getTime() + 10 * MINUTE);
    const second = await claim(other, await due(other, later), { scheduledAt: later, at: later, fingerprint: LIST_2 });
    expect(second).toMatchObject({ skipped: "same_day" });
  });
});
