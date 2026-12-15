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
  MORNING_BRIEF_CLAIM_TTL_MS,
  MORNING_BRIEF_PROMPT,
  MORNING_BRIEF_ROUTINE_NAME,
  MORNING_BRIEF_SOURCE,
  morningBriefContentGate,
  morningBriefCron,
  morningBriefEnabled,
  morningBriefFingerprint,
  morningBriefIdle,
  morningBriefJitterMinute,
  morningBriefNote,
  morningBriefScheduleGate,
  nextCronDate,
  ROUTINE_TEST_NONCE_PREFIX,
  type MorningBriefSkip,
} from "@mycellios/core";
import { Prisma, type PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { needsYouView } from "./needs-you-state.js";
import { ownerStartedTurns } from "./proactive-look.js";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

/**
 * The person's morning brief (specs/proactive-micos, phase 3). One managed routine per person and
 * Space, recognised by MORNING_BRIEF_SOURCE in its provenance, runs in the main chat of the Mico
 * the person picked. Its settings live in that Mico's preferences (`morningBrief`), written only
 * here under the Mico's row lock (and a per-person-and-Space lock for changes), never by the
 * generic settings update, a tool or a model. Preferences the server cannot read are never rewritten.
 */

type Person = { spaceId: string; userId: string };
type BotScope = Person & { botId: string };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Env = Record<string, string | undefined>;

const DEFAULT_DAYS: MorningBriefDays = "weekdays";

function parsePreferences(value: unknown) {
  return value == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(value);
}

/** The person's saved time zone when it is a valid IANA zone; null otherwise (no guess, no UTC). */
export async function morningBriefTimeZone(prisma: PrismaClient, userId: string): Promise<string | null> {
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

function lockPerson(tx: Tx, scope: Person) {
  return tx.$queryRaw(Prisma.sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${`morning-brief:${scope.spaceId}:${scope.userId}`}, 0))::text AS "lock"`);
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
  return db.routine.findMany({
    where: { spaceId: scope.spaceId, userId: scope.userId, createdByTokenName: MORNING_BRIEF_SOURCE },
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
  | { action: "create"; setting: MorningBriefSetting; botId: string }
  | { action: "update"; setting: MorningBriefSetting; routineId: string; enabledChanged: boolean };

/**
 * The person's own change to their morning brief: turn it on or off, pick the local hour, the days
 * or the Mico that sends it. The only way the brief is made or turned back on: no routine, tool or
 * model reaches it. Changing the Mico moves the brief (the old routine and record go). Turning it on
 * needs a time zone saved in the person's profile. Two simultaneous changes take turns on a lock per
 * person and Space; a race that still made two routines keeps only the newest.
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

  let movedFrom: string | null = null;
  const decided = await prisma.$transaction(async (tx): Promise<Decision | "missing" | "unreadable"> => {
    await lockPerson(tx, scope);
    const routine = (await briefRoutines(tx, scope))[0] ?? null;
    const botId = patch.botId ?? routine?.botId;
    // Nothing exists yet and the brief is not being turned on: the screen keeps the choice until then.
    if (!botId || (!routine && patch.enabled !== true)) return { action: "none" };
    const moving = routine && routine.botId !== botId ? routine : null;
    let carried: MorningBriefSetting | null = null;
    if (moving) {
      // Moving to another Mico carries the hour and days; read first, change nothing yet.
      const old = await withBriefRecord(tx, { ...scope, botId: moving.botId }, (current) => ({ result: current }));
      if (typeof old === "object") carried = old.result;
    }
    const target = routine && routine.botId === botId ? routine : null;
    const outcome = await withBriefRecord<Decision>(tx, { ...scope, botId }, (current) => {
      const base = current ?? carried;
      const setting: MorningBriefSetting = {
        enabled: base?.enabled ?? false,
        hour: base?.hour ?? MORNING_BRIEF_DEFAULT_HOUR,
        days: base?.days ?? DEFAULT_DAYS,
        ...(base?.since ? { since: base.since } : {}),
        ...(base?.lastDate ? { lastDate: base.lastDate } : {}),
        ...(base?.lastFingerprint ? { lastFingerprint: base.lastFingerprint } : {}),
        ...(base?.lastAt ? { lastAt: base.lastAt } : {}),
      };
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
        const claimed = { ...setting, creatingAt: now.toISOString() };
        return { next: claimed, result: { action: "create", setting, botId } };
      }
      return {
        next: { ...setting, ...(current?.creatingAt ? { creatingAt: current.creatingAt } : {}) },
        result: { action: "update", setting, routineId: target.id, enabledChanged: patch.enabled !== undefined },
      };
    });
    if (outcome === "missing" || outcome === "unreadable") {
      // Nothing changes: a moved routine is not deleted either.
      throw new BriefAbort(outcome);
    }
    if (moving && outcome.result.action !== "busy") {
      // The old routine and its record go (an unreadable record stays as it is; it no longer counts).
      await withBriefRecord(tx, { ...scope, botId: moving.botId }, () => ({ next: null, result: null }));
      await tx.routine.deleteMany({ where: { id: moving.id, spaceId: scope.spaceId, userId: scope.userId } });
      movedFrom = moving.id;
    }
    return outcome.result;
  }).catch((error: unknown) => {
    if (error instanceof BriefAbort) return error.code;
    throw error;
  });
  if (decided === "missing") return { ok: false, code: "not_found" };
  if (decided === "unreadable") return { ok: false, code: "unreadable" };
  if (movedFrom) await deps.jobs.cancel(routineJobKey(movedFrom)).catch(() => undefined);
  if (decided.action === "none") return { ok: true };
  if (decided.action === "busy") return { ok: false, code: "busy" };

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
  const release = (final: (setting: MorningBriefSetting) => MorningBriefSetting) =>
    prisma
      .$transaction((tx) =>
        withBriefRecord(tx, botScope, (current) => {
          if (!current) return { result: null };
          const { creatingAt: _claim, ...rest } = current;
          return { next: final(rest), result: null };
        }),
      )
      .catch(() => undefined);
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
            timezone: timezone ?? "UTC",
            schedule: { cron },
            provenance: { createdByTokenName: MORNING_BRIEF_SOURCE },
          }),
        )
        .catch((error: unknown) => ({ error: error instanceof Error ? error.name : "failed" }))
    : { error: "This Mico has no main chat." };
  if ("error" in created) {
    // Nothing usable was made: the brief stays off and the claim is released so the person can retry.
    await prisma.routine
      .deleteMany({
        where: {
          spaceId: scope.spaceId,
          botId: decided.botId,
          createdByTokenName: MORNING_BRIEF_SOURCE,
          active: false,
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      })
      .catch(() => undefined);
    await release((setting) => ({ ...setting, enabled: false }));
    getLogger().warn("morning_brief.not_created", { reason: String(created.error).slice(0, 200) });
    return { ok: false, code: "failed", message: String(created.error).slice(0, 200) };
  }
  if (!decided.setting.enabled) {
    // Moved while off: the routine exists on the new Mico but does not run.
    await prisma.routine.updateMany({ where: { id: created.routineId }, data: { active: false, nextRunAt: null } });
    await deps.jobs.cancel(routineJobKey(created.routineId));
  }
  await release((setting) => setting);
  await keepNewestBriefRoutine(deps, scope);
  return { ok: true };
}

class BriefAbort extends Error {
  constructor(readonly code: "missing" | "unreadable") {
    super(code);
  }
}

/** Two changes at once on two Micos may each make a routine: only the newest stays. */
async function keepNewestBriefRoutine(deps: ScheduleToolDeps, scope: Person): Promise<void> {
  const removed = await deps.prisma.$transaction(async (tx) => {
    await lockPerson(tx, scope);
    const [, ...extra] = await briefRoutines(tx, scope);
    if (extra.length) await tx.routine.deleteMany({ where: { id: { in: extra.map((row) => row.id) }, spaceId: scope.spaceId, userId: scope.userId } });
    return extra.map((row) => row.id);
  });
  for (const id of removed) await deps.jobs.cancel(routineJobKey(id)).catch(() => undefined);
}

export type MorningBriefGate =
  | { run: true }
  | { run: false; reason: MorningBriefSkip; realignTimezone?: string };

/**
 * Whether a scheduled brief may start now, without any model turn: the switches, the person's
 * setting, their time zone, the local day and hour, one brief per local day, two weeks of
 * inactivity (quiet until their next action, nothing written), the owner's role, and then the
 * merged list itself: empty, or exactly the list of the last brief that completed, means quiet.
 * When it may start, the local day and the list's fingerprint are written to the record under the
 * Mico's row lock first, so a second wake-up the same day never starts another one.
 */
export async function evaluateMorningBrief(
  prisma: PrismaClient,
  routine: { id: string; spaceId: string; userId: string; botId: string; timezone: string },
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
  const [timezone, lastActivityAt] = await Promise.all([morningBriefTimeZone(prisma, routine.userId), lastOwnerActivity(prisma, person)]);
  const schedule = morningBriefScheduleGate({
    switchOn,
    enabled: setting.enabled,
    timezone,
    routineTimezone: routine.timezone,
    hour: setting.hour,
    days: setting.days,
    lastDate: setting.lastDate ?? null,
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
  const view = await needsYouView(prisma, person, now);
  const fingerprint = morningBriefFingerprint(view.items);
  const lastAt = validDate(setting.lastAt);
  const lastCompleted = setting.lastFingerprint && lastAt
    ? (await prisma.run.findMany({
        where: { routineId: routine.id, status: "completed", createdAt: { gte: lastAt } },
        select: { clientNonce: true },
        take: 20,
      })).some((row) => !(row.clientNonce ?? "").startsWith(ROUTINE_TEST_NONCE_PREFIX))
    : false;
  const content = morningBriefContentGate({
    itemCount: view.items.length,
    fingerprint,
    lastFingerprint: setting.lastFingerprint ?? null,
    lastCompleted,
  });
  if (!content.run) return content;
  const marked = await prisma.$transaction((tx) =>
    withBriefRecord(tx, { ...person, botId: routine.botId }, (current) => {
      if (!current?.enabled) return { result: "paused" as const };
      if (current.lastDate === schedule.clock.date) return { result: "same_day" as const };
      return {
        next: { ...current, lastDate: schedule.clock.date, lastFingerprint: fingerprint, lastAt: now.toISOString() },
        result: "run" as const,
      };
    }),
  );
  if (typeof marked !== "object") return { run: false, reason: "paused" };
  return marked.result === "run" ? { run: true } : { run: false, reason: marked.result };
}

/**
 * The brief's data for its turn, read when the turn starts (any trigger): the person's merged list
 * as they see it (held-back and done items left out), at most 12 items, escaped. Only the Space's
 * owner gets a list; otherwise, or with a switch off, the turn is told it is unavailable and stays quiet.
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
