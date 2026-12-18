import type { ConnectorProvider, JobPublisher } from "@mycellios/adapter-kit";
import { routineJobKey, routineWakeupJob } from "@mycellios/adapter-kit";
import type { RoutineRunInChoice } from "@mycellios/contracts";
import { RoutineRunInChoiceSchema, RoutineWatchSchema, TimeZoneSchema } from "@mycellios/contracts";
import {
  cronFromPreset,
  formatCron,
  isOneShotRoutineCron,
  managedRoutineSource,
  isOneShotRoutineCrons,
  nextCronDate,
  nextCronDateAcross,
  ONCE_ROUTINE_CRON,
  unevenInterval,
  wallClock,
  zonedDateTime,
} from "@mycellios/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@mycellios/db";
import {
  archiveRoutineThreadInTransaction,
  findRoutineOwnThread,
  followRoutineRenameInTransaction,
  routineRunIn,
  withTransactionRetry,
} from "@mycellios/db";

import { localDateTime } from "./current-time.js";
import { validateRoutineWatch } from "./routine-watch.js";

export { isOneShotRoutineCron, ONCE_ROUTINE_CRON };

export const SCHEDULE_TOOL_NAMES = new Set([
  "schedule_create",
  "schedule_list",
  "schedule_update",
  "schedule_cancel",
]);

/**
 * A routine run may list or cancel routines and pause its own routine (schedule_update, checked
 * in the executor), but not write new unattended work.
 */
const ROUTINE_RUN_HIDDEN_TOOLS = new Set(["schedule_create"]);

/** Only a routine's own run can mark itself failed. */
const ROUTINE_ONLY_TOOLS = new Set(["routine_report_failure"]);

export function filterBuiltinToolsForRun<T extends { name: string }>(
  tools: T[],
  runTrigger: string,
): T[] {
  if (runTrigger === "routine") return tools.filter((tool) => !ROUTINE_RUN_HIDDEN_TOOLS.has(tool.name));
  if (runTrigger === "webhook") return tools;
  return tools.filter((tool) => !ROUTINE_ONLY_TOOLS.has(tool.name));
}

/** In a scheduled routine run schedule_update only pauses that routine itself. */
export const ROUTINE_RUN_SCHEDULE_UPDATE_ERROR =
  "In a routine run, schedule_update can only pause this routine: give its routineId and active false, nothing else.";

export function routineRunMayUpdateSchedule(
  ownRoutineId: string | null | undefined,
  args: Record<string, unknown>,
): boolean {
  if (!ownRoutineId || String(args.routineId ?? "").trim() !== ownRoutineId || args.active !== false)
    return false;
  return Object.entries(args).every(
    ([key, value]) => key === "routineId" || key === "active" || !isScheduleValueProvided(value),
  );
}

/** Keep cross-bot messaging thread-specific while exposing schedules in DMs and groups. */
export function filterBuiltinToolsForThread<T extends { name: string }>(
  tools: T[],
  groupId: string | null | undefined,
): T[] {
  return tools.filter(
    (tool) =>
      // In a group the room is the shared surface: hand the stage to a member
      // rather than starting a private thread off to one side.
      !groupId || (tool.name !== "message_bot" && tool.name !== "send_to_group"),
  );
}

type ScheduleUnit = "minutes" | "hours" | "days" | "seconds";

export type ResolvedSchedule =
  | { ok: true; cron: string; nextRunAt: Date; oneShot: boolean }
  | { ok: false; error: string };

/**
 * Providers sometimes serialize omitted optional tool fields as null or an empty
 * string. Treat those values as absent, while preserving numeric zero so the
 * normal validation can reject an invalid zero interval/delay with a useful
 * error instead of reporting two schedule modes at once.
 */
export function isScheduleValueProvided(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return typeof value !== "string" || value.trim().length > 0;
}

export function compactScheduleInput(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => isScheduleValueProvided(value)),
  );
}

