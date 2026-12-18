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
  isManualMorningBriefRun,
  isMorningBriefRun,
  localClock,
  MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
  managedRoutineSource,
  MORNING_BRIEF_MANUAL_NONCE_SUFFIX,
  MORNING_BRIEF_PROMPT,
  MORNING_BRIEF_ROUTINE_NAME,
  MORNING_BRIEF_RUN_NONCE_PREFIX,
  MORNING_BRIEF_SOURCE,
  morningBriefContentGate,
  morningBriefCron,
  morningBriefDelivery,
  morningBriefEnabled,
  morningBriefEngineAllowed,
  morningBriefFirstOfDay,
  morningBriefIdle,
  morningBriefNote,
  morningBriefRunNonce,
  morningBriefSameDay,
  morningBriefScheduleGate,
  morningBriefTurnInWindow,
  nextCronDate,
  type MorningBriefDelivery,
  type MorningBriefSkip,
} from "@mycellios/core";
import { morningBriefFingerprint, morningBriefJitterMinute } from "@mycellios/core/node/morning-brief-hash";
import { Prisma, runAsSystem, runAsSystemInTransaction, type PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { routineRunModelPin } from "./model-selection.js";
import { needsYouView } from "./needs-you-state.js";
import { ownerStartedTurns } from "./proactive-look.js";
import { MAX_ACTIVE_ROUTINES_PER_BOT, type ScheduleToolDeps } from "./schedule-tools.js";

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
    select: { id: true, botId: true, active: true, nextRunAt: true, timezone: true, crons: true, name: true, notify: true },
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
  attempt: { date: string; at: Date; runId: string; fingerprint?: string },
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
        select: { micoPreferences: true, agentEngine: true },
      })
    : null;
  const parsed = bot ? parsePreferences(bot.micoPreferences) : null;
  const setting = parsed?.success ? parsed.data.morningBrief : undefined;
  // On only while its routine exists and runs: deleting the routine stays final until turned on again.
  const enabled = Boolean(bot && setting?.enabled && routine?.active);
  let pausedReason: MorningBriefState["pausedReason"] = null;
  if (enabled && !morningBriefEngineAllowed(bot?.agentEngine)) pausedReason = "engine";
  else if (enabled && !timezone) pausedReason = "no_timezone";
  else if (enabled && morningBriefIdle(await lastOwnerActivity(prisma, scope), validDate(setting?.since), now)) pausedReason = "inactive";
  return {
    available: morningBriefEnabled(env),
    enabled,
    botId: bot ? routine!.botId : null,
    hour: setting?.hour ?? MORNING_BRIEF_DEFAULT_HOUR,
    days: setting?.days ?? DEFAULT_DAYS,
    timezone,
    pausedReason,
    // Without a saved zone nothing is scheduled: no next time, whatever an older row still says.
    nextRunAt: enabled && timezone ? (routine?.nextRunAt?.toISOString() ?? null) : null,
    lastBriefAt: setting?.lastAt ?? null,
    unreadable: parsed !== null && !parsed.success,
  };
}

export type MorningBriefUpdateResult =
  | { ok: true }
  | { ok: false; code: "off" | "not_found" | "no_timezone" | "unreadable" | "engine" | "failed"; message?: string };

/** The settings part of a record: hour, days and switch plus the day's attempt and delivery (a legacy claim is dropped). */
function baseSetting(base: MorningBriefSetting | null): MorningBriefSetting {
  const { creatingAt: _claim, lastFingerprint: _legacy, attemptManual: _manual, ...rest } = base ?? { enabled: false, hour: MORNING_BRIEF_DEFAULT_HOUR, days: DEFAULT_DAYS };
  return { ...rest, enabled: rest.enabled ?? false, hour: rest.hour ?? MORNING_BRIEF_DEFAULT_HOUR, days: rest.days ?? DEFAULT_DAYS };
}

type UpdateOutcome =
  | { ok: false; code: "not_found" | "no_timezone" | "unreadable" | "engine" | "failed"; message?: string }
  | {
      ok: true;
      /** Wake-ups to schedule after the commit (the reconciler repairs one that is missed). */
      wake: { routineId: string; at: Date } | null;
      /** Routines whose wake-ups go after the commit: one turned off, moved away or a leftover. */
      cancel: string[];
      created: { routineId: string; botId: string; threadId: string } | null;
    };

