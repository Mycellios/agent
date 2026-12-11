import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  BackgroundJobPayloads,
  ComputerRef,
  JobPublisher,
  SandboxProvider,
} from "@mycellios/adapter-kit";
import { runContinueJob, t3CodePollJob } from "@mycellios/adapter-kit";
import type { PrismaClient, T3CodeWatch } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";

/**
 * Finish notices for T3 Code threads (specs/agent-t3-code-threads/spec.md): after a Mico sends a
 * message to a thread or starts one, the server asks the owner's PC about that thread until the
 * run settles, then wakes the Mico once in the same conversation to tell the owner.
 */

export const T3_CODE_WATCH_INTERVAL_MS = 15_000;
export const T3_CODE_WATCH_MAX_MS = 2 * 60 * 60_000;
const LEASE_MS = 3 * 60_000 + 30_000;
const UNKNOWN_RUN_SETTLE_MS = 45_000;

export interface T3CodeWatchDeps {
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: Pick<SandboxProvider, "t3Code">;
}

/** Starts (or restarts, after a new message) the watch of one thread from one conversation. */
export async function watchT3CodeThread(
  deps: Pick<T3CodeWatchDeps, "prisma" | "jobs">,
  input: {
    spaceId: string;
    userId: string;
    botId: string;
    threadId: string;
    t3ThreadId: string;
    t3RunId?: string;
  },
  now = new Date(),
) {
  const nextPollAt = new Date(now.getTime() + T3_CODE_WATCH_INTERVAL_MS);
  const watching = {
    t3RunId: input.t3RunId ?? null,
    status: "watching",
    startedAt: now,
    deadlineAt: new Date(now.getTime() + T3_CODE_WATCH_MAX_MS),
    nextPollAt,
    errorCount: 0,
    seenRunning: false,
  };
  const watch = await deps.prisma.t3CodeWatch.upsert({
    where: { threadId_t3ThreadId: { threadId: input.threadId, t3ThreadId: input.t3ThreadId } },
    create: { ...input, ...watching },
    // A newer message restarts the watch; a check still running for the old one is fenced out.
    update: { ...watching, leaseToken: null, leaseExpiresAt: null, version: { increment: 1 } },
  });
  await deps.jobs.enqueue(t3CodePollJob(watch.id, nextPollAt));
  return watch;
}

type ThreadAnswer = {
  ok?: boolean;
  code?: string;
  thread?: { status?: unknown; runId?: unknown };
};

