import { routineJobKey, routineWakeupJob } from "@mycellios/adapter-kit";
import {
  MicoOverrides,
  MORNING_BRIEF_DEFAULT_HOUR,
  spaceRoleOf,
  TimeZoneSchema,
  type MorningBriefDays,
  type MorningBriefSetting,
  type MorningBriefState,
} from "@mycellios/contracts";
import {
  isMorningBriefRun,
  localClock,
  managedRoutineSource,
  MORNING_BRIEF_CLAIM_TTL_MS,
  MORNING_BRIEF_PROMPT,
  MORNING_BRIEF_ROUTINE_NAME,
  MORNING_BRIEF_RUN_NONCE_PREFIX,
  MORNING_BRIEF_SOURCE,
  morningBriefContentGate,
  morningBriefCron,
  morningBriefDelivery,
  morningBriefEnabled,
  morningBriefFingerprint,
  morningBriefIdle,
  morningBriefJitterMinute,
  morningBriefNote,
  morningBriefRunNonce,
  morningBriefSameDay,
  morningBriefScheduleGate,
  morningBriefTurnInWindow,
  nextCronDate,
  type MorningBriefDelivery,
  type MorningBriefSkip,
} from "@mycellios/core";
import { Prisma, runAsSystem, runAsSystemInTransaction, type PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { routineRunModelPin } from "./model-selection.js";
import { needsYouView } from "./needs-you-state.js";
import { ownerStartedTurns } from "./proactive-look.js";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

/**
 * The person's morning brief (specs/proactive-micos, phase 3). One managed routine per person and
 * Space, recognised by MORNING_BRIEF_SOURCE in its provenance (and no credential behind it), runs
 * in the main chat of the Mico the person picked. Its settings live in that Mico's preferences
 * (`morningBrief`), written only here, never by the generic settings update, a tool or a model.
 * Preferences the server cannot read are never rewritten.
 *
 * Locks, always in this order: the person's advisory lock (one per person, across Spaces), then
 * the Mico rows in id order, then routine rows. Every brief writer takes the person's lock first,
 * so two of them never wait on each other's rows.
 *
 * One model turn a day per person, across all their Spaces and Micos, scheduled or asked for: a
 * brief is admitted only under the person's lock, after their brief runs of every Space were read
 * (runs carry MORNING_BRIEF_RUN_NONCE_PREFIX, the only provenance a run keeps after its routine is
 * deleted), and its run is written in the same transaction as the day it consumes.
 */

type Person = { spaceId: string; userId: string };
type BotScope = Person & { botId: string };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Env = Record<string, string | undefined>;
type Db = Pick<PrismaClient, "run">;

const DEFAULT_DAYS: MorningBriefDays = "weekdays";
/** A local day is at most 26 hours long: older brief runs can never be on today's date. */
const SAME_DAY_LOOKBACK_MS = 48 * 60 * 60 * 1000;

function parsePreferences(value: unknown) {
  return value == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(value);
}

/** The person's saved time zone when it is a valid IANA zone; null otherwise (no guess, no UTC). */
export async function morningBriefTimeZone(prisma: Pick<PrismaClient, "user">, userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const timezone = user?.timezone;
  return timezone && TimeZoneSchema.safeParse(timezone).success ? timezone : null;
}

/** The brief reads the owner's merged list, so it runs only for the Space's owner. */
async function isSpaceOwner(prisma: Pick<PrismaClient, "spaceMember">, scope: Person): Promise<boolean> {
  const row = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: scope.spaceId, userId: scope.userId } },
    select: { role: true },
  });
  return row !== null && spaceRoleOf(row.role) === "owner";
}