class UpdateRefusal extends Error {
  constructor(readonly outcome: Extract<UpdateOutcome, { ok: false }>) {
    super(outcome.code);
  }
}

/**
 * The person's own change to their morning brief: turn it on or off, pick the local hour, the days
 * or the Mico that sends it. The only way the brief is made or turned back on: no routine, tool or
 * model reaches it. Turning it on, and making its routine at all, needs a time zone saved in the
 * person's profile (never UTC by default) and a Mico whose engine enforces the brief's output
 * ceiling (the server's Pi loop, never a CLI).
 *
 * Everything happens in ONE transaction under the person's lock (then the Mico rows in id order,
 * then routine rows): the destination's routine is made, the origin's routine and record are
 * removed and any leftover routine goes, together. Every other writer of the brief (its admission,
 * the routine API's on/off and delete) takes the same lock first, so a change made meanwhile either
 * waits for this one or comes after it, and is never lost. A refusal (a routine of the same name, a
 * limit, no main chat) rolls everything back and leaves the brief where it was.
 */
export async function updateMorningBrief(
  deps: ScheduleToolDeps,
  scope: Person,
  patch: {
    botId?: string;
    enabled?: boolean;
    hour?: number;
    days?: MorningBriefDays;
    /**
     * The routine the caller read (the routine list's edit): checked inside the transaction, under
     * the person's lock, so an edit of a brief that was moved meanwhile is refused (not_found) and
     * never lands on the other Mico. With it, the edit's name and notifications go in the same
     * transaction: all of the edit or none of it.
     */
    routineId?: string;
    name?: string;
    notify?: boolean;
  },
  env: Env = process.env,
  now: Date = new Date(),
): Promise<MorningBriefUpdateResult> {
  const prisma = deps.prisma;
  // Without the operator switches the only change allowed is turning the brief off (or renaming it).
  if (!morningBriefEnabled(env) && patch.enabled !== false && (patch.enabled !== undefined || patch.hour !== undefined || patch.days !== undefined || patch.botId !== undefined)) {
    return { ok: false, code: "off" };
  }

  const outcome = await prisma.$transaction(async (tx): Promise<UpdateOutcome> => {
    await lockPerson(tx, scope.userId);
    const timezone = await morningBriefTimeZone(tx, scope.userId);
    if (patch.enabled === true && !timezone) return { ok: false, code: "no_timezone" };
    const routines = await briefRoutines(tx, scope);
    const routine = routines[0] ?? null;
    // The routine list edits the routine it read: moved or deleted meanwhile, nothing of the edit applies.
    if (patch.routineId !== undefined && routine?.id !== patch.routineId) return { ok: false, code: "not_found" };
    // Leftovers of an older release that raced: only the newest stays, removed in this same change.
    const leftovers = routines.slice(1);
    const botId = patch.botId ?? routine?.botId;
    // Nothing exists yet and the brief is not being turned on: the screen keeps the choice until then.
    if (!botId || (!routine && patch.enabled !== true)) return { ok: true, wake: null, cancel: [], created: null };
    const moving = routine && routine.botId !== botId ? routine : null;
    await lockBots(tx, [botId, ...routines.map((row) => row.botId)]);
    const destination = await tx.bot.findFirst({
      where: { id: botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
      select: { agentEngine: true, thread: { select: { id: true } } },
    });
    if (!destination) return { ok: false, code: "not_found" };
    const settingsChange = Boolean(moving) || patch.enabled !== undefined || patch.hour !== undefined || patch.days !== undefined;
    const target = routine && routine.botId === botId ? routine : null;
    if (!settingsChange && target) {
      // Only the name or notifications: those columns, nothing of the schedule or the record.
      const name = patch.name !== undefined && patch.name !== target.name ? patch.name : undefined;
      const notify = patch.notify !== undefined && patch.notify !== target.notify ? patch.notify : undefined;
      if (name !== undefined || notify !== undefined) {
        await tx.routine.update({
          where: { id: target.id },
          data: { ...(name !== undefined ? { name } : {}), ...(notify !== undefined ? { notify } : {}) },
        });
      }
      return { ok: true, wake: null, cancel: [], created: null };
    }
    // A CLI engine cannot hold the brief's output ceiling: it is never set up there (turning off always works).
    if (patch.enabled !== false && !morningBriefEngineAllowed(destination.agentEngine)) return { ok: false, code: "engine" };
    let carried: MorningBriefSetting | null = null;
    if (moving) {
      const old = await withBriefRecord(tx, { ...scope, botId: moving.botId }, (current) => ({ next: null, result: current }));
      if (old === "unreadable") return { ok: false, code: "unreadable" };
      if (typeof old === "object") carried = old.result;
    }
    const cron = (setting: MorningBriefSetting) => morningBriefCron(setting.hour, morningBriefJitterMinute(scope.userId, scope.spaceId), setting.days);
    const written = await withBriefRecord<UpdateOutcome>(tx, { ...scope, botId }, async (current) => {
      // Moving carries the origin's record (day, attempt and delivery; a residual one on the destination is stale).
      const setting = baseSetting(moving ? (carried ?? current) : current);
      if (patch.hour !== undefined) setting.hour = patch.hour;
      if (patch.days) setting.days = patch.days;
      // Turning it on is the person's explicit action: two weeks of inactivity count from now.
      if (patch.enabled === true) {
        setting.enabled = true;
        setting.since = now.toISOString();
      } else if (patch.enabled === false) setting.enabled = false;
      const routineCron = cron(setting);
      if (target) {
        const zone = timezone ?? target.timezone;
        const active = patch.enabled === undefined ? target.active : setting.enabled;
        // No saved zone (it was cleared): the routine stays on but holds no next time until one is saved.
        const nextRunAt = active && timezone ? nextCronDate(routineCron, now, timezone) : null;
        await tx.routine.update({
          where: { id: target.id },
          data: {
            crons: [routineCron], timezone: zone, active, nextRunAt,
            // An older row with an outside trigger switched on normalizes itself on every save.
            ...MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.notify !== undefined ? { notify: patch.notify } : {}),
            ...(patch.enabled !== undefined ? { pausedByRunId: null, pausedByRunAt: null } : {}),
          },
        });
        return { next: setting, result: { ok: true, wake: nextRunAt ? { routineId: target.id, at: nextRunAt } : null, cancel: nextRunAt ? [] : [target.id], created: null } };
      }
      // No time zone: no routine is scheduled at all (never a UTC guess).
      if (!timezone) throw new UpdateRefusal({ ok: false, code: "no_timezone" });
      const threadId = destination.thread?.id;
      if (!threadId) throw new UpdateRefusal({ ok: false, code: "failed", message: "This Mico has no main chat." });
      const active = await tx.routine.findMany({
        where: { spaceId: scope.spaceId, botId, active: true, id: { notIn: routines.map((row) => row.id) } },
        select: { id: true, name: true, thread: { select: { groupId: true } } },
      });
      const routineName = patch.name ?? moving?.name ?? MORNING_BRIEF_ROUTINE_NAME;
      const sameName = active.find((row) => !row.thread?.groupId && row.name.trim().toLowerCase() === routineName.trim().toLowerCase());
      if (sameName) throw new UpdateRefusal({ ok: false, code: "failed", message: `An active routine named "${sameName.name}" already exists.` });
      if (setting.enabled && active.length >= MAX_ACTIVE_ROUTINES_PER_BOT) {
        throw new UpdateRefusal({ ok: false, code: "failed", message: `This Mico already has ${MAX_ACTIVE_ROUTINES_PER_BOT} active routines.` });
      }
      const nextRunAt = setting.enabled ? nextCronDate(routineCron, now, timezone) : null;
      const row = await tx.routine.create({
        data: {
          spaceId: scope.spaceId, botId, userId: scope.userId, threadId,
          // A move keeps the name and notifications the person gave the brief's routine.
          name: routineName, prompt: MORNING_BRIEF_PROMPT,
          crons: [routineCron], timezone, notify: patch.notify ?? moving?.notify ?? true,
          active: setting.enabled, nextRunAt,
          createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null,
        },
        select: { id: true },
      });
      return {
        next: setting,
        result: { ok: true, wake: nextRunAt ? { routineId: row.id, at: nextRunAt } : null, cancel: [], created: { routineId: row.id, botId, threadId } },
      };
    });
    // Thrown, so nothing of this change (the origin's record included) is committed.
    if (written === "missing") throw new UpdateRefusal({ ok: false, code: "not_found" });
    if (written === "unreadable") throw new UpdateRefusal({ ok: false, code: "unreadable" });
    if (!written.result.ok) return written.result;
    const removed = [...(moving ? [moving.id] : []), ...leftovers.filter((row) => row.id !== target?.id).map((row) => row.id)];
    if (removed.length) {
      await tx.routine.deleteMany({
        where: { id: { in: removed }, spaceId: scope.spaceId, userId: scope.userId, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
      });
      // A leftover's Mico keeps no record of a brief it no longer sends.
      for (const row of leftovers) {
        if (row.botId !== botId && row.botId !== moving?.botId) await withBriefRecord(tx, { ...scope, botId: row.botId }, () => ({ next: null, result: null }));
      }
    }
    return { ...written.result, cancel: [...written.result.cancel, ...removed] };
  }).catch((error: unknown) => {
    if (error instanceof UpdateRefusal) return error.outcome;
    throw error;
  });
  if (!outcome.ok) return outcome.message ? { ok: false, code: outcome.code, message: outcome.message } : { ok: false, code: outcome.code };
  // After the commit: the wake-ups follow the rows (the job reconciler repairs a missed one).
  for (const id of outcome.cancel) await deps.jobs.cancel(routineJobKey(id)).catch(() => undefined);
  if (outcome.wake) {
    await deps.jobs.enqueue(routineWakeupJob(outcome.wake.routineId, outcome.wake.at)).catch((error: unknown) =>
      getLogger().warn("morning_brief.wake_not_scheduled", { "routine.id": outcome.wake!.routineId, error: error instanceof Error ? error.name : "failed" }));
  }
  if (outcome.created) {
    await deps.events.append({
      spaceId: scope.spaceId, threadId: outcome.created.threadId, botId: outcome.created.botId,
      type: "routine.created", payload: { name: MORNING_BRIEF_ROUTINE_NAME },
    }).catch(() => undefined);
  }
  return { ok: true };
}

const REALIGN_REASON = "the morning brief follows the person's saved time zone in every Space";

/**
 * After the person's saved time zone changed (or was cleared), in ONE transaction under the person's
 * lock: every brief routine of theirs that is on, in every Space, follows it. Without a zone it keeps
 * its on/off but holds no next time and its wake-up is cancelled, so nothing is scheduled and no run
 * is made (never a UTC guess, never the old zone); with one, it is realigned to that zone from now.
 * Only managed brief routines of this person (source AND no credential) are touched. After the
 * commit the wake-ups follow the rows. Idempotent: a routine already aligned is left as it is.
 */
export async function realignMorningBriefTimezone(
  deps: Pick<ScheduleToolDeps, "prisma" | "jobs">,
  userId: string,
  now: Date = new Date(),
): Promise<{ wake: Array<{ routineId: string; at: Date }>; cancel: string[] }> {
  const outcome = await deps.prisma.$transaction(async (tx) => {
    await lockPerson(tx, userId);
    const timezone = await morningBriefTimeZone(tx, userId);
    return runAsSystemInTransaction(tx, REALIGN_REASON, async () => {
      const routines = await tx.routine.findMany({
        where: { userId, active: true, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
        select: { id: true, timezone: true, crons: true, nextRunAt: true },
        orderBy: { id: "asc" },
        take: 50,
      });
      const wake: Array<{ routineId: string; at: Date }> = [];
      const cancel: string[] = [];
      for (const routine of routines) {
        if (!timezone) {
          if (routine.nextRunAt === null) continue;
          await tx.routine.updateMany({ where: { id: routine.id, userId, active: true }, data: { nextRunAt: null } });
          cancel.push(routine.id);
          continue;
        }
        if (routine.timezone === timezone && routine.nextRunAt !== null) continue;
        const cron = routine.crons[0];
        const nextRunAt = cron ? nextCronDate(cron, now, timezone) : null;
        await tx.routine.updateMany({ where: { id: routine.id, userId, active: true }, data: { timezone, nextRunAt } });
        if (nextRunAt) wake.push({ routineId: routine.id, at: nextRunAt });
        else cancel.push(routine.id);
      }
      return { wake, cancel };
    });
  });
  for (const id of outcome.cancel) await deps.jobs.cancel(routineJobKey(id)).catch(() => undefined);
  for (const { routineId, at } of outcome.wake) {
    // A missed wake-up is repaired by the job reconciler from the row.
    await deps.jobs.enqueue(routineWakeupJob(routineId, at)).catch((error: unknown) =>
      getLogger().warn("morning_brief.wake_not_scheduled", { "routine.id": routineId, error: error instanceof Error ? error.name : "failed" }));
  }
  return outcome;
}

/**
 * The person's lock, for another writer of the brief (the routine API's delete): taken first in its
 * transaction, so it never interleaves with a change, a move or an admission of the brief.
 */
export function lockMorningBriefPerson(tx: Tx, userId: string) {
  return lockPerson(tx, userId);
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
  const engine = await prisma.bot.findFirst({ where: { id: routine.botId }, select: { agentEngine: true } });
  if (!morningBriefEngineAllowed(engine?.agentEngine)) return { run: false, reason: "engine" };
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
        const engine = await tx.bot.findFirst({ where: { id: routine.botId }, select: { agentEngine: true } });
        if (!morningBriefEngineAllowed(engine?.agentEngine)) return { result: { skipped: "engine", advanced: true } };
        const timezone = await morningBriefTimeZone(tx, routine.userId);
        if (!timezone) return { result: { skipped: "no_timezone", advanced: true } };
        if (timezone !== routine.timezone) return { result: { skipped: "timezone_changed", advanced: true } };
        const clock = localClock(now, timezone);
        if (!clock) return { result: { skipped: "no_timezone", advanced: true } };
        const briefRunsAt = await personBriefRunsAtInTransaction(tx, routine.userId, now);
        if (morningBriefSameDay({ timezone, date: clock.date, lastAt: validDate(current.lastAt), briefRunsAt })) {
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
            // The instant, never the local date: a zone change can make two local days share one.
            clientNonce: morningBriefRunNonce(routine.userId, now),
            ...(currentModel ? routineRunModelPin(currentModel) : {}),
          },
        });
        return {
          next: withAttempt(current, delivery, { date: clock.date, at: now, runId: run.id, fingerprint: input.fingerprint }),
          result: { run },
        };
      });
      if (outcome === "missing") return { skipped: "paused", advanced: false };
      if (outcome === "unreadable") return { skipped: "paused", advanced: false };
      return outcome.result;
    });
  } catch (error) {
    // The same instant's nonce already exists in this Space (a duplicate delivery): nothing committed.
    if ((error as { code?: unknown })?.code === "P2002") return { skipped: "same_day", advanced: false };
    throw error;
  }
}