export function resolveScheduleTiming(
  input: {
    cron?: unknown;
    every?: unknown;
    unit?: unknown;
    runAt?: unknown;
    delayMinutes?: unknown;
    delaySeconds?: unknown;
    startAt?: unknown;
  },
  timezone = "UTC",
): ResolvedSchedule {
  const hasRepeat =
    isScheduleValueProvided(input.cron) ||
    isScheduleValueProvided(input.every) ||
    isScheduleValueProvided(input.unit);
  const hasOneShot =
    isScheduleValueProvided(input.runAt) ||
    isScheduleValueProvided(input.delayMinutes) ||
    isScheduleValueProvided(input.delaySeconds);
  if (hasRepeat && hasOneShot) {
    return {
      ok: false,
      error: "Provide either a repeating schedule or a one-shot time, not both.",
    };
  }
  if (!hasRepeat && !hasOneShot) {
    return {
      ok: false,
      error:
        "Provide cron, every/unit for repeating schedules, or runAt/delayMinutes/delaySeconds for one-shot.",
    };
  }
  const hasCron = isScheduleValueProvided(input.cron);
  const hasInterval = isScheduleValueProvided(input.every) || isScheduleValueProvided(input.unit);
  if (hasCron && hasInterval) {
    return {
      ok: false,
      error: "Provide exactly one timing method: cron, or every and unit, not both.",
    };
  }

  if (hasOneShot && isScheduleValueProvided(input.startAt)) {
    return { ok: false, error: "startAt is only for repeating schedules." };
  }

  if (hasOneShot) {
    const oneShotFields = [input.runAt, input.delayMinutes, input.delaySeconds].filter(
      isScheduleValueProvided,
    );
    if (oneShotFields.length !== 1) {
      return {
        ok: false,
        error:
          "Provide exactly one of runAt, delayMinutes, or delaySeconds for a one-shot schedule.",
      };
    }
    let nextRunAt: Date;
    if (isScheduleValueProvided(input.delaySeconds)) {
      const delaySeconds = Number(input.delaySeconds);
      if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
        return { ok: false, error: "delaySeconds must be a non-negative number." };
      }
      nextRunAt = new Date(Date.now() + delaySeconds * 1_000);
    } else if (isScheduleValueProvided(input.delayMinutes)) {
      const delayMinutes = Number(input.delayMinutes);
      if (!Number.isFinite(delayMinutes) || delayMinutes < 0) {
        return { ok: false, error: "delayMinutes must be a non-negative number." };
      }
      nextRunAt = new Date(Date.now() + delayMinutes * 60_000);
    } else {
      const parsed = zonedDateTime(String(input.runAt), timezone);
      if (!parsed) return { ok: false, error: "runAt must be a valid ISO datetime." };
      nextRunAt = parsed;
    }
    if (nextRunAt.getTime() <= Date.now()) {
      return { ok: false, error: `One-shot schedules must run in the future. ${nowIn(timezone)}` };
    }
    return { ok: true, cron: ONCE_ROUTINE_CRON, nextRunAt, oneShot: true };
  }

  // The first run is the first occurrence at or after startAt.
  let from = new Date();
  if (isScheduleValueProvided(input.startAt)) {
    const startAt = zonedDateTime(String(input.startAt), timezone);
    if (!startAt) return { ok: false, error: "startAt must be an ISO date or datetime." };
    if (startAt.getTime() < Date.now()) {
      return {
        ok: false,
        error: `startAt is in the past; omit it to start now. ${nowIn(timezone)}`,
      };
    }
    from = new Date(startAt.getTime() - 1);
  }

  if (hasCron) {
    const cron = String(input.cron).trim();
    if (!cron) return { ok: false, error: "cron must be a non-empty 5-field cron expression." };
    if (isOneShotRoutineCron(cron)) {
      return {
        ok: false,
        error: "Use runAt, delayMinutes, or delaySeconds for one-shot schedules.",
      };
    }
    const intervalError = validateRepeatingCron(cron);
    if (intervalError) return { ok: false, error: intervalError };
    try {
      const nextRunAt = nextCronDate(cron, from, timezone);
      return { ok: true, cron, nextRunAt, oneShot: false };
    } catch {
      return { ok: false, error: "cron must be a valid 5-field cron expression." };
    }
  }

  const every = Number(input.every);
  const unit = String(input.unit ?? "") as ScheduleUnit;
  if (!Number.isFinite(every) || every <= 0 || !Number.isInteger(every)) {
    return { ok: false, error: "every must be a positive whole number." };
  }
  if (unit === "seconds") {
    return { ok: false, error: "minimum interval is 1 minute" };
  }
  if (!["minutes", "hours", "days"].includes(unit)) {
    return { ok: false, error: 'unit must be "minutes", "hours", or "days".' };
  }
  if (unit === "minutes" && every < 1) {
    return { ok: false, error: "minimum interval is 1 minute" };
  }
  const cron = cronFromPreset({ freq: "Interval", n: every, unit });
  const intervalError = validateRepeatingCron(cron);
  if (intervalError) return { ok: false, error: intervalError };
  try {
    const nextRunAt = nextCronDate(cron, from, timezone);
    return { ok: true, cron, nextRunAt, oneShot: false };
  } catch {
    return { ok: false, error: "every/unit produced an invalid cron expression." };
  }
}

