import { randomUUID } from "node:crypto";
import { MORNING_BRIEF_SOURCE } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { evaluateMorningBrief, loadMorningBriefContext, morningBriefStatus, updateMorningBrief } from "./morning-brief.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
const on = { MYCELLIOS_CHIEF_OF_STAFF: "true", MYCELLIOS_MORNING_BRIEF: "true" };
// Wednesday 2026-12-16 08:05 in Madrid.
const now = new Date("2026-12-16T07:05:00.000Z");

/**
 * The morning brief against real PostgreSQL, inside the owner's tenant context as the worker and
 * the API run it: the person's lock and the Mico's row lock, the managed routine and its record,
 * the list read for the gate and the turn, one brief per local day, quiet with nothing new, and
 * preferences that cannot be read are never rewritten.
 */
describePostgres("Morning brief (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];

  async function provision(timezone: string | null = "Europe/Madrid"): Promise<Identity> {
    const address = `morning-brief-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("morning-brief fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    await system.user.update({ where: { id: identity.userId }, data: { timezone } });
    return identity;
  }
  const scopeOf = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId });
  const deps = () => ({
    prisma: db.prisma,
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), close: vi.fn(async () => undefined) },
    events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) },
  });
  async function waiting(who: Identity) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, taskId: task.id, trigger: "user", status: "waiting_input" } });
  }
  const routineOf = (who: Identity) =>
    system.routine.findFirstOrThrow({ where: { userId: who.userId, spaceId: who.spaceId, createdByTokenName: MORNING_BRIEF_SOURCE } });
  const prefsOf = async (who: Identity) => (await system.bot.findUniqueOrThrow({ where: { id: who.botId }, select: { micoPreferences: true } })).micoPreferences;

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: identities.map((identity) => identity.spaceId) } } });
      await system.user.deleteMany({ where: { id: { in: identities.map((identity) => identity.userId) } } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("is made by the owner, runs once on a weekday morning when something waits, and is quiet afterwards", async () => {
    const owner = await provision();
    await system.bot.update({ where: { id: owner.botId }, data: { micoPreferences: { showPlan: false } } });
    const d = deps();
    expect(await runAsTenant(scopeOf(owner), () => updateMorningBrief(d as never, scopeOf(owner), { botId: owner.botId, enabled: true }, on, now))).toEqual({ ok: true });
    const routine = await routineOf(owner);
    expect(routine).toMatchObject({ botId: owner.botId, threadId: owner.threadId, timezone: "Europe/Madrid", active: true, name: "Morning brief" });
    expect(routine.crons[0]).toMatch(/^\d{1,2} 8 \* \* 1-5$/);
    expect(await prefsOf(owner)).toEqual({ showPlan: false, morningBrief: { enabled: true, hour: 8, days: "weekdays", since: now.toISOString() } });

    // Nothing waits: quiet, nothing written.
    const gate = (at = now) => runAsTenant(scopeOf(owner), async () => {
      const bot = await db.prisma.bot.findUniqueOrThrow({ where: { id: owner.botId }, select: { micoPreferences: true } });
      return evaluateMorningBrief(db.prisma, routine, bot.micoPreferences, on, at);
    });
    expect(await gate()).toEqual({ run: false, reason: "nothing" });

    // A question waits: it runs, and the day and list are recorded first.
    await waiting(owner);
    expect(await gate()).toEqual({ run: true });
    expect(await prefsOf(owner)).toMatchObject({ showPlan: false, morningBrief: { lastDate: "2026-12-16", lastAt: now.toISOString() } });
    expect(await gate(new Date(now.getTime() + 30 * 60_000))).toEqual({ run: false, reason: "same_day" });

    // The next morning, after that brief completed, the same list is not told again.
    const task = await system.task.create({ data: { userId: owner.userId, spaceId: owner.spaceId, botId: owner.botId, threadId: owner.threadId, prompt: "brief", status: "completed" } });
    await system.run.create({ data: { userId: owner.userId, spaceId: owner.spaceId, botId: owner.botId, threadId: owner.threadId, taskId: task.id,
      trigger: "routine", routineId: routine.id, status: "completed", createdAt: new Date(now.getTime() + 60_000) } });
    const tomorrow = new Date(now.getTime() + 24 * 3_600_000);
    expect(await gate(tomorrow)).toEqual({ run: false, reason: "unchanged" });

    // The turn reads the same list as data.
    const note = await runAsTenant(scopeOf(owner), () => loadMorningBriefContext(db.prisma, scopeOf(owner), on, now));
    expect(note).toMatch(/\[now\] question; Mico: .*; chat: \/app\//);
    expect(await runAsTenant(scopeOf(owner), () => morningBriefStatus(db.prisma, scopeOf(owner), on, now)))
      .toMatchObject({ available: true, enabled: true, botId: owner.botId, timezone: "Europe/Madrid", pausedReason: null });
  });

  it("refuses without a time zone and never rewrites preferences it cannot read", async () => {
    const noZone = await provision(null);
    expect(await runAsTenant(scopeOf(noZone), () => updateMorningBrief(deps() as never, scopeOf(noZone), { botId: noZone.botId, enabled: true }, on, now)))
      .toEqual({ ok: false, code: "no_timezone" });
    const broken = await provision();
    const odd = { aFutureKey: { nested: true } };
    await system.bot.update({ where: { id: broken.botId }, data: { micoPreferences: odd } });
    expect(await runAsTenant(scopeOf(broken), () => updateMorningBrief(deps() as never, scopeOf(broken), { botId: broken.botId, enabled: true }, on, now)))
      .toEqual({ ok: false, code: "unreadable" });
    expect(await prefsOf(broken)).toEqual(odd);
    expect(await system.routine.count({ where: { userId: broken.userId, createdByTokenName: MORNING_BRIEF_SOURCE } })).toBe(0);
  });

  it("makes one routine when two turn-ons race on the same Mico", async () => {
    const owner = await provision();
    const results = await Promise.all([0, 1, 2].map(() =>
      runAsTenant(scopeOf(owner), () => updateMorningBrief(deps() as never, scopeOf(owner), { botId: owner.botId, enabled: true }, on, now))));
    expect(results.filter((result) => result.ok)).not.toHaveLength(0);
    expect(await system.routine.count({ where: { userId: owner.userId, createdByTokenName: MORNING_BRIEF_SOURCE } })).toBe(1);
  });
});