/**
 * The person's Run now of this routine on the local day of `now` in the zone in force, if one exists:
 * a repeat press returns it. Judged from each run's instant, never from its nonce, so after a zone
 * change a run that now falls on yesterday is never handed back as today's.
 */
async function manualRunOfDay(db: Db | Tx, input: { person: Person; routineId: string; timezone: string; date: string; now: Date }) {
  const rows = await db.run.findMany({
    where: {
      spaceId: input.person.spaceId, userId: input.person.userId, routineId: input.routineId, trigger: "routine",
      clientNonce: { startsWith: `${MORNING_BRIEF_RUN_NONCE_PREFIX}${input.person.userId}:`, endsWith: MORNING_BRIEF_MANUAL_NONCE_SUFFIX },
      createdAt: { gte: new Date(input.now.getTime() - SAME_DAY_LOOKBACK_MS) },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, createdAt: true },
    take: 50,
  });
  return rows.find((row) => localClock(row.createdAt, input.timezone)?.date === input.date) ?? null;
}

export type ManualMorningBriefResult =
  | { ok: true; runId: string; created: boolean }
  | { ok: false; code: "off" | "no_timezone" | "not_owner" | "paused" | "nothing" | "same_day" | "unreadable" | "engine" };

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
  const day = { person, routineId: routine.id, timezone, date: clock.date, now };
  const replay = async () => {
    const existing = await manualRunOfDay(prisma, day);
    return existing ? ({ ok: true, runId: existing.id, created: false } as const) : null;
  };
  try {
    return await prisma.$transaction(async (tx): Promise<ManualMorningBriefResult> => {
      await lockPerson(tx, person.userId);
      const outcome = await withBriefRecord<ManualMorningBriefResult>(tx, { ...person, botId: routine.botId }, async (current) => {
        // A repeat press of today (zone in force) returns today's run.
        const existing = await manualRunOfDay(tx, day);
        if (existing) return { result: { ok: true, runId: existing.id, created: false } };
        if (!current?.enabled) return { result: { ok: false, code: "paused" } };
        const engine = await tx.bot.findFirst({ where: { id: routine.botId }, select: { agentEngine: true } });
        if (!morningBriefEngineAllowed(engine?.agentEngine)) return { result: { ok: false, code: "engine" } };
        const row = await tx.routine.findFirst({
          where: { id: routine.id, botId: routine.botId, spaceId: person.spaceId, userId: person.userId, active: true, createdByTokenName: MORNING_BRIEF_SOURCE, createdByTokenId: null },
          select: { modelProvider: true, modelId: true, thinkingLevel: true },
        });
        if (!row) return { result: { ok: false, code: "paused" } };
        const briefRunsAt = await personBriefRunsAtInTransaction(tx, person.userId, now);
        if (morningBriefSameDay({ timezone, date: clock.date, lastAt: validDate(current.lastAt), briefRunsAt })) {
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
            status: "queued", trigger: "routine", routineId: routine.id,
            clientNonce: morningBriefRunNonce(person.userId, now, true), ...routineRunModelPin(row),
          },
          select: { id: true },
        });
        return {
          next: withAttempt(current, delivery, { date: clock.date, at: now, runId: run.id, fingerprint }),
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
  | {
      ok: false;
      reason: "off" | "not_admitted" | "routine_gone" | "paused" | "engine" | "no_timezone" | "not_owner" | "outside_window" | "same_day" | "nothing" | "unchanged";
    };

/**
 * Checked when a brief's turn is about to call the model (first start, after a usage-limit wait,
 * after its PC came back, any trigger): it reaches the model only while both switches are on, the
 * run is the attempt the brief admitted (its own nonce and the record's attempt), its routine still
 * exists unchanged and is on, its Mico's engine enforces the output ceiling, the person still owns
 * the Space and has the routine's time zone, the run was made on today's local date (zone in force)
 * and is the person's first brief run of that date in any Space, the turn is still in its morning
 * window (one asked for: within the window's length), and something needs the person. A scheduled
 * brief whose list is again exactly the last delivered one (an item was resolved meanwhile) ends
 * quiet too; one the person asked for is told anyway, as at its admission. Otherwise the turn ends
 * quiet with no model. The list it gets is read now, and the record's attempt keeps its fingerprint.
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
  const manual = isManualMorningBriefRun(run);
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
    select: { micoPreferences: true, agentEngine: true },
  });
  const parsed = bot ? parsePreferences(bot.micoPreferences) : null;
  const setting = parsed?.success ? parsed.data.morningBrief : undefined;
  if (!setting?.enabled) return { ok: false, reason: "paused" };
  if (setting.attemptRunId !== run.id) return { ok: false, reason: "not_admitted" };
  if (!morningBriefEngineAllowed(bot?.agentEngine)) return { ok: false, reason: "engine" };
  const timezone = await morningBriefTimeZone(prisma, run.userId);
  if (!timezone || (!manual && timezone !== routine.timezone)) return { ok: false, reason: "no_timezone" };
  if (!(await isSpaceOwner(prisma, person))) return { ok: false, reason: "not_owner" };
  if (!morningBriefTurnInWindow({ manual, createdAt: run.createdAt, now, timezone, hour: setting.hour, days: setting.days })) {
    return { ok: false, reason: "outside_window" };
  }
  // One a day per person: the run must be the first of its local day among their briefs in every Space.
  const others = await runAsSystem(BRIEF_RUNS_REASON, () =>
    prisma.run.findMany({ where: briefRunsWhere(run.userId, now), select: { id: true, createdAt: true }, take: 50 }));
  if (!morningBriefFirstOfDay(run, others, timezone)) return { ok: false, reason: "same_day" };
  const view = await needsYouView(prisma, person, now);
  if (view.items.length === 0) return { ok: false, reason: "nothing" };
  const fingerprint = morningBriefFingerprint(view.items);
  if (!manual) {
    // The list may have gone back to the one already told since admission: no new model turn for it.
    const delivery = await deliveryOf(prisma, setting);
    if (delivery?.fingerprint === fingerprint) return { ok: false, reason: "unchanged" };
  }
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
