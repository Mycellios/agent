import { randomUUID } from "node:crypto";
import { runContinueJob } from "@mycellios/adapter-kit";
import { queueManualMorningBrief, queueManualOpenLoops, routineRunModelPin, type ManualMorningBriefResult, type ManualOpenLoopsResult } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import {
  connectionMatchesRoutineService,
  expandSkillReferencesInPrompt,
  managedRoutineSource,
  openLoopsEnabled,
  parseRoutineFailureReason,
  routineTestRunNonce,
} from "@mycellios/core";
import { ensureRoutineThread, IsolationError } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { RouterContext } from "./routes/context.js";

type Ctx = Pick<RouterContext, "deps" | "agentSkills">;

export type QueuedRoutineRun = {
  id: string;
  threadId: string;
  thread: { taskBotId: string | null; groupId: string | null };
};

const RUN_SELECT = { id: true, threadId: true, thread: { select: { taskBotId: true, groupId: true } } } as const;

/**
 * Queues one run of a routine for the person, as Test or Run do. It carries the test prefix, so it is
 * never mistaken for a scheduled run and never ends quiet. A nonce given by the caller makes a repeat
 * replay the same run; `created` is false for that replay, so the caller wakes the worker only once.
 */
export async function queueRoutineRun(
  { deps, agentSkills }: Ctx,
  actor: Actor,
  routine: { id: string; botId: string; prompt: string },
  clientNonce: string | undefined,
): Promise<{ run: QueuedRoutineRun; created: boolean }> {
  const requested = clientNonce ? routineTestRunNonce(clientNonce) : undefined;
  const nonce = requested ?? routineTestRunNonce(`once:${randomUUID()}`);
  const replayWhere = {
    routineId: routine.id,
    botId: routine.botId,
    spaceId: actor.spaceId,
    userId: actor.userId,
    clientNonce: nonce,
  };
  if (requested) {
    const existing = await deps.prisma.run.findFirst({ where: replayWhere, select: RUN_SELECT });
    if (existing) return { run: existing, created: false };
  }
  const { id: threadId } = await ensureRoutineThread(deps.prisma, actor, routine.id);
  const skillRecords = await agentSkills.listWithContent(actor);
  const prompt = expandSkillReferencesInPrompt(routine.prompt, skillRecords);
  try {
    // Task + run must commit together so a nonce collision cannot leave an orphan queued Task.
    const run = await deps.prisma.$transaction(async (tx) => {
      if (requested) {
        const existing = await tx.run.findFirst({ where: replayWhere, select: RUN_SELECT });
        if (existing) return { run: existing, created: false };
      }
      const task = await tx.task.create({
        data: {
          spaceId: actor.spaceId,
          botId: routine.botId,
          threadId,
          userId: actor.userId,
          prompt,
          status: "queued",
        },
      });
      const currentModel = await tx.routine.findUnique({
        where: { id: routine.id },
        select: { modelProvider: true, modelId: true, thinkingLevel: true },
      });
      if (!currentModel) throw new IsolationError();
      const created = await tx.run.create({
        data: {
          spaceId: actor.spaceId,
          botId: routine.botId,
          threadId,
          taskId: task.id,
          userId: actor.userId,
          status: "queued",
          trigger: "routine",
          routineId: routine.id,
          ...routineRunModelPin(currentModel),
          clientNonce: nonce,
        },
        select: RUN_SELECT,
      });
      return { run: created, created: true };
    });
    return run;
  } catch (error) {
    if (requested) {
      const existing = await deps.prisma.run.findFirst({ where: replayWhere, select: RUN_SELECT });
      if (existing) return { run: existing, created: false };
    }
    throw error;
  }
}

/**
 * The person's Run now of their morning brief: never queued like an ordinary test run. It goes
 * through the brief's own daily admission (one model turn a day per person across all Spaces and
 * Micos, both switches, the setting on, a saved time zone, something in the list), and its run
 * carries the brief's nonce, so its limits stay with it whatever happens to the routine.
 */
export async function queueMorningBriefRun(
  { deps, agentSkills }: Ctx,
  actor: Actor,
  routine: { id: string; botId: string; prompt: string; active: boolean },
): Promise<{ run: QueuedRoutineRun; created: boolean } | Extract<ManualMorningBriefResult, { ok: false }>> {
  const { id: threadId } = await ensureRoutineThread(deps.prisma, actor, routine.id);
  const skillRecords = await agentSkills.listWithContent(actor);
  const prompt = expandSkillReferencesInPrompt(routine.prompt, skillRecords);
  const result = await queueManualMorningBrief(deps.prisma, {
    person: { spaceId: actor.spaceId, userId: actor.userId },
    routine: { id: routine.id, botId: routine.botId, active: routine.active },
    threadId,
    prompt,
  });
  if (!result.ok) return result;
  const run = await deps.prisma.run.findFirst({ where: { id: result.runId, spaceId: actor.spaceId, userId: actor.userId }, select: RUN_SELECT });
  if (!run) throw new IsolationError();
  return { run, created: result.created };
}