function nowIn(timezone: string): string {
  const now = new Date();
  return `It is now ${localDateTime(now, timezone) ?? now.toISOString()} in ${timezone}.`;
}

/** The stored timing as the bot should report it: in the routine's timezone, with the next run. */
export function describeRoutineTiming(row: {
  crons: string[];
  timezone: string;
  nextRunAt: Date | null;
}) {
  return {
    timezone: row.timezone,
    ...(row.crons.length ? { schedule: row.crons.map(formatCron).join("; ") } : {}),
    nextRun: row.nextRunAt
      ? (localDateTime(row.nextRunAt, row.timezone) ?? row.nextRunAt.toISOString())
      : null,
  };
}

function validateRepeatingCron(cron: string): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "cron must be a 5-field cron expression.";
  const minuteExpr = parts[0] ?? "*";
  const step = /^\*\/(\d+)$/.exec(minuteExpr);
  if (step) {
    const n = Number(step[1]);
    if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
      return "minimum interval is 1 minute";
    }
  }
  return null;
}

export interface ScheduleToolDeps {
  connector?: ConnectorProvider;
  prisma: PrismaClient;
  events: ThreadEvents;
  jobs: JobPublisher;
}

/** The user's saved timezone, so "every morning at 9" means their 9, not UTC's. */
export async function userTimeZone(prisma: PrismaClient, userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const timezone = user?.timezone;
  return timezone && TimeZoneSchema.safeParse(timezone).success ? timezone : "UTC";
}

/** Who created a routine through the routine API (specs/mico-routine-api); stored with the row. */
export interface RoutineProvenance {
  createdByTokenId: string;
  createdByTokenName: string;
  scriptVersion: number;
  scriptDigest: string;
}

export const RUN_IN_GROUP_ERROR = "A routine created in a group runs in that group; leave runIn out.";

/** The run place a tool call asked for: absent, "thread" or "chat"; anything else is an error. */
export function runInFromTool(value: unknown): { runIn?: RoutineRunInChoice } | { error: string } {
  if (!isScheduleValueProvided(value)) return {};
  const parsed = RoutineRunInChoiceSchema.safeParse(value);
  return parsed.success ? { runIn: parsed.data } : { error: 'runIn must be "thread" or "chat".' };
}

/** The Mico's main chat, where a routine runs when asked to (runIn "chat"). */
async function mainChatThreadId(
  prisma: PrismaClient,
  scope: { spaceId: string; userId: string; botId: string },
): Promise<string | null> {
  const main = await prisma.thread.findFirst({
    where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId },
    select: { id: true },
  });
  return main?.id ?? null;
}

/**
 * The shortest gap, in minutes, between the next occurrences of a repeating timing, or null for a
 * one-time schedule. The routine API uses it to enforce the owner's minimum interval.
 */
export function minimumRepeatMinutes(
  schedule: Record<string, unknown>,
  timezone: string,
): { ok: true; minutes: number | null } | { ok: false; error: string } {
  const resolved = resolveScheduleTiming(schedule, timezone);
  if (!resolved.ok) return resolved;
  if (resolved.oneShot) return { ok: true, minutes: null };
  let previous = resolved.nextRunAt;
  let smallest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < 8; index += 1) {
    const next = nextCronDate(resolved.cron, previous, timezone);
    smallest = Math.min(smallest, (next.getTime() - previous.getTime()) / 60_000);
    previous = next;
  }
  return { ok: true, minutes: smallest };
}

/** Each routine is an unattended model run, so a looping bot must not stack them. */
export const MAX_ACTIVE_ROUTINES_PER_BOT = 50;

type RoutineLimitScope = {
  spaceId: string;
  botId: string;
  /** Made in a group: a same-name match is looked for only in that group's thread. */
  grouped: boolean;
  threadId: string | null;
  name: string;
};

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

