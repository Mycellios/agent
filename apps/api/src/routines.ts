import { ORPCError } from "@orpc/server";
import { routineWakeupJob } from "@mycellios/adapter-kit";
import { parseRoutineWatch, parseRoutineWatchState } from "@mycellios/adapters";
import type { Actor, CreateRoutineInput, Routine } from "@mycellios/contracts";
import { canonicalPiProviderId, RoutineWhenLimitReachedSchema, RoutineWhenPcAwaySchema } from "@mycellios/contracts";
import {
  hasMixedOneShotSchedule,
  isOneShotRoutineCrons,
  nextCronDateAcrossStrict,
} from "@mycellios/core";
import type { Prisma } from "@mycellios/db";
import { routineRunIn, routineRunInInclude } from "@mycellios/db";
import { routineWebhookSecretsSelect, routineWebhookState } from "./routine-events.js";
import type { RouterDeps } from "./router.js";

/** What mapRoutine reads besides the routine's own columns. */
export const routineDtoInclude = {
  ...routineRunInInclude,
  webhookSecrets: routineWebhookSecretsSelect,
} as const;

export function assertRoutineSchedule(input: CreateRoutineInput): void {
  if (hasMixedOneShotSchedule(input.crons)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "A one-time schedule can't be combined with other schedules.",
    });
  }
  if (input.active && isOneShotRoutineCrons(input.crons)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "One-shot schedules must be created from chat.",
    });
  }
}

export function routineNextRunAt(input: CreateRoutineInput): Date | null {
  // Validate every recurring cron even when inactive; @once and webhook-only have no next date.
  let nextRunAt: Date | null = null;
  if (input.crons.length > 0 && !isOneShotRoutineCrons(input.crons)) {
    const computedNextRunAt = nextRoutineDate(input.crons, input.timezone);
    nextRunAt = input.active ? computedNextRunAt : null;
  }
  // A change trigger takes its first reading right away; that reading is the baseline.
  if (input.watch && input.active) nextRunAt = firstWatchCheck();
  return nextRunAt;
}

export function routineRowData(actor: Actor, input: CreateRoutineInput, nextRunAt: Date | null) {
  return {
    spaceId: actor.spaceId,
    botId: input.botId,
    userId: actor.userId,
    name: input.name,
    prompt: input.prompt,
    crons: input.crons,
    timezone: input.timezone,
    notify: input.notify,
    active: input.active,
    webhookEnabled: input.webhookEnabled,
    githubEnabled: input.githubEnabled,
    messageProvider: input.messageProvider,
    modelProvider: input.modelProvider,
    modelId: input.modelId,
    thinkingLevel: input.thinkingLevel,
    ...(input.watch ? { watch: input.watch as Prisma.InputJsonValue } : {}),
    ...(input.whenPcAway ? { whenPcAway: input.whenPcAway } : {}),
    ...(input.whenLimitReached ? { whenLimitReached: input.whenLimitReached } : {}),
    ...(input.webhookEventType ? { webhookEventType: input.webhookEventType } : {}),
    ...(input.webhookFilters?.length
      ? { webhookFilters: input.webhookFilters as Prisma.InputJsonValue }
      : {}),
    nextRunAt,
  };
}

export function nextRoutineDate(crons: string[], timezone: string): Date {
  let next: Date | null;
  try {
    next = nextCronDateAcrossStrict(crons, new Date(), timezone);
  } catch {
    throw new ORPCError("BAD_REQUEST", { message: "Enter a valid cron expression." });
  }
  if (!next) throw new ORPCError("BAD_REQUEST", { message: "Enter a valid cron expression." });
  return next;
}

/** A new or re-armed watch takes its first reading a moment from now. */
export function firstWatchCheck(): Date {
  return new Date(Date.now() + 2_000);
}

export function mapRoutine(row: {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  crons: string[];
  timezone: string;
  active: boolean;
  notify: boolean;
  isolatedBrowser?: boolean;
  webhookEnabled: boolean;
  githubEnabled: boolean;
  messageProvider: string | null;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  watch: unknown;
  watchState: unknown;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  createdAt: Date;
  pausedByRunAt?: Date | null;
  whenPcAway?: string | null;
  whenLimitReached?: string | null;
  threadId?: string | null;
  thread?: { botId: string | null; groupId: string | null } | null;
  webhookEventType: string | null;
  webhookFilters: unknown;
  webhookSecrets: ReadonlyArray<{ createdAt: Date; expiresAt: Date | null }>;
}): Routine {
  return {
    id: row.id,
    botId: row.botId,
    name: row.name,
    prompt: row.prompt,
    crons: row.crons,
    timezone: row.timezone,
    active: row.active,
    notify: row.notify,
    isolatedBrowser: row.isolatedBrowser ?? false,
    webhookEnabled: row.webhookEnabled,
    githubEnabled: row.githubEnabled,
    messageProvider: row.messageProvider,
    modelProvider: row.modelProvider ? canonicalPiProviderId(row.modelProvider) : null,
    modelId: row.modelId ?? null,
    thinkingLevel: (row.thinkingLevel as Routine["thinkingLevel"]) ?? null,
    watch: parseRoutineWatch(row.watch),
    watchState: parseRoutineWatchState(row.watchState),
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    pausedByRunAt: !row.active && row.pausedByRunAt ? row.pausedByRunAt.toISOString() : null,
    runIn: routineRunIn(row),
    // Null, and anything this server does not know, is the default wait.
    whenPcAway: RoutineWhenPcAwaySchema.safeParse(row.whenPcAway).data ?? "run_once",
    whenLimitReached: RoutineWhenLimitReachedSchema.safeParse(row.whenLimitReached).data ?? "wait",
    webhook: routineWebhookState(row, row.webhookSecrets),
  };
}

export async function listRoutinesDto(deps: RouterDeps, actor: Actor, botId: string) {
  const rows = await deps.prisma.routine.findMany({
    where: { botId, spaceId: actor.spaceId },
    include: routineDtoInclude,
  });
  return rows.map(mapRoutine);
}

export function createRoutineAnnouncer(deps: RouterDeps) {
  const announceRoutine = async (
    actor: Actor,
    bot: { id: string; thread: { id: string } | null },
    row: Awaited<ReturnType<typeof deps.prisma.routine.create>>,
  ) => {
    if (bot.thread) {
      await deps.events.append({
        spaceId: actor.spaceId,
        threadId: bot.thread.id,
        botId: bot.id,
        type: "routine.created",
        payload: { name: row.name },
      });
    }
    if (row.active && row.nextRunAt) {
      await deps.jobs.enqueue(routineWakeupJob(row.id, row.nextRunAt));
    }
  };
  return announceRoutine;
}