/**
 * The person's Run now of a Mico's evening check of open loops (phase 5): through the check's own
 * admission (switch, setting on, Pi engine), never spending the day's scheduled check. With nothing
 * open it starts no turn (`nothing`, no cost). Its run carries the check's nonce, so its limits stay
 * with it whatever happens to the routine.
 */
export async function queueOpenLoopsRun(
  { deps }: Ctx,
  actor: Actor,
  routine: { id: string; botId: string; pressedAt: Date; clientNonce?: string },
): Promise<{ run: QueuedRoutineRun; created: boolean } | { nothing: true } | Extract<ManualOpenLoopsResult, { ok: false }>> {
  // With the server switch off nothing is read or written, not even the routine's conversation.
  if (!openLoopsEnabled()) return { ok: false, code: "off" };
  const { id: threadId } = await ensureRoutineThread(deps.prisma, actor, routine.id);
  // The run always gets the check's current instructions, never the routine's stored copy.
  const result = await queueManualOpenLoops(deps.prisma, {
    pressedAt: routine.pressedAt,
    clientNonce: routine.clientNonce,
    scope: { spaceId: actor.spaceId, userId: actor.userId, botId: routine.botId },
    threadId,
  });
  if (!result.ok) return result;
  if (!result.runId) return { nothing: true };
  const run = await deps.prisma.run.findFirst({ where: { id: result.runId, spaceId: actor.spaceId, userId: actor.userId }, select: RUN_SELECT });
  if (!run) throw new IsolationError();
  return { run, created: result.created };
}

/** A failure that a reconnect can still fix is this recent; an older one waits for the next schedule. */
export const RECONNECT_RERUN_WINDOW_MS = 24 * 60 * 60 * 1000;
/** One reconnect never wakes more routines than this. */
const RECONNECT_RERUN_LIMIT = 5;

/**
 * The person reconnected a service. Each routine whose latest run failed because of a dropped connection
 * (the notice written by `routineFailureReason`) runs again now, once, instead of at its next time. Only
 * a routine that is still on, whose failed run is the newest and recent, and whose failure names this
 * service (or none), is rerun, and the nonce built from the failed run makes a repeat do nothing.
 */
export async function rerunRoutinesAfterReconnect(
  ctx: Ctx,
  actor: Actor,
  connection: { connectorId: string; provider: string; displayName: string },
  now = Date.now(),
): Promise<string[]> {
  const { deps } = ctx;
  const failed = await deps.prisma.run.findMany({
    where: {
      spaceId: actor.spaceId,
      userId: actor.userId,
      trigger: "routine",
      status: "failed",
      routineId: { not: null },
      completedAt: { gte: new Date(now - RECONNECT_RERUN_WINDOW_MS) },
      routine: { active: true, bot: { archivedAt: null } },
    },
    orderBy: { completedAt: "desc" },
    take: 50,
    select: { id: true, routineId: true, error: true, completedAt: true },
  });
  const latestByRoutine = new Map<string, (typeof failed)[number]>();
  for (const run of failed) if (run.routineId && !latestByRoutine.has(run.routineId)) latestByRoutine.set(run.routineId, run);
  const rerun: string[] = [];
  for (const [routineId, run] of latestByRoutine) {
    if (rerun.length >= RECONNECT_RERUN_LIMIT) break;
    const reason = run.error ? parseRoutineFailureReason(run.error) : null;
    if (reason?.cause !== "connection" || !connectionMatchesRoutineService(connection, reason.service)) continue;
    // Something ran after the failure (the schedule, or the person's own retry): nothing left to repair.
    const newer = await deps.prisma.run.findFirst({
      where: { routineId, spaceId: actor.spaceId, id: { not: run.id }, createdAt: { gt: run.completedAt ?? new Date(now) } },
      select: { id: true },
    });
    if (newer) continue;
    const routine = await deps.prisma.routine.findFirst({
      where: { id: routineId, spaceId: actor.spaceId, userId: actor.userId },
      select: { id: true, botId: true, prompt: true, createdByTokenName: true, createdByTokenId: true },
    });
    // The morning brief is never rerun outside its own daily admission (and it uses no connection).
    // Managed routines (look, pending review, morning brief) are never rerun on their own.
    if (!routine || managedRoutineSource(routine) !== null) continue;
    const { run: queued, created } = await queueRoutineRun(ctx, actor, routine, `reconnect:${run.id}`);
    if (created) {
      await deps.jobs.enqueue(runContinueJob(queued.id)).catch((error) => {
        getLogger().error("routine reconnect rerun enqueue", error);
      });
      rerun.push(queued.id);
    }
  }
  return rerun;
}
