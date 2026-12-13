import type { Prisma } from "@mycellios/db";
import { routineTimerScheduledAt } from "@mycellios/core";
import { appendEventInTransaction } from "@mycellios/db";

/** Reserved provenance for recurring timer ticks; manual/event/retry runs never use it. */
export function routineTimerNonce(routineId: string, scheduledFor: string): string {
  return `routine-timer:${routineId}:${scheduledFor}`;
}

/** The scheduled occurrence a recurring timer run was created for, if it is one. */
export const routineTimerScheduledFor = routineTimerScheduledAt;

/**
 * Call while holding the routine row lock, when no unstarted tick is pending. A timer run of the
 * same routine that waits for a usage limit to reset (whenLimitReached wait, specs/pc-away-work)
 * takes this occurrence too, so one run starts after the reset instead of one per time. Only the
 * same instruction and model pin fold; the waiting run counts `missed` more times, for its note.
 */
export async function foldIntoLimitWait(
  tx: Prisma.TransactionClient,
  config: WaitingFoldConfig,
): Promise<{ id: string } | null> {
  return foldIntoWaitingRun(tx, config, { limitResetAt: { not: null }, wakeAt: { gt: config.now } }, "usage_limit");
}

/**
 * Call while holding the routine row lock, after findPendingRoutineTick and foldIntoLimitWait.
 * A server turn of this routine that paused at its first computer call while its PC was away
 * (specs/pc-away-work, phase 2) takes this occurrence too, so one run continues when the PC is
 * back instead of a new one starting on the server for every time.
 */
export async function foldIntoPcPause(
  tx: Prisma.TransactionClient,
  config: WaitingFoldConfig,
): Promise<{ id: string } | null> {
  return foldIntoWaitingRun(tx, config, {
    serverLoop: true,
    startedAt: { not: null },
    waitingForDevice: { not: null },
    wakeAt: { gt: config.now },
  }, "pc_away");
}

type WaitingFoldConfig = {
  routineId: string;
  spaceId: string;
  botId: string;
  userId: string;
  threadId: string;
  prompt: string;
  modelProvider?: string;
  modelId?: string;
  thinkingLevel?: string | null;
  modelPinned?: true;
  missed: number;
  now: Date;
};

async function foldIntoWaitingRun(
  tx: Prisma.TransactionClient,
  config: WaitingFoldConfig,
  wait: Prisma.RunWhereInput,
  reason: "usage_limit" | "pc_away",
): Promise<{ id: string } | null> {
  const waiting: Prisma.RunWhereInput = {
    routineId: config.routineId,
    clientNonce: { startsWith: `routine-timer:${config.routineId}:` },
    spaceId: config.spaceId,
    botId: config.botId,
    userId: config.userId,
    threadId: config.threadId,
    trigger: "routine",
    status: "queued",
    leaseOwner: null,
    ...wait,
    modelPinned: config.modelPinned ?? false,
    ...(config.modelPinned
      ? { modelProvider: config.modelProvider, modelId: config.modelId, thinkingLevel: config.thinkingLevel ?? null }
      : {}),
    task: { prompt: config.prompt },
  };
  const run = await tx.run.findFirst({
    where: waiting,
    orderBy: [{ wakeAt: "asc" }, { id: "asc" }],
    select: { id: true, leaseFence: true },
  });
  if (!run) return null;
  // A claim since the read changes the fence or the status: then this time gets its own run.
  const folded = await tx.run.updateMany({
    where: { ...waiting, id: run.id, leaseFence: run.leaseFence },
    data: { missedRuns: { increment: config.missed }, missedReason: reason },
  });
  return folded.count === 1 ? { id: run.id } : null;
}

/**
 * Call while holding the routine row lock. Keep at most one unstarted catch-up
 * for the same work; never fold an event, manual test, retry, or actually attempted run.
 */