/** The person's lock, across Spaces: every brief change, admission and cleanup takes it first. */
function lockPerson(tx: Tx, userId: string) {
  return tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${`morning-brief:${userId}`}, 0))::text AS "lock"`);
}

/** The Mico rows, in id order (after the person's lock), so two writers never cross. */
async function lockBots(tx: Tx, botIds: readonly string[]) {
  const ids = [...new Set(botIds)].sort();
  for (const id of ids) await tx.$queryRaw`SELECT id FROM bots WHERE id = ${id} FOR UPDATE`;
}

/**
 * Reads and writes one Mico's `morningBrief` record under a lock on its row. `decide` returns the new
 * record (undefined keeps it, null removes it) and the answer. Unreadable preferences are never
 * rewritten: the caller gets "unreadable".
 */
async function withBriefRecord<T>(
  tx: Tx,
  scope: BotScope,
  decide: (current: MorningBriefSetting | null) => Promise<{ next?: MorningBriefSetting | null; result: T }> | { next?: MorningBriefSetting | null; result: T },
): Promise<{ result: T } | "missing" | "unreadable"> {
  await tx.$queryRaw`SELECT id FROM bots WHERE id = ${scope.botId} FOR UPDATE`;
  const bot = await tx.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { micoPreferences: true },
  });
  if (!bot) return "missing";
  const parsed = parsePreferences(bot.micoPreferences);
  if (!parsed.success) return "unreadable";
  const { morningBrief: _old, ...rest } = parsed.data;
  const { next, result } = await decide(parsed.data.morningBrief ?? null);
  if (next !== undefined) {
    await tx.bot.update({ where: { id: scope.botId }, data: { micoPreferences: next ? { ...rest, morningBrief: next } : rest } });
  }
  return { result };
}

/** The person's brief routines in this Space, newest first (one is the rule; more is a race being settled). */
function briefRoutines(db: Pick<PrismaClient, "routine"> | Tx, scope: Person) {
  // Managed means the source AND no credential behind it: a routine an outside token made is never removed here.
  return db.routine.findMany({
    where: { spaceId: scope.spaceId, userId: scope.userId, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, botId: true, active: true, nextRunAt: true, timezone: true, crons: true },
    take: 10,
  });
}

/** The latest turn the person started (never a member's, a webhook's or an outside chat's). */
async function lastOwnerActivity(prisma: PrismaClient, scope: Person): Promise<Date | null> {
  const row = await prisma.run.findFirst({
    where: { spaceId: scope.spaceId, userId: scope.userId, ...ownerStartedTurns(scope.userId) },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

const validDate = (value: string | undefined) => {
  const parsed = value ? new Date(value) : null;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed : null;
};

/** When each of the person's brief runs of the last two days was made, in every Space (an audited read across Spaces). */
function briefRunsWhere(userId: string, now: Date) {
  return {
    userId,
    trigger: "routine",
    clientNonce: { startsWith: `${MORNING_BRIEF_RUN_NONCE_PREFIX}${userId}:` },
    createdAt: { gte: new Date(now.getTime() - SAME_DAY_LOOKBACK_MS) },
  };
}
const BRIEF_RUNS_REASON = "the morning brief counts the person's briefs in every Space (one a day per person)";

async function personBriefRunsAt(prisma: Db, userId: string, now: Date): Promise<Date[]> {
  const rows = await runAsSystem(BRIEF_RUNS_REASON, () =>
    prisma.run.findMany({ where: briefRunsWhere(userId, now), select: { createdAt: true }, take: 50 }));
  return rows.map((row) => row.createdAt);
}

async function personBriefRunsAtInTransaction(tx: Tx, userId: string, now: Date): Promise<Date[]> {
  const rows = await runAsSystemInTransaction(tx, BRIEF_RUNS_REASON, () =>
    tx.run.findMany({ where: briefRunsWhere(userId, now), select: { createdAt: true }, take: 50 }));
  return rows.map((row) => row.createdAt);
}

/** The last delivered brief of a record: its attempt once that run completed with a message. */
async function deliveryOf(db: Db | Tx, record: MorningBriefSetting): Promise<MorningBriefDelivery | null> {
  const attemptRun = record.attemptRunId
    ? await db.run.findFirst({ where: { id: record.attemptRunId }, select: { id: true, status: true, quiet: true } })
    : null;
  return morningBriefDelivery(record, attemptRun);
}

/** The record with its attempt replaced by a new one; a completed attempt becomes the delivery first. */
function withAttempt(
  current: MorningBriefSetting,
  delivery: MorningBriefDelivery | null,
  attempt: { date: string; at: Date; runId: string; fingerprint?: string; manual: boolean },
): MorningBriefSetting {
  const {
    lastFingerprint: _legacy, attemptRunId: _run, attemptFingerprint: _fingerprint, attemptManual: _manual,
    deliveredRunId: _deliveredRun, deliveredFingerprint: _deliveredFingerprint, deliveredAt: _deliveredAt, ...rest
  } = current;
  return {
    ...rest,
    lastDate: attempt.date,
    lastAt: attempt.at.toISOString(),
    attemptRunId: attempt.runId,
    ...(attempt.fingerprint ? { attemptFingerprint: attempt.fingerprint } : {}),
    ...(attempt.manual ? { attemptManual: true } : {}),
    ...(delivery ? { deliveredRunId: delivery.runId, deliveredFingerprint: delivery.fingerprint, ...(delivery.at ? { deliveredAt: delivery.at } : {}) } : {}),
  };
}

/** What the settings screen shows. Reads only; unreadable preferences are reported, never rewritten. */
export async function morningBriefStatus(
  prisma: PrismaClient,
  scope: Person,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<MorningBriefState> {
  const [routines, timezone] = await Promise.all([briefRoutines(prisma, scope), morningBriefTimeZone(prisma, scope.userId)]);
  const routine = routines[0] ?? null;
  const bot = routine
    ? await prisma.bot.findFirst({
        where: { id: routine.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
        select: { micoPreferences: true },
      })
    : null;
  const parsed = bot ? parsePreferences(bot.micoPreferences) : null;
  const setting = parsed?.success ? parsed.data.morningBrief : undefined;
  // On only while its routine exists and runs: deleting the routine stays final until turned on again.
  const enabled = Boolean(bot && setting?.enabled && routine?.active);
  let pausedReason: MorningBriefState["pausedReason"] = null;
  if (enabled && !timezone) pausedReason = "no_timezone";
  else if (enabled && morningBriefIdle(await lastOwnerActivity(prisma, scope), validDate(setting?.since), now)) pausedReason = "inactive";
  return {
    available: morningBriefEnabled(env),
    enabled,
    botId: bot ? routine!.botId : null,
    hour: setting?.hour ?? MORNING_BRIEF_DEFAULT_HOUR,
    days: setting?.days ?? DEFAULT_DAYS,
    timezone,
    pausedReason,
    nextRunAt: enabled ? (routine?.nextRunAt?.toISOString() ?? null) : null,
    lastBriefAt: setting?.lastAt ?? null,
    unreadable: parsed !== null && !parsed.success,
  };
}

export type MorningBriefUpdateResult =
  | { ok: true }
  | { ok: false; code: "off" | "not_found" | "no_timezone" | "unreadable" | "busy" | "failed"; message?: string };

type Decision =
  | { action: "none" }
  | { action: "busy" }
  | { action: "no_timezone" }
  | {
      action: "create";
      setting: MorningBriefSetting;
      botId: string;
      /** The claim written on the destination: only that claim is undone or released. */
      claimAt: string;
      /** The destination's record before the claim, put back if the routine cannot be made. */
      previous: MorningBriefSetting | null;
      /** Moving: the origin routine and Mico, kept until the destination exists. */
      moving: { routineId: string; botId: string } | null;
    }
  | { action: "update"; setting: MorningBriefSetting; routineId: string; enabledChanged: boolean };

/** The settings part of a record (no claim): hour, days and switch plus the day's attempt and delivery. */
function baseSetting(base: MorningBriefSetting | null): MorningBriefSetting {
  const { creatingAt: _claim, lastFingerprint: _legacy, ...rest } = base ?? { enabled: false, hour: MORNING_BRIEF_DEFAULT_HOUR, days: DEFAULT_DAYS };
  return { ...rest, enabled: rest.enabled ?? false, hour: rest.hour ?? MORNING_BRIEF_DEFAULT_HOUR, days: rest.days ?? DEFAULT_DAYS };
}

/**
 * The person's own change to their morning brief: turn it on or off, pick the local hour, the days
 * or the Mico that sends it. The only way the brief is made or turned back on: no routine, tool or
 * model reaches it. Turning it on, and making its routine at all, needs a time zone saved in the
 * person's profile (never UTC by default). Changing the Mico moves the brief with its settings,
 * its day and its last delivery: the destination's routine is made first and the origin's routine
 * and record are removed only after that, so a refusal (a routine of the same name, a limit) leaves
 * the brief where it was. Two simultaneous changes take turns on the person's lock; a race that
 * still made two routines keeps only the newest.
 */
export async function updateMorningBrief(
  deps: ScheduleToolDeps,
  scope: Person,
  patch: { botId?: string; enabled?: boolean; hour?: number; days?: MorningBriefDays },
  env: Env = process.env,
  now: Date = new Date(),
): Promise<MorningBriefUpdateResult> {
  const prisma = deps.prisma;
  // Without the operator switches the only change allowed is turning the brief off.
  if (!morningBriefEnabled(env) && patch.enabled !== false) return { ok: false, code: "off" };
  const timezone = await morningBriefTimeZone(prisma, scope.userId);
  if (patch.enabled === true && !timezone) return { ok: false, code: "no_timezone" };

  const decided = await prisma.$transaction(async (tx): Promise<Decision> => {
    await lockPerson(tx, scope.userId);
    const routines = await briefRoutines(tx, scope);
    const routine = routines[0] ?? null;
    // A move in flight: its destination exists, still carries its claim, and its origin is removed in
    // a moment. Changing now would act on a half-moved brief, so wait (an old leftover pair is not waited for).
    if (routines.length > 1 && (await claimInFlight(tx, { ...scope, botId: routines[0]!.botId }, now))) return { action: "busy" };
    const botId = patch.botId ?? routine?.botId;
    // Nothing exists yet and the brief is not being turned on: the screen keeps the choice until then.
    if (!botId || (!routine && patch.enabled !== true)) return { action: "none" };
    const moving = routine && routine.botId !== botId ? routine : null;
    await lockBots(tx, moving ? [moving.botId, botId] : [botId]);
    let carried: MorningBriefSetting | null = null;
    if (moving) {
      // The origin's record is the brief's: read it, change nothing on the origin yet.
      const old = await withBriefRecord(tx, { ...scope, botId: moving.botId }, (current) => ({ result: current }));
      if (typeof old === "object") carried = old.result;
    }
    const target = routine && routine.botId === botId ? routine : null;
    const outcome = await withBriefRecord<Decision>(tx, { ...scope, botId }, (current) => {
      // Moving carries the origin's record (a residual one on the destination is stale); otherwise the Mico's own.
      const setting = baseSetting(moving ? (carried ?? current) : current);
      if (patch.hour !== undefined) setting.hour = patch.hour;
      if (patch.days) setting.days = patch.days;
      // Turning it on is the person's explicit action: two weeks of inactivity count from now.
      if (patch.enabled === true) {
        setting.enabled = true;
        setting.since = now.toISOString();
      } else if (patch.enabled === false) setting.enabled = false;
      if (!target) {
        const claimedAt = current?.creatingAt ? Date.parse(current.creatingAt) : Number.NaN;
        if (Number.isFinite(claimedAt) && now.getTime() - claimedAt < MORNING_BRIEF_CLAIM_TTL_MS) return { result: { action: "busy" } };
        // No time zone: no routine is scheduled at all (never a UTC guess).
        if (!timezone) return { result: { action: "no_timezone" } };
        return {
          next: { ...setting, creatingAt: now.toISOString() },
          result: { action: "create", setting, botId, claimAt: now.toISOString(), previous: current, moving: moving ? { routineId: moving.id, botId: moving.botId } : null },
        };
      }
      return {
        next: { ...setting, ...(current?.creatingAt ? { creatingAt: current.creatingAt } : {}) },
        result: { action: "update", setting, routineId: target.id, enabledChanged: patch.enabled !== undefined },
      };
    });
    // Nothing changes: the origin is untouched too.
    if (outcome === "missing" || outcome === "unreadable") throw new BriefAbort(outcome);
    return outcome.result;
  }).catch((error: unknown) => {
    if (error instanceof BriefAbort) return error.code;
    throw error;
  });
  if (decided === "missing") return { ok: false, code: "not_found" };
  if (decided === "unreadable") return { ok: false, code: "unreadable" };
  if (decided.action === "none") return { ok: true };
  if (decided.action === "busy") return { ok: false, code: "busy" };
  if (decided.action === "no_timezone") return { ok: false, code: "no_timezone" };

  const cron = morningBriefCron(decided.setting.hour, morningBriefJitterMinute(scope.userId, scope.spaceId), decided.setting.days);
  if (decided.action === "update") {
    const row = await prisma.routine.findUnique({ where: { id: decided.routineId }, select: { timezone: true, active: true } });
    if (!row) return { ok: true };
    const active = decided.enabledChanged ? decided.setting.enabled : row.active;
    const zone = timezone ?? row.timezone;
    const nextRunAt = active ? nextCronDate(cron, now, zone) : null;
    await prisma.routine.update({
      where: { id: decided.routineId },
      data: {
        crons: [cron],
        timezone: zone,
        active,
        nextRunAt,
        ...(decided.enabledChanged ? { pausedByRunId: null, pausedByRunAt: null } : {}),
      },
    });
    if (nextRunAt) await deps.jobs.enqueue(routineWakeupJob(decided.routineId, nextRunAt));
    else await deps.jobs.cancel(routineJobKey(decided.routineId));
    return { ok: true };
  }

  const botScope = { ...scope, botId: decided.botId };
  const zone = timezone!;
  const thread = await prisma.thread.findFirst({ where: { botId: decided.botId, spaceId: scope.spaceId, userId: scope.userId }, select: { id: true } });
  const created = thread
    ? await Promise.resolve()
        .then(() =>
          createScheduleFromTool(deps, {
            ...botScope,
            threadId: thread.id,
            runIn: "chat",
            name: MORNING_BRIEF_ROUTINE_NAME,
            prompt: MORNING_BRIEF_PROMPT,
            timezone: zone,
            schedule: { cron },
            provenance: { createdByTokenName: MORNING_BRIEF_SOURCE },
          }),
        )
        .catch((error: unknown) => ({ error: error instanceof Error ? error.name : "failed" }))
    : { error: "This Mico has no main chat." };
  if ("error" in created) {
    // Nothing usable was made. A move leaves the brief on its origin and puts the destination's
    // record back as it was; a new brief stays off. The claim is released so the person can retry.
    await prisma.routine
      .deleteMany({
        where: {
          spaceId: scope.spaceId,
          botId: decided.botId,
          createdByTokenName: MORNING_BRIEF_SOURCE,
          createdByTokenId: null,
          active: false,
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      })
      .catch(() => undefined);
    await prisma
      .$transaction(async (tx) => {
        await lockPerson(tx, scope.userId);
        await withBriefRecord(tx, botScope, (current) => {
          // Only our own claim is undone: anything written since belongs to a later change.
          if (!current || current.creatingAt !== decided.claimAt) return { result: null };
          if (decided.moving) return { next: decided.previous ? baseSetting(decided.previous) : null, result: null };
          const { creatingAt: _claim, ...rest } = current;
          return { next: { ...rest, enabled: false }, result: null };
        });
      })
      .catch(() => undefined);
    getLogger().warn("morning_brief.not_created", { reason: String(created.error).slice(0, 200), moving: Boolean(decided.moving) });
    return { ok: false, code: "failed", message: String(created.error).slice(0, 200) };
  }
  if (!decided.setting.enabled) {
    // Made (or moved) while off: the routine exists on the Mico but does not run.
    await prisma.routine.updateMany({ where: { id: created.routineId }, data: { active: false, nextRunAt: null } });
    await deps.jobs.cancel(routineJobKey(created.routineId));
  }
  // The destination exists: only now do the origin's routine and record go, and the claim is released.
  const moving = decided.moving;
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, scope.userId);
    await lockBots(tx, moving ? [moving.botId, decided.botId] : [decided.botId]);
    if (moving) {
      await withBriefRecord(tx, { ...scope, botId: moving.botId }, () => ({ next: null, result: null }));
      await tx.routine.deleteMany({ where: { id: moving.routineId, spaceId: scope.spaceId, userId: scope.userId, createdByTokenId: null } });
    }
    await withBriefRecord(tx, botScope, (current) => {
      if (!current || current.creatingAt !== decided.claimAt) return { result: null };
      const { creatingAt: _claim, ...rest } = current;
      return { next: rest, result: null };
    });
  });
  if (moving) await deps.jobs.cancel(routineJobKey(moving.routineId)).catch(() => undefined);
  await keepNewestBriefRoutine(deps, scope);
  return { ok: true };
}

/** Whether a Mico's record carries a recent claim (a routine being made on it). Read under the person's lock. */
async function claimInFlight(tx: Tx, scope: BotScope, now: Date): Promise<boolean> {
  const bot = await tx.bot.findFirst({ where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId }, select: { micoPreferences: true } });
  const parsed = bot ? parsePreferences(bot.micoPreferences) : null;
  const claimedAt = parsed?.success && parsed.data.morningBrief?.creatingAt ? Date.parse(parsed.data.morningBrief.creatingAt) : Number.NaN;
  return Number.isFinite(claimedAt) && now.getTime() - claimedAt < MORNING_BRIEF_CLAIM_TTL_MS;
}

class BriefAbort extends Error {
  constructor(readonly code: "missing" | "unreadable") {
    super(code);
  }
}

/** Two changes at once on two Micos may each make a routine: only the newest stays (never a credential's routine). */
async function keepNewestBriefRoutine(deps: ScheduleToolDeps, scope: Person): Promise<void> {
  const removed = await deps.prisma.$transaction(async (tx) => {
    await lockPerson(tx, scope.userId);
    const [, ...extra] = await briefRoutines(tx, scope);
    if (extra.length) {
      await tx.routine.deleteMany({
        where: { id: { in: extra.map((row) => row.id) }, spaceId: scope.spaceId, userId: scope.userId, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
      });
    }
    return extra.map((row) => row.id);
  });
  for (const id of removed) await deps.jobs.cancel(routineJobKey(id)).catch(() => undefined);
}

export type MorningBriefGate =
  | { run: true; fingerprint: string; date: string }
  | { run: false; reason: MorningBriefSkip; realignTimezone?: string };

type BriefRoutine = { id: string; spaceId: string; userId: string; botId: string; timezone: string };

/**
 * Whether a scheduled brief may start now, without any model turn and without writing anything:
 * the switches, the person's setting, their time zone, the local day and hour, one brief per local
 * day and person (the record's day and instant and the person's brief runs of every Space, judged
 * in the zone in force), two weeks of inactivity (quiet until their next action), the owner's
 * role, and then the merged list itself: empty, or exactly the list of the last delivered brief,
 * means quiet. The day is consumed only by claimMorningBriefRun, with the run, in one transaction.
 */
export async function evaluateMorningBrief(
  prisma: PrismaClient,
  routine: BriefRoutine,
  micoPreferences: unknown,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<MorningBriefGate> {
  const switchOn = morningBriefEnabled(env);
  if (!switchOn) return { run: false, reason: "off" };
  const parsed = parsePreferences(micoPreferences);
  const setting = parsed.success ? parsed.data.morningBrief : undefined;
  if (!setting?.enabled) return { run: false, reason: "paused" };
  const person = { spaceId: routine.spaceId, userId: routine.userId };
  const [timezone, lastActivityAt, briefRunsAt] = await Promise.all([
    morningBriefTimeZone(prisma, routine.userId),
    lastOwnerActivity(prisma, person),
    personBriefRunsAt(prisma, routine.userId, now),
  ]);
  const schedule = morningBriefScheduleGate({
    switchOn,
    enabled: setting.enabled,
    timezone,
    routineTimezone: routine.timezone,
    hour: setting.hour,
    days: setting.days,
    lastDate: setting.lastDate ?? null,
    lastAt: validDate(setting.lastAt),
    briefRunsAt,
    lastActivityAt,
    since: validDate(setting.since),
    now,
  });
  if (!schedule.run) {
    return schedule.reason === "timezone_changed" && timezone
      ? { run: false, reason: schedule.reason, realignTimezone: timezone }
      : { run: false, reason: schedule.reason };
  }
  if (!(await isSpaceOwner(prisma, person))) return { run: false, reason: "not_owner" };
  const [view, delivery] = await Promise.all([needsYouView(prisma, person, now), deliveryOf(prisma, setting)]);
  const fingerprint = morningBriefFingerprint(view.items);
  const content = morningBriefContentGate({ itemCount: view.items.length, fingerprint, deliveredFingerprint: delivery?.fingerprint ?? null });
  if (!content.run) return content;
  return { run: true, fingerprint, date: schedule.clock.date };
}

type BriefRunRow = Awaited<ReturnType<Tx["run"]["create"]>>;

export type MorningBriefClaim =
  | { run: BriefRunRow }
  /** Not admitted. `advanced`: the schedule already moved on in the same transaction. */
  | { skipped: MorningBriefSkip; advanced: boolean }
  | null;

/**
 * Admits one scheduled brief and makes its run, in ONE transaction under the person's lock, the
 * Mico's row lock and then the routine's row: the schedule is claimed (moved to its next time only
 * if it is still at this occurrence, so of two simultaneous wake-ups only one claims it), the day
 * and the person's briefs of every Space are checked again, then the run is written and the record
 * takes the day, the attempt's run and its list. A second wake-up waits for the first to commit and
 * then finds the occurrence claimed: it never moves the schedule before the run exists.
 * null: another wake-up claimed this occurrence.
 */
export async function claimMorningBriefRun(
  prisma: PrismaClient,
  input: {
    routine: BriefRoutine & { createdByTokenId?: string | null };
    scheduledAt: Date;
    nextRunAt: Date | null;
    threadId: string;
    prompt: string;
    fingerprint: string;
    env?: Env;
    now?: Date;
  },
): Promise<MorningBriefClaim> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const { routine } = input;
  const person = { spaceId: routine.spaceId, userId: routine.userId };
  try {
    return await prisma.$transaction(async (tx): Promise<MorningBriefClaim> => {
      await lockPerson(tx, routine.userId);
      const outcome = await withBriefRecord<MorningBriefClaim>(tx, { ...person, botId: routine.botId }, async (current) => {
        const claimed = await tx.routine.updateMany({
          where: { id: routine.id, active: true, nextRunAt: input.scheduledAt, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null, bot: { archivedAt: null } },
          data: { lastRunAt: now, nextRunAt: input.nextRunAt, ...(input.nextRunAt ? {} : { active: false }) },
        });
        if (claimed.count !== 1) return { result: null };
        if (!morningBriefEnabled(env)) return { result: { skipped: "off", advanced: true } };
        if (!current?.enabled) return { result: { skipped: "paused", advanced: true } };
        const timezone = await morningBriefTimeZone(tx, routine.userId);
        if (!timezone) return { result: { skipped: "no_timezone", advanced: true } };
        if (timezone !== routine.timezone) return { result: { skipped: "timezone_changed", advanced: true } };
        const clock = localClock(now, timezone);
        if (!clock) return { result: { skipped: "no_timezone", advanced: true } };
        const briefRunsAt = await personBriefRunsAtInTransaction(tx, routine.userId, now);
        if (morningBriefSameDay({ timezone, date: clock.date, lastDate: current.lastDate ?? null, lastAt: validDate(current.lastAt), briefRunsAt })) {
          return { result: { skipped: "same_day", advanced: true } };
        }
        const delivery = await deliveryOf(tx, current);
        if (delivery?.fingerprint === input.fingerprint) return { result: { skipped: "unchanged", advanced: true } };
        const currentModel = await tx.routine.findUnique({ where: { id: routine.id }, select: { modelProvider: true, modelId: true, thinkingLevel: true } });
        const task = await tx.task.create({
          data: { spaceId: routine.spaceId, botId: routine.botId, threadId: input.threadId, userId: routine.userId, prompt: input.prompt, status: "queued", createdAt: now },
        });
        // Made at the instant whose local day it consumes: the person's other Spaces judge their day from it.
        const run = await tx.run.create({
          data: {
            createdAt: now,
            spaceId: routine.spaceId,
            botId: routine.botId,
            threadId: input.threadId,
            taskId: task.id,
            userId: routine.userId,
            status: "queued",
            trigger: "routine",
            routineId: routine.id,
            clientNonce: morningBriefRunNonce(routine.userId, clock.date),
            ...(currentModel ? routineRunModelPin(currentModel) : {}),
          },
        });
        return {
          next: withAttempt(current, delivery, { date: clock.date, at: now, runId: run.id, fingerprint: input.fingerprint, manual: false }),
          result: { run },
        };
      });
      if (outcome === "missing") return { skipped: "paused", advanced: false };
      if (outcome === "unreadable") return { skipped: "paused", advanced: false };
      return outcome.result;
    });
  } catch (error) {
    // The day's nonce already exists in this Space: a brief of this day was made. Nothing committed.
    if ((error as { code?: unknown })?.code === "P2002") return { skipped: "same_day", advanced: false };
    throw error;
  }
}

export type ManualMorningBriefResult =
  | { ok: true; runId: string; created: boolean }
  | { ok: false; code: "off" | "no_timezone" | "not_owner" | "paused" | "nothing" | "same_day" | "unreadable" };

/**
 * The person's Run now (or test) of their brief. It obeys the same daily admission as the schedule:
 * at most one model turn a day per person across all Spaces and Micos, never without both switches,
 * the person's setting on, a saved time zone and something in the list. A repeat of today's run in
 * this Space returns it (the nonce is the day's). Written in one transaction under the same locks.
 */
export async function queueManualMorningBrief(
  prisma: PrismaClient,
  input: {
    person: Person;
    routine: { id: string; botId: string; active: boolean };
    threadId: string;
    prompt: string;
    env?: Env;
    now?: Date;
  },
): Promise<ManualMorningBriefResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const { person, routine } = input;
  if (!morningBriefEnabled(env)) return { ok: false, code: "off" };
  const timezone = await morningBriefTimeZone(prisma, person.userId);
  const clock = timezone ? localClock(now, timezone) : null;
  if (!timezone || !clock) return { ok: false, code: "no_timezone" };
  if (!(await isSpaceOwner(prisma, person))) return { ok: false, code: "not_owner" };
  if (!routine.active) return { ok: false, code: "paused" };
  const view = await needsYouView(prisma, person, now);
  if (view.items.length === 0) return { ok: false, code: "nothing" };
  const fingerprint = morningBriefFingerprint(view.items);
  const nonce = morningBriefRunNonce(person.userId, clock.date);
  const replay = async () => {
    const existing = await prisma.run.findFirst({ where: { spaceId: person.spaceId, userId: person.userId, routineId: routine.id, clientNonce: nonce }, select: { id: true } });
    return existing ? ({ ok: true, runId: existing.id, created: false } as const) : null;
  };
  try {
    return await prisma.$transaction(async (tx): Promise<ManualMorningBriefResult> => {
      await lockPerson(tx, person.userId);
      const outcome = await withBriefRecord<ManualMorningBriefResult>(tx, { ...person, botId: routine.botId }, async (current) => {
        const existing = await tx.run.findFirst({ where: { spaceId: person.spaceId, userId: person.userId, routineId: routine.id, clientNonce: nonce }, select: { id: true } });
        if (existing) return { result: { ok: true, runId: existing.id, created: false } };
        if (!current?.enabled) return { result: { ok: false, code: "paused" } };
        const row = await tx.routine.findFirst({
          where: { id: routine.id, botId: routine.botId, spaceId: person.spaceId, userId: person.userId, active: true, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
          select: { modelProvider: true, modelId: true, thinkingLevel: true },
        });
        if (!row) return { result: { ok: false, code: "paused" } };
        const briefRunsAt = await personBriefRunsAtInTransaction(tx, person.userId, now);
        if (morningBriefSameDay({ timezone, date: clock.date, lastDate: current.lastDate ?? null, lastAt: validDate(current.lastAt), briefRunsAt })) {
          return { result: { ok: false, code: "same_day" } };
        }
        const delivery = await deliveryOf(tx, current);
        const task = await tx.task.create({
          data: { spaceId: person.spaceId, botId: routine.botId, threadId: input.threadId, userId: person.userId, prompt: input.prompt, status: "queued", createdAt: now },
        });
        const run = await tx.run.create({
          data: {
            createdAt: now,
            spaceId: person.spaceId, botId: routine.botId, threadId: input.threadId, taskId: task.id, userId: person.userId,
            status: "queued", trigger: "routine", routineId: routine.id, clientNonce: nonce, ...routineRunModelPin(row),
          },
          select: { id: true },
        });
        return {
          next: withAttempt(current, delivery, { date: clock.date, at: now, runId: run.id, fingerprint, manual: true }),
          result: { ok: true, runId: run.id, created: true },
        };
      });
      if (outcome === "missing") return { ok: false, code: "paused" };
      if (outcome === "unreadable") return { ok: false, code: "unreadable" };
      return outcome.result;
    });
  } catch (error) {
    if ((error as { code?: unknown })?.code === "P2002") return (await replay()) ?? { ok: false, code: "same_day" };
    throw error;
  }
}

export type MorningBriefTurn =
  | { ok: true; note: string }
  | { ok: false; reason: "off" | "not_admitted" | "routine_gone" | "paused" | "no_timezone" | "not_owner" | "outside_window" | "nothing" };

/**
 * Checked when a brief's turn is about to call the model (first start, after a usage-limit wait,
 * after its PC came back, any trigger): it reaches the model only while both switches are on, the
 * run is the attempt the brief admitted (its own nonce and the record's attempt), its routine still
 * exists unchanged and is on, the person still owns the Space and has the routine's time zone, the
 * turn is still in its morning window on the day it was admitted (one asked for: within the
 * window's length), and something needs the person. Otherwise the turn ends quiet with no model.
 * The list it gets is read now, and the record's attempt keeps that list's fingerprint.
 */
export async function prepareMorningBriefTurn(
  prisma: PrismaClient,
  run: { id: string; spaceId: string; userId: string; botId: string; routineId: string | null; trigger: string; clientNonce: string | null; createdAt: Date },
  env: Env = process.env,
  now: Date = new Date(),
): Promise<MorningBriefTurn> {
  const person = { spaceId: run.spaceId, userId: run.userId };
  if (!morningBriefEnabled(env)) return { ok: false, reason: "off" };
  if (!isMorningBriefRun(run)) return { ok: false, reason: "not_admitted" };
  const routine = run.routineId
    ? await prisma.routine.findFirst({
        where: { id: run.routineId, spaceId: run.spaceId, userId: run.userId, botId: run.botId },
        select: { active: true, timezone: true, createdByTokenName: true, createdByTokenId: true },
      })
    : null;
  if (!routine || managedRoutineSource(routine) !== MORNING_BRIEF_SOURCE) return { ok: false, reason: "routine_gone" };
  if (!routine.active) return { ok: false, reason: "paused" };
  const bot = await prisma.bot.findFirst({
    where: { id: run.botId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
    select: { micoPreferences: true },
  });
  const parsed = bot ? parsePreferences(bot.micoPreferences) : null;
  const setting = parsed?.success ? parsed.data.morningBrief : undefined;
  if (!setting?.enabled) return { ok: false, reason: "paused" };
  if (setting.attemptRunId !== run.id) return { ok: false, reason: "not_admitted" };
  const timezone = await morningBriefTimeZone(prisma, run.userId);
  const manual = setting.attemptManual === true;
  if (!timezone || (!manual && timezone !== routine.timezone)) return { ok: false, reason: "no_timezone" };
  if (!(await isSpaceOwner(prisma, person))) return { ok: false, reason: "not_owner" };
  if (!morningBriefTurnInWindow({ manual, admittedDate: setting.lastDate ?? null, createdAt: run.createdAt, now, timezone, hour: setting.hour, days: setting.days })) {
    return { ok: false, reason: "outside_window" };
  }
  const view = await needsYouView(prisma, person, now);
  if (view.items.length === 0) return { ok: false, reason: "nothing" };
  const fingerprint = morningBriefFingerprint(view.items);
  if (fingerprint !== setting.attemptFingerprint) {
    // The record's attempt keeps the list this turn is given, so a later "unchanged" compares the right one.
    const kept = await prisma.$transaction(async (tx) => {
      await lockPerson(tx, run.userId);
      return withBriefRecord(tx, { ...person, botId: run.botId }, (current) =>
        current?.attemptRunId === run.id ? { next: { ...current, attemptFingerprint: fingerprint }, result: true } : { result: false });
    });
    if (typeof kept !== "object" || !kept.result) return { ok: false, reason: "not_admitted" };
  }
  return { ok: true, note: morningBriefNote(view.items, { now, truncated: view.truncated }) };
}

/**
 * The brief's data for its turn without the checks (kept for callers that only show it): the
 * person's merged list as they see it, at most 12 items, escaped; unavailable for a non-owner or
 * with a switch off.
 */
export async function loadMorningBriefContext(
  prisma: PrismaClient,
  run: { spaceId: string; userId: string },
  env: Env = process.env,
  now: Date = new Date(),
): Promise<string> {
  const person = { spaceId: run.spaceId, userId: run.userId };
  if (!morningBriefEnabled(env) || !(await isSpaceOwner(prisma, person))) {
    return morningBriefNote([], { now, truncated: false, unavailable: true });
  }
  const view = await needsYouView(prisma, person, now);
  return morningBriefNote(view.items, { now, truncated: view.truncated });
}
