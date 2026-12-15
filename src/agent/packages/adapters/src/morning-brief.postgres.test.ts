import { randomUUID } from "node:crypto";
import { isMorningBriefRun, MORNING_BRIEF_SOURCE } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, createDb, createSpaceForMember, failedWorkByBot, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  claimMorningBriefRun,
  evaluateMorningBrief,
  loadMorningBriefContext,
  morningBriefStatus,
  prepareMorningBriefTurn,
  queueManualMorningBrief,
  updateMorningBrief,
} from "./morning-brief.js";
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
// Wednesday 2026-12-16 08:05 in Madrid; the brief's occurrence was at 08:00.
const now = new Date("2026-12-16T07:05:00.000Z");
const occurrence = new Date("2026-12-16T07:00:00.000Z");
const at = (days: number, from = now) => new Date(from.getTime() + days * DAY);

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
  const update = (who: Identity, patch: Parameters<typeof updateMorningBrief>[2]) =>
    runAsTenant(scopeOf(who), () => updateMorningBrief(deps() as never, scopeOf(who), patch, on, now));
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

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });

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
    expect(passed).toEqual({ run: true, fingerprint: expect.any(String), date: "2026-12-16" });
    expect(await recordOf(owner.botId)).not.toHaveProperty("lastDate");
    const claimed = await claim(owner, await due(owner), { fingerprint: passed.run ? passed.fingerprint : "" });
    const brief = runOf(claimed)!;
    expect(brief).toMatchObject({ trigger: "routine", routineId: routine.id, clientNonce: `mycellios:morning-brief:${owner.userId}:2026-12-16`, status: "queued" });
    expect(await recordOf(owner.botId)).toMatchObject({ lastDate: "2026-12-16", lastAt: now.toISOString(), attemptRunId: brief.id });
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
    const owner = await provision();
    const failed = await run(owner, { status: "failed", createdAt: new Date(now.getTime() - 20 * MINUTE) });
    const list = () => runAsTenant(scopeOf(owner), () => collectNeedsYou(db.prisma, scopeOf(owner), new Date(now.getTime() + 10 * MINUTE)));
    expect((await list()).items.map((item) => item.key)).toEqual([`failed:${failed.id}`]);
    await update(owner, { botId: owner.botId, enabled: true });
    const brief = runOf(await claim(owner, await due(owner)))!;
    await system.run.update({ where: { id: brief.id }, data: { status: "completed", quiet: false } });
    expect((await list()).items.map((item) => item.key)).toEqual([`failed:${failed.id}`]);
    const sidebar = await runAsTenant(scopeOf(owner), () => failedWorkByBot(db.prisma, owner.userId, [{ botId: owner.botId, threadId: owner.threadId }]));
    expect(sidebar.get(owner.botId)).toMatchObject({ count: 1, latestRunId: failed.id });
    // A turn the person starts afterwards still replaces it, as before.
    await run(owner, { status: "completed", createdAt: new Date(now.getTime() + 5 * MINUTE) });
    expect((await list()).items).toEqual([]);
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
    expect(await recordOf(owner.botId)).toMatchObject({ lastDate: "2026-12-16", attemptRunId: made[0]!.id });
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
    expect(await recordOf(owner.botId)).toMatchObject({ enabled: true, lastDate: "2026-12-16", attemptRunId: first.id });
    expect(await recordOf(noChat.botId)).toBeUndefined();

    // Before: the origin's record was dropped, so the new Mico could send a second brief the same day.
    expect(await update(owner, { botId: other.botId })).toEqual({ ok: true });
    const moved = await routineOf(owner);
    expect(moved.botId).toBe(other.botId);
    expect(await recordOf(other.botId)).toMatchObject({ enabled: true, lastDate: "2026-12-16", attemptRunId: first.id });
    expect(await recordOf(owner.botId)).toBeUndefined();
    expect(await claim(owner, await due(owner))).toMatchObject({ skipped: "same_day" });

    // Simultaneous changes take turns on the person's lock: no deadlock, one routine, one record, on the same Mico.
    const results = await Promise.all([
      update(owner, { botId: owner.botId }),
      update(owner, { hour: 9 }),
      update(owner, { botId: other.botId, days: "every_day" }),
      update(owner, { botId: owner.botId }),
    ]);
    for (const result of results) if (!result.ok) expect(result.code).toBe("busy");
    const routines = await system.routine.findMany({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } });
    expect(routines).toHaveLength(1);
    const holder = routines[0]!.botId;
    const away = holder === owner.botId ? other.botId : owner.botId;
    expect(await recordOf(holder)).toMatchObject({ lastDate: "2026-12-16" });
    expect(await recordOf(away)).toBeUndefined();
    expect(await recordOf(holder)).not.toHaveProperty("creatingAt");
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
    const honolulu = new Date("2026-12-16T18:00:00.000Z");
    expect(runOf(await claim(owner, await due(owner, honolulu), { scheduledAt: honolulu, at: new Date(honolulu.getTime() + 5 * MINUTE) }))).toBeTruthy();
    await system.user.update({ where: { id: owner.userId }, data: { timezone: "Asia/Bangkok" } });
    const routine = await routineOf(owner);
    await system.routine.update({ where: { id: routine.id }, data: { timezone: "Asia/Bangkok" } });
    // Thursday 08:00 in Bangkok, the same Bangkok day as that brief.
    const bangkok = new Date("2026-12-17T01:00:00.000Z");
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

  it("makes one routine when two turn-ons race on the same Mico", async () => {
    const owner = await provision();
    const results = await Promise.all([0, 1, 2].map(() => update(owner, { botId: owner.botId, enabled: true })));
    expect(results.filter((result) => result.ok)).not.toHaveLength(0);
    expect(await system.routine.count({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } })).toBe(1);
  });
});