/**
 * The one lock order of every transaction that writes a Mico's routines or the runs of its managed
 * routines (creation by any tool, API or managed setup, the evening check's claim and Run now):
 *
 *   1. the chat thread the new row points at, FOR KEY SHARE (the lock its foreign key takes anyway),
 *      taken first because publication (finalizeRun) and every other chat write lock that thread
 *      FOR UPDATE first and the Mico's row last (it touches `bots.updatedAt` at the end);
 *   2. the Mico's row, FOR UPDATE: two creators of one Mico take turns, so the count of active
 *      routines and the insert are one step and MAX_ACTIVE_ROUTINES_PER_BOT holds for all of them;
 *   3. its routine rows.
 *
 * Taking the Mico first and reaching the thread through the insert's foreign key deadlocked against a
 * publication in that chat (40P01). Nothing else is locked (no Needs-you lock) and nothing outside
 * the database is awaited inside; wake-ups and thread events are sent after the commit. The morning
 * brief, off by default, still takes the person's lock and then the Mico's row before its insert.
 */
export async function lockRoutineWriters(tx: Tx, target: { threadId: string | null; botId: string }) {
  if (target.threadId) await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR KEY SHARE`;
  await tx.$queryRaw`SELECT id FROM bots WHERE id = ${target.botId} FOR UPDATE`;
}

/** Why this routine may not be added now (an active one of the same name, or the limit), if so. */
async function routineLimitRefusal(
  db: Pick<PrismaClient, "routine">,
  scope: RoutineLimitScope,
): Promise<string | null> {
  const active = await db.routine.findMany({
    where: { spaceId: scope.spaceId, botId: scope.botId, active: true },
    select: { id: true, name: true, threadId: true, thread: { select: { groupId: true } } },
  });
  // schedule_update in a group reaches only that thread's routines, so a group matches its own;
  // elsewhere it reaches every routine outside a group, wherever it runs.
  const sameName = active.find(
    (row) =>
      (scope.grouped ? row.threadId === scope.threadId : !row.thread?.groupId) &&
      row.name.trim().toLowerCase() === scope.name.toLowerCase(),
  );
  if (sameName) {
    return `An active routine named "${sameName.name}" already exists (${sameName.id}). Update or cancel it instead.`;
  }
  if (active.length >= MAX_ACTIVE_ROUTINES_PER_BOT) {
    return `This bot already has ${MAX_ACTIVE_ROUTINES_PER_BOT} active routines. Cancel one before adding another.`;
  }
  return null;
}

/**
 * Inserts the routine for every creator: the limit and the name are checked again and the row
 * inserted in one transaction under lockRoutineWriters (its thread, then the Mico's row), so two
 * creations at the same moment (a tool, the API, the pending review, the evening check) take turns
 * and never pass MAX_ACTIVE_ROUTINES_PER_BOT. Database only, retried on a serialization failure or
 * deadlock; the caller enqueues the wake-up and announces the routine after it returns.
 */
async function insertWithinRoutineLimit(
  prisma: PrismaClient,
  scope: RoutineLimitScope,
  data: Prisma.RoutineUncheckedCreateInput,
): Promise<{ row: Awaited<ReturnType<PrismaClient["routine"]["create"]>> } | { error: string }> {
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    await lockRoutineWriters(tx, { threadId: scope.threadId, botId: scope.botId });
    const refused = await routineLimitRefusal(tx, scope);
    if (refused) return { error: refused };
    return { row: await tx.routine.create({ data }) };
  }));
}

/** The owner's refusal when a new active routine would pass MAX_ACTIVE_ROUTINES_PER_BOT. */
export const OWNER_ROUTINE_LIMIT_MESSAGE =
  `This Mico already has ${MAX_ACTIVE_ROUTINES_PER_BOT} active routines. Pause or delete one before adding another.`;

/**
 * The owner's own creation in the app, under the same locks and limit as every other creator
 * (lockRoutineWriters: the chat the row points at, then the Mico's row, then its routine rows): the
 * active routines are counted and the row inserted in one transaction, so it can never be the 51st
 * after a managed setup (the evening check, the pending review) or a tool took the last slot at the
 * same moment. Only an active new row is refused; a paused one takes no slot. Its name is free, as
 * before. Database only, retried on a serialization failure or deadlock.
 */
export async function insertOwnerRoutineWithinLimit<T>(
  prisma: PrismaClient,
  target: { spaceId: string; botId: string; threadId: string | null; active: boolean },
  insert: (tx: Tx) => Promise<T>,
): Promise<{ row: T } | { error: string }> {
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    await lockRoutineWriters(tx, { threadId: target.threadId, botId: target.botId });
    if (target.active) {
      const active = await tx.routine.count({ where: { spaceId: target.spaceId, botId: target.botId, active: true } });
      if (active >= MAX_ACTIVE_ROUTINES_PER_BOT) return { error: OWNER_ROUTINE_LIMIT_MESSAGE };
    }
    return { row: await insert(tx) };
  }));
}

/**
 * Persist and enqueue a bot routine. It runs in its own conversation unless the main chat is
 * asked for; one created in a group runs in that group, and an explicit target keeps its thread.
 */
export async function createScheduleFromTool(
  deps: ScheduleToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    /** The conversation the call came from; the creation is announced there. */
    threadId: string;
    /** That conversation is a group. */
    inGroup?: boolean;
    runIn?: RoutineRunInChoice;
    target?: { botId: string; threadId: string };
    name: string;
    prompt: string;
    timezone?: string;
    schedule: Record<string, unknown>;
    /** Set only by the routine API, so the row is marked as created by a token from the start. */
    provenance?: Partial<RoutineProvenance>;
  },
) {
  const routineBotId = input.target?.botId ?? input.botId;
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (!name) return { error: "name is required." };
  if (!prompt) return { error: "prompt is required." };
  if (input.inGroup && input.runIn !== undefined) return { error: RUN_IN_GROUP_ERROR };
  // Null: the first run creates the routine's own conversation.
  let ownThreadId: string | null = input.inGroup ? input.threadId : null;
  if (input.runIn === "chat") {
    ownThreadId = await mainChatThreadId(deps.prisma, input);
    if (!ownThreadId) return { error: "This Mico has no main chat." };
  }
  const routineThreadId = input.target?.threadId ?? ownThreadId;
  const grouped = !input.target && input.inGroup;

  const limit = { spaceId: input.spaceId, botId: routineBotId, grouped: Boolean(grouped), threadId: routineThreadId, name };
  const refused = await routineLimitRefusal(deps.prisma, limit);
  if (refused) return { error: refused };

  const parsedTimezone = TimeZoneSchema.safeParse(
    input.timezone ?? (await userTimeZone(deps.prisma, input.userId)),
  );
  if (!parsedTimezone.success) {
    return { error: parsedTimezone.error.issues.map((issue) => issue.message).join("; ") };
  }
  const timezone = parsedTimezone.data;
  if (input.schedule.watch !== undefined) {
    return createWatchFromTool(deps, { ...input, routineThreadId: ownThreadId, name, prompt, timezone, limit });
  }
  const resolved = resolveScheduleTiming(input.schedule, timezone);
  if (!resolved.ok) return { error: resolved.error };

  const inserted = await insertWithinRoutineLimit(deps.prisma, limit, {
    spaceId: input.spaceId,
    botId: routineBotId,
    userId: input.userId,
    threadId: routineThreadId,
    name,
    prompt,
    crons: [resolved.cron],
    timezone,
    notify: true,
    active: true,
    nextRunAt: resolved.nextRunAt,
    ...input.provenance,
  });
  if ("error" in inserted) return { error: inserted.error };
  const row = inserted.row;

  try {
    await deps.jobs.enqueue(routineWakeupJob(row.id, resolved.nextRunAt));
  } catch {
    try {
      await deps.prisma.routine.delete({ where: { id: row.id } });
    } catch {
      // Do not soft-return while the row may still be active.
      await deps.prisma.routine.update({
        where: { id: row.id },
        data: { active: false, nextRunAt: null },
      });
    }
    return { error: "Could not schedule the reminder. Try again." };
  }

  try {
    await deps.events.append({
      spaceId: input.spaceId,
      threadId: routineThreadId ?? input.threadId,
      botId: routineBotId,
      type: "routine.created",
      payload: { name: row.name },
    });
  } catch {
    // Match routines.create: the reminder is live even if the thread signal fails.
  }

  return {
    ok: true as const,
    routineId: row.id,
    name: row.name,
    cron: row.crons[0],
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    oneShot: resolved.oneShot,
    ...describeRoutineTiming(row),
  };
}

/** A routine that runs when something changes, from `schedule_create` with `watch`. */
async function createWatchFromTool(
  deps: ScheduleToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    threadId: string;
    /** Null: its own conversation, created by its first run. */
    routineThreadId: string | null;
    name: string;
    prompt: string;
    timezone: string;
    schedule: Record<string, unknown>;
    provenance?: Partial<RoutineProvenance>;
    /** The limit createScheduleFromTool checked; checked again with the insert, under the locks. */
    limit: RoutineLimitScope;
  },
) {
  const others = Object.keys(input.schedule).filter((key) => key !== "watch");
  if (others.length) {
    return { error: "A watch checks on its own interval; do not combine it with a schedule." };
  }
  // Some models send the object as JSON text; take it either way.
  let raw = input.schedule.watch;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { error: 'watch must be an object like {"kind":"files","paths":["inbox/"]}.' };
    }
  }
  const parsed = RoutineWatchSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((issue) => issue.message).join("; ") };
  }
  try {
    // Match routine editing's owner/space boundary before creating unattended work.
    const bot = await deps.prisma.bot.findFirst({
      where: { id: input.botId, spaceId: input.spaceId, userId: input.userId, archivedAt: null },
      include: { computer: true },
    });
    if (!bot) return { error: "Bot not found." };
    await validateRoutineWatch(deps, parsed.data, input, bot.computer);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid change trigger." };
  }
  const nextRunAt = new Date(Date.now() + 2_000);
  const inserted = await insertWithinRoutineLimit(deps.prisma, input.limit, {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    threadId: input.routineThreadId,
    name: input.name,
    prompt: input.prompt,
    crons: [],
    timezone: input.timezone,
    notify: true,
    active: true,
    ...input.provenance,
    watch: parsed.data as Prisma.InputJsonValue,
    nextRunAt,
  });
  if ("error" in inserted) return { error: inserted.error };
  const row = inserted.row;
  try {
    await deps.jobs.enqueue(routineWakeupJob(row.id, nextRunAt));
  } catch {
    await deps.prisma.routine
      .update({ where: { id: row.id }, data: { active: false, nextRunAt: null } })
      .catch(() => undefined);
    return { error: "Could not start the watch. Try again." };
  }
  try {
    await deps.events.append({
      spaceId: input.spaceId,
      threadId: input.routineThreadId ?? input.threadId,
      botId: input.botId,
      type: "routine.created",
      payload: { name: row.name },
    });
  } catch {
    // The watch is live even if the thread signal fails.
  }
  return {
    ok: true as const,
    routineId: row.id,
    name: row.name,
    watch: parsed.data,
    note: `Takes a first reading now, then checks every ${parsed.data.everyMinutes} minutes and runs only when it changes.`,
  };
}

/** List bot routines, optionally restricted to the current group thread. */
export async function listSchedulesFromTool(
  deps: Pick<ScheduleToolDeps, "prisma">,
  input: { spaceId: string; botId: string; userId: string; threadId?: string },
) {
  const rows = await deps.prisma.routine.findMany({
    where: {
      spaceId: input.spaceId,
      botId: input.botId,
      userId: input.userId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  return {
    routines: rows.map((row) => ({
      routineId: row.id,
      name: row.name,
      prompt: row.prompt,
      crons: row.crons,
      active: row.active,
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      oneShot: isOneShotRoutineCrons(row.crons),
      triggers: {
        time: row.crons.length > 0,
        pollsForChanges: row.watch != null,
        webhook: row.webhookEnabled ? { eventType: row.webhookEventType ?? null } : null,
        github: row.githubEnabled === true,
        messaging: row.messageProvider ?? null,
      },
      ...describeRoutineTiming(row),
      ...(row.watch ? { watch: row.watch, lastCheck: row.watchState ?? null } : {}),
    })),
  };
}

const TIMING_FIELDS = ["cron", "every", "unit", "runAt", "delayMinutes", "delaySeconds"] as const;

/**
 * Edit one of this bot's routines in place: name, prompt, timing (with startAt), or active.
 * Scoped like cancel, so another bot's or another thread's routine reads as not found.
 */
const MANAGED_ROUTINE_ERROR = "This schedule is managed by the product; only the person changes it, in the Mico settings.";

export async function updateScheduleFromTool(
  deps: ScheduleToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    /** The thread the change is announced in. */
    threadId: string;
    /** In a group, only that thread's routines. */
    scopeThreadId?: string;
    routineId: string;
    name?: string;
    prompt?: string;
    active?: boolean;
    timezone?: string;
    /** Moves the routine's runs; never one in a group. */
    runIn?: RoutineRunInChoice;
    schedule: Record<string, unknown>;
    /** A run of this routine itself: pausing records it, so the pause is never silent. */
    ownRun?: { routineId: string; runId: string; startedAt: Date };
  },
) {
  const routineId = input.routineId.trim();
  if (!routineId) return { error: "routineId is required." };
  const name = input.name?.trim();
  const prompt = input.prompt?.trim();
  if (input.name !== undefined && !name) return { error: "name cannot be empty." };
  if (input.prompt !== undefined && !prompt) return { error: "prompt cannot be empty." };

  const scope = {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    ...(input.scopeThreadId ? { threadId: input.scopeThreadId } : {}),
  };
  const existing = await deps.prisma.routine.findFirst({
    where: { ...scope, id: routineId, bot: { archivedAt: null } },
  });
  if (!existing) return { error: "Schedule not found." };
  if (managedRoutineSource(existing)) return { error: MANAGED_ROUTINE_ERROR };

  let timezone = existing.timezone;
  if (input.timezone !== undefined) {
    const parsed = TimeZoneSchema.safeParse(input.timezone);
    if (!parsed.success) {
      return { error: parsed.error.issues.map((issue) => issue.message).join("; ") };
    }
    timezone = parsed.data;
  }
  // Moving to the main chat keeps the routine's own conversation; moving back reuses it.
  let threadId: string | null | undefined;
  if (input.runIn !== undefined) {
    if (input.scopeThreadId) return { error: RUN_IN_GROUP_ERROR };
    const current = existing.threadId
      ? await deps.prisma.thread.findFirst({
          where: { id: existing.threadId, spaceId: input.spaceId, userId: input.userId },
          select: { botId: true, groupId: true },
        })
      : null;
    const runIn = routineRunIn({ threadId: existing.threadId, thread: current });
    if (runIn === "group") return { error: RUN_IN_GROUP_ERROR };
    if (input.runIn === "chat" && runIn !== "chat") {
      threadId = await mainChatThreadId(deps.prisma, input);
      if (!threadId) return { error: "This Mico has no main chat." };
    } else if (input.runIn === "thread" && runIn !== "thread") {
      threadId = await findRoutineOwnThread(deps.prisma, existing);
    }
  }
  const hasTiming = TIMING_FIELDS.some((field) => isScheduleValueProvided(input.schedule[field]));
  const retime =
    hasTiming || isScheduleValueProvided(input.schedule.startAt) || timezone !== existing.timezone;
  if (
    !retime &&
    name === undefined &&
    prompt === undefined &&
    input.active === undefined &&
    threadId === undefined
  ) {
    return { error: "Nothing to update." };
  }
  if (retime && existing.watch != null) {
    return { error: "A watch checks on its own interval; cancel it and create a schedule." };
  }

  const active = input.active ?? existing.active;
  let crons = existing.crons;
  let nextRunAt = existing.nextRunAt;
  let carried: Date | undefined;
  const oneShot = isOneShotRoutineCrons(existing.crons);
  if (retime) {
    let timing = input.schedule;
    if (!hasTiming) {
      // startAt or a new timezone alone keeps the current repeat.
      if (existing.crons.length !== 1 || oneShot) {
        return {
          error: oneShot
            ? "Give runAt to move a one-time schedule."
            : "Give cron or every/unit along with startAt or timezone.",
        };
      }
      const cron = existing.crons[0] ?? "";
      timing = { ...input.schedule, cron };
      // A new timezone alone keeps the next run's local time, so a start set for later holds.
      // In a timezone behind, the first run is the first one from when it was due, so none is
      // skipped. An uneven step recurs from its last run: by its fixed gap, which no timezone
      // moves, or by local days, so it keeps its local time either way.
      const due = existing.nextRunAt;
      if (!isScheduleValueProvided(input.schedule.startAt) && due && due.getTime() > Date.now()) {
        const local = zonedDateTime(wallClock(due, existing.timezone), timezone);
        const step = unevenInterval(cron);
        if (step && step.unit !== "days") carried = due;
        else if (local && (step || local <= due)) {
          if (local.getTime() > Date.now()) carried = local;
        } else timing = { ...timing, startAt: due.toISOString() };
      }
    }
    const resolved = resolveScheduleTiming(timing, timezone);
    if (!resolved.ok) return { error: resolved.error };
    crons = [resolved.cron];
    nextRunAt = carried ?? resolved.nextRunAt;
  } else if (active && !(existing.active && existing.nextRunAt)) {
    // Resuming: a watch checks right away, a repeat picks its next occurrence from now.
    if (existing.watch != null) nextRunAt = new Date(Date.now() + 2_000);
    else if (oneShot) {
      if (!existing.nextRunAt || existing.nextRunAt.getTime() <= Date.now()) {
        return { error: "This one-time schedule has no time left; give a new runAt." };
      }
    } else nextRunAt = nextCronDateAcross(crons, new Date(), timezone);
  }
  if (!active) nextRunAt = null;
  const timingChanged =
    retime || active !== existing.active || nextRunAt?.getTime() !== existing.nextRunAt?.getTime();
  // A run of this routine that turns it off is named as the reason. Any other change of the
  // switch (the person, or the Mico asked from chat) clears that reason.
  const pausedByOwnRun =
    existing.active && !active && input.ownRun?.routineId === existing.id ? input.ownRun : undefined;
  const pausedBy =
    input.active === undefined
      ? {}
      : pausedByOwnRun
        ? { pausedByRunId: pausedByOwnRun.runId, pausedByRunAt: pausedByOwnRun.startedAt }
        : { pausedByRunId: null, pausedByRunAt: null };

  // The scope is part of the write, so the routine cannot change hands between the read and it.
  // A name or prompt edit writes only those fields, so a run claimed meanwhile keeps its advance;
  // a timing edit applies only if no run advanced the routine since the read.
  const { count } = await deps.prisma.routine.updateMany({
    where: {
      ...scope,
      id: existing.id,
      bot: { archivedAt: null },
      ...(timingChanged ? { active: existing.active, nextRunAt: existing.nextRunAt } : {}),
    },
    data: {
      ...(name === undefined ? {} : { name }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(timingChanged ? { crons, timezone, active, nextRunAt } : {}),
      ...(threadId === undefined ? {} : { threadId }),
      ...pausedBy,
    },
  });
  if (count === 0) {
    return {
      error: timingChanged
        ? "The schedule changed while saving. Call schedule_list and try again."
        : "Schedule not found.",
    };
  }

  if (timingChanged) {
    if (active && nextRunAt) await deps.jobs.enqueue(routineWakeupJob(existing.id, nextRunAt));
    else if (existing.active) await deps.jobs.cancel(routineJobKey(existing.id));
  }
  // Its own conversation follows the new name unless the person renamed it, also when the
  // routine comes back to it.
  if ((name !== undefined && name !== existing.name) || (threadId && input.runIn === "thread")) {
    await followRoutineRenameInTransaction(deps.prisma, {
      ...existing,
      name: name ?? existing.name,
      threadId: threadId ?? existing.threadId,
    }).catch(() => undefined);
  }

  try {
    await deps.events.append({
      spaceId: input.spaceId,
      threadId: existing.threadId ?? input.threadId,
      botId: input.botId,
      type: "routine.updated",
      payload: { routineId: existing.id, active },
    });
  } catch {
    // The change is saved even if the thread signal fails.
  }

  return {
    ok: true as const,
    routineId: existing.id,
    name: name ?? existing.name,
    prompt: prompt ?? existing.prompt,
    active,
    crons,
    nextRunAt: nextRunAt?.toISOString() ?? null,
    oneShot: isOneShotRoutineCrons(crons),
    ...describeRoutineTiming({ crons, timezone, nextRunAt }),
    ...(threadId === undefined ? {} : { runIn: input.runIn }),
    ...(pausedByOwnRun
      ? {
          pausedByThisRun: true as const,
          note: "This run paused its own routine. Say so in your reply, with the reason; it stays paused until the person turns it back on.",
        }
      : {}),
  };
}

/** Cancel a bot routine, optionally restricted to the current group thread. */
export async function cancelScheduleFromTool(
  deps: ScheduleToolDeps,
  input: {
    spaceId: string;
    botId: string;
    userId: string;
    threadId?: string;
    routineId?: string;
    name?: string;
  },
) {
  const routineId = input.routineId?.trim();
  const name = input.name?.trim();
  if (!routineId && !name) {
    return { error: "Provide routineId or the exact schedule name to cancel." };
  }

  const scope = {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
  };
  const existing = await deps.prisma.routine.findFirst({
    where: { ...scope, ...(routineId ? { id: routineId } : { name: name! }) },
  });
  if (!existing) return { error: "Schedule not found." };
  if (managedRoutineSource(existing)) return { error: MANAGED_ROUTINE_ERROR };

  // The scope is part of the delete, so the routine cannot change hands between the read and it.
  // Its own conversation is archived in the same transaction and stays readable.
  const count = await deps.prisma.$transaction(async (tx) => {
    const deleted = await tx.routine.deleteMany({ where: { ...scope, id: existing.id } });
    if (deleted.count) await archiveRoutineThreadInTransaction(tx, existing);
    return deleted.count;
  });
  if (count === 0) return { error: "Schedule not found." };
  await deps.jobs.cancel(routineJobKey(existing.id));
  return { ok: true as const, routineId: existing.id, name: existing.name };
}

/** Creating unattended shell work requires explicit approval, including JSON tool input. */
export function commandWatchFromTool(value: unknown): string | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const parsed = RoutineWatchSchema.safeParse(value);
  return parsed.success && parsed.data.kind === "command" ? parsed.data.command : undefined;
}