export async function findPendingRoutineTick(
  tx: Prisma.TransactionClient,
  config: {
    routineId: string;
    spaceId: string;
    botId: string;
    userId: string;
    threadId: string;
    /** Only the same Mico's former primary target during private-routine adoption. */
    legacyPrimaryThreadId?: string;
    prompt: string;
    modelProvider?: string;
    modelId?: string;
    thinkingLevel?: string | null;
    modelPinned?: true;
  },
) {
  const pristine: Prisma.RunWhereInput = {
    routineId: config.routineId,
    // Older firings did not distinguish recurring ticks from one-shot schedules.
    // Preserve all ambiguous legacy work, even when routine.fired was recorded.
    clientNonce: { startsWith: `routine-timer:${config.routineId}:` },
    spaceId: config.spaceId,
    botId: config.botId,
    userId: config.userId,
    threadId: config.legacyPrimaryThreadId ? { in: [config.threadId, config.legacyPrimaryThreadId] } : config.threadId,
    trigger: "routine",
    status: "queued",
    retryOfRunId: null,
    sourceMessageId: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    completedAt: null,
    firstResponseAt: null,
    checkpoint: null,
    error: null,
    modelProvider: config.modelProvider ?? null,
    modelId: config.modelId ?? null,
    thinkingLevel: config.thinkingLevel ?? null,
    modelPinned: config.modelPinned ?? false,
    attempts: { none: {} },
    effects: { none: {} },
    steeringMessages: { none: {} },
    task: { status: "queued", prompt: config.prompt },
  };
  const candidates = await tx.run.findMany({
    where: pristine,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, taskId: true, threadId: true, leaseFence: true, updatedAt: true, waitingForDevice: true },
    take: 100,
  });
  if (!candidates.length) return null;
  const runIds = candidates.map((candidate) => candidate.id);
  const [leases, computers] = await Promise.all([
    tx.computerExecutionLease.findMany({
      where: { runId: { in: runIds }, expiresAt: { gt: new Date() } },
      select: { runId: true },
    }),
    tx.computer.findMany({
      where: { controlRunId: { in: runIds } },
      select: { controlRunId: true },
    }),
  ]);
  const held = new Set(leases.map(({ runId }) => runId));
  const controlled = new Set(computers.map(({ controlRunId }) => controlRunId));
  // A run waiting for its PC (specs/pc-away-work) is still untouched, so it is retained too.
  let retained: { id: string; taskId: string; waitingForDevice?: string } | null = null;
  const cancelledEvents: { threadId: string; seq: number }[] = [];
  for (const candidate of candidates) {
    // A stale pre-attempt timestamp/fence does not prove execution. Attempts,
    // effects, checkpoints and live computer ownership do.
    if (held.has(candidate.id) || controlled.has(candidate.id)) continue;
    // Dispatch can race the earlier read. Lock and recheck, including its exact
    // fence, so work claimed since the selection is never folded or cancelled.
    const locked = await tx.run.updateMany({
      where: { ...pristine, id: candidate.id, leaseFence: candidate.leaseFence },
      data: retained
        ? {
            status: "cancelled",
            completedAt: new Date(),
            wakeAt: null,
            leaseFence: { increment: 1 },
          }
        : { updatedAt: candidate.updatedAt },
    });
    if (locked.count !== 1) continue;
    if (!retained) {
      retained = {
        id: candidate.id,
        taskId: candidate.taskId,
        ...(candidate.waitingForDevice ? { waitingForDevice: candidate.waitingForDevice } : {}),
      };
      continue;
    }
    // Keep historical rows and terminal events; only redundant, unstarted timer
    // occurrences disappear from the runnable backlog.
    await tx.task.updateMany({
      where: { id: candidate.taskId, status: "queued", runs: { every: { status: "cancelled" } } },
      data: { status: "cancelled" },
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: config.spaceId,
      threadId: candidate.threadId,
      botId: config.botId,
      type: "run.cancelled",
      runId: candidate.id,
      payload: { reason: "routine_coalesced", supersededByRunId: retained.id },
    });
    cancelledEvents.push({ threadId: candidate.threadId, seq: event.seq });
  }
  return retained && { ...retained, ...(cancelledEvents.length ? { cancelledEvents } : {}) };
}
