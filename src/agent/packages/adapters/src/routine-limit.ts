import type { JobPublisher } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import { clearRunTurnCheckpoints, Prisma, RUN_TURN_CHECKPOINT_KIND, type PrismaClient, type ThreadEvents } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { MAX_QUOTA_WINDOW_MS, quotaWakeAt } from "./provider-quota-wake.js";
import { skipRoutineRunAtLimit } from "./stuck-work.js";

/**
 * What a routine does when a usage limit stops one of its runs (whenLimitReached,
 * specs/pc-away-work): wait for the reset (the default, also for null) or skip that time. Useful
 * for subscriptions such as Codex and Claude Code, whose limits reset on a known date.
 */
export type RoutineLimitChoice = "wait" | "skip";

/**
 * The routine's choice for one of its own runs (a scheduled time or a signed event). Test and
 * Run, and other turns that only name the routine, get undefined: they fail as before, so the
 * person sees the limit.
 */
export function routineLimitChoice(
  run: { trigger: string; routineId: string | null; clientNonce: string | null },
  routine: { whenLimitReached?: string | null } | null | undefined,
): RoutineLimitChoice | undefined {
  if (!run.routineId || !routine) return undefined;
  if (run.trigger !== "routine" && run.trigger !== "webhook") return undefined;
  if (run.clientNonce?.startsWith("routine-test:")) return undefined;
  return routine.whenLimitReached === "skip" ? "skip" : "wait";
}

/**
 * Settles a routine run that a usage limit stopped before it produced anything. The caller
 * checks that the limit came from the turn's own model before any output. Both choices first
 * put the run back in the queue, fenced by its lease, when nothing reached the person and
 * nothing changed (no first response, no effects), and record the reset as limitResetAt:
 * - wait: it starts again one minute after the reset, as a fresh turn. A run waits once, so a
 *   second limit fails it as before.
 * - skip: expireStuckRun then cancels it with USAGE_LIMIT_SKIPPED_MESSAGE, with no chat line and
 *   no push. If that does not happen, it waits like `wait` instead.
 * Returns undefined when the run cannot be settled (a reset out of range, output already given,
 * the lease lost, already waited); the caller then fails it as before.
 */
export async function settleRoutineAtLimit(
  deps: { prisma: PrismaClient; jobs: JobPublisher; events?: ThreadEvents },
  input: {
    run: { id: string; threadId: string; trigger: string };
    choice: RoutineLimitChoice;
    resetAt: number;
    attemptId: string;
    lease: { workerId: string; fence: number };
    now?: Date;
    /** Automatic: forget a backup the run moved to, so it resolves its model again. */
    resetModel?: boolean;
    /** The only saved effect is the transcript of an in-turn switch, discarded here. */
    switchCheckpoint?: boolean;
  },
): Promise<"waiting" | "skipped" | undefined> {
  const now = input.now ?? new Date();
  const { resetAt, run } = input;
  if (!Number.isSafeInteger(resetAt) || resetAt <= now.getTime() || resetAt > now.getTime() + MAX_QUOTA_WINDOW_MS)
    return undefined;
  const wakeAt = quotaWakeAt(resetAt);
  const parked = await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.run.updateMany({
      where: {
        id: run.id,
        status: "running",
        leaseOwner: input.lease.workerId,
        leaseFence: input.lease.fence,
        task: { paused: false },
        // Starting again later repeats nothing the person saw or the turn changed.
        firstResponseAt: null,
        effects: { none: input.switchCheckpoint
          ? { NOT: { kind: RUN_TURN_CHECKPOINT_KIND, status: RUN_TURN_CHECKPOINT_KIND } } : {} },
        ...(input.choice === "wait" ? { limitResetAt: null } : {}),
      },
      data: {
        status: "queued",
        wakeAt,
        leaseOwner: null,
        leaseExpiresAt: null,
        limitResetAt: new Date(resetAt),
        ...(input.resetModel ? { modelExecution: Prisma.DbNull } : {}),
      },
    });
    if (updated.count !== 1) return false;
    if (input.switchCheckpoint) await clearRunTurnCheckpoints(tx, [run.id]);
    await tx.attempt.update({
      where: { id: input.attemptId },
      data: { status: "interrupted", finishedAt: now },
    });
    return true;
  });
  if (!parked) return undefined;
  const fields = { "run.id": run.id, trigger: run.trigger, "limit.reset_at": new Date(resetAt).toISOString() };
  if (input.choice === "wait") {
    await deps.jobs.enqueue({ ...runContinueJob(run.id), availableAt: wakeAt })
      .catch((error: unknown) => getLogger().error("routine limit wake enqueue failed", error));
    getLogger().info("run.limit_wait", fields);
    return "waiting";
  }
  try {
    const queued = await deps.prisma.run.findUnique({
      where: { id: run.id },
      select: { status: true, updatedAt: true },
    });
    if (queued?.status === "queued" &&
        await skipRoutineRunAtLimit({ ...deps, now }, { id: run.id, threadId: run.threadId, updatedAt: queued.updatedAt })) {
      getLogger().info("run.limit_skipped", fields);
      return "skipped";
    }
  } catch (error) {
    getLogger().error("routine limit skip failed", error);
  }
  // Not cancelled: it waits for the reset like `wait` instead of failing.
  await deps.jobs.enqueue({ ...runContinueJob(run.id), availableAt: wakeAt })
    .catch((error: unknown) => getLogger().error("routine limit wake enqueue failed", error));
  getLogger().warn("run.limit_skip_deferred", fields);
  return "skipped";
}