/** What the wake says about the thread; T3 Code's own text never reaches the prompt. */
function outcome(status: string) {
  switch (status) {
    case "completed":
      return "finished";
    case "waiting":
      return "is waiting for an answer";
    case "interrupted":
      return "was interrupted";
    case "cancelled":
      return "was cancelled";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
}

/** One check of a watched thread. Serialized by a fenced lease, like cloud agents. */
export async function pollT3CodeWatch(
  deps: T3CodeWatchDeps,
  payload: BackgroundJobPayloads["t3_code.poll"],
  now = new Date(),
) {
  const stored = await deps.prisma.t3CodeWatch.findUnique({ where: { id: payload.watchId } });
  if (!stored?.nextPollAt || stored.status !== "watching") return;
  if (stored.nextPollAt.getTime() > now.getTime() + 1_000) return;
  if (stored.deadlineAt.getTime() <= now.getTime()) {
    // Two hours without settling: stop quietly. The Mico can still read the thread.
    await end(deps, stored, "expired");
    return;
  }
  const token = randomUUID();
  const claimed = await deps.prisma.t3CodeWatch.updateMany({
    where: {
      id: stored.id,
      version: stored.version,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: { leaseToken: token, leaseExpiresAt: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return;
  const watch = { ...stored, leaseToken: token };
  try {
    const [bot, member, thread] = await Promise.all([
      deps.prisma.bot.findFirst({
        where: { id: watch.botId, spaceId: watch.spaceId, userId: watch.userId, archivedAt: null },
        select: { computer: { select: { id: true, kind: true, providerRef: true } } },
      }),
      deps.prisma.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId: watch.spaceId, userId: watch.userId } },
        select: { id: true },
      }),
      deps.prisma.thread.findFirst({
        where: { id: watch.threadId, spaceId: watch.spaceId, botId: watch.botId },
        select: { id: true },
      }),
    ]);
    // The Mico, its owner's membership or the conversation is gone, or it left the PC.
    if (
      !bot?.computer ||
      bot.computer.kind !== "desktop" ||
      !member ||
      !thread ||
      !deps.sandbox.t3Code
    ) {
      await end(deps, watch, "cancelled");
      return;
    }
    const computer: ComputerRef = {
      id: bot.computer.id,
      botId: watch.botId,
      kind: "desktop",
      providerRef: bot.computer.providerRef ?? "",
    };
    const context: AdapterContext = {
      operationId: `t3-code-watch:${watch.id}`,
      traceId: `t3-code-watch:${watch.id}`,
      spaceId: watch.spaceId,
      userId: watch.userId,
      botId: watch.botId,
      signal: AbortSignal.timeout(3 * 60_000),
    };
    let answer: ThreadAnswer;
    try {
      answer = (await deps.sandbox.t3Code(
        computer,
        { op: "read", threadId: watch.t3ThreadId, messages: 1 },
        context,
      )) as ThreadAnswer;
    } catch {
      // The PC is away or busy: try again later, until the deadline.
      await retry(deps, watch, now);
      return;
    }
    if (!answer || answer.ok !== true) {
      // Turned off on the PC, or the thread is gone: nothing more to say.
      if (
        answer?.code === "T3_CODE_OFF" ||
        answer?.code === "T3_NOT_FOUND" ||
        answer?.code === "T3_INVALID"
      )
        await end(deps, watch, "cancelled");
      else await retry(deps, watch, now);
      return;
    }
    const status = typeof answer.thread?.status === "string" ? answer.thread.status : "";
    const runId = typeof answer.thread?.runId === "string" ? answer.thread.runId : undefined;
    // A queued message has not started while the thread still shows an older run.
    // A queued message has not started while the thread still shows an older run. A PC on an
    // older version reports no run: then the thread must have been seen running, or a short
    // while must have passed, so the previous run's result is not taken for this one.
    const ours = runId
      ? !watch.t3RunId || runId === watch.t3RunId
      : watch.seenRunning || now.getTime() - watch.startedAt.getTime() >= UNKNOWN_RUN_SETTLE_MS;
    if (!status || status === "running" || !ours) {
      await reschedule(deps, watch, new Date(now.getTime() + T3_CODE_WATCH_INTERVAL_MS), {
        errorCount: 0,
        ...(status === "running" ? { seenRunning: true } : {}),
      });
      return;
    }
    await settle(deps, watch, status);
  } finally {
    await deps.prisma.t3CodeWatch.updateMany({
      where: { id: watch.id, leaseToken: token },
      data: { leaseToken: null, leaseExpiresAt: null },
    });
  }
}

function fence(watch: T3CodeWatch) {
  return { id: watch.id, version: watch.version, leaseToken: watch.leaseToken };
}

async function end(deps: Pick<T3CodeWatchDeps, "prisma">, watch: T3CodeWatch, status: string) {
  await deps.prisma.t3CodeWatch.updateMany({
    where: { id: watch.id, version: watch.version },
    data: { status, nextPollAt: null, leaseToken: null, leaseExpiresAt: null },
  });
}

async function reschedule(
  deps: T3CodeWatchDeps,
  watch: T3CodeWatch,
  nextPollAt: Date,
  data: { errorCount: number | { increment: number }; seenRunning?: boolean },
) {
  const saved = await deps.prisma.t3CodeWatch.updateMany({
    where: fence(watch),
    data: { ...data, nextPollAt, leaseToken: null, leaseExpiresAt: null },
  });
  if (saved.count) await deps.jobs.enqueue(t3CodePollJob(watch.id, nextPollAt));
}

async function retry(deps: T3CodeWatchDeps, watch: T3CodeWatch, now: Date) {
  const delay = Math.min(
    5 * 60_000,
    T3_CODE_WATCH_INTERVAL_MS * 2 ** Math.min(watch.errorCount, 5),
  );
  await reschedule(deps, watch, new Date(now.getTime() + delay), { errorCount: { increment: 1 } });
}

/** The run settled: wake the Mico once in the conversation that sent it. */
async function settle(deps: T3CodeWatchDeps, watch: T3CodeWatch, status: string) {
  const prompt = `Your T3 Code thread ${watch.t3ThreadId} ${outcome(status)}. Read it with t3_read and tell the owner in a few words what happened.`;
  const runId = await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.t3CodeWatch.updateMany({
      where: fence(watch),
      data: { status: "settled", nextPollAt: null, leaseToken: null, leaseExpiresAt: null },
    });
    if (!updated.count) return null;
    const task = await tx.task.create({
      data: {
        spaceId: watch.spaceId,
        botId: watch.botId,
        threadId: watch.threadId,
        userId: watch.userId,
        prompt,
        status: "queued",
      },
    });
    const run = await tx.run.create({
      data: {
        spaceId: watch.spaceId,
        botId: watch.botId,
        threadId: watch.threadId,
        userId: watch.userId,
        taskId: task.id,
        status: "queued",
        trigger: "t3_code",
        clientNonce: `t3-code-wake:${watch.id}:${watch.version}`,
      },
    });
    return run.id;
  });
  if (!runId) return;
  // The run reconciler recovers a queued wake after an enqueue failure.
  await deps.jobs.enqueue(runContinueJob(runId)).catch(() => {
    getLogger().warn("t3 code wake deferred to reconciliation");
  });
}
