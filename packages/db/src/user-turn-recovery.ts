import { isInterruptedRunError } from "@mycellios/core";
import type { Prisma } from "./client.js";
import {
  INTERRUPTED_TURN_RECOVERY_DELAYS_MS,
  INTERRUPTED_TURN_RECOVERY_NOTE,
  WORK_RECOVERY_MARKER,
} from "./event-waits.js";

type Tx = Prisma.TransactionClient;

/** Recovery runs of a person's own turn carry this prefix, then the cut-off root run and the attempt. */
export const USER_TURN_RECOVERY_NONCE_PREFIX = "user-turn-recovery:";

/**
 * The person's own chat turn that an update, a deploy or a lost PC connection cut off starts
 * again from the commit that ends it: a fresh run in the same conversation, told to check what
 * already happened, after a growing delay and at most once per delay. The cut-off run is never
 * replayed (its steps may have run), and nothing is retried once the person wrote again or the
 * Mico or conversation is gone, so the person never has to press retry for an infrastructure
 * interruption. Failures a retry would repeat (limits, sign-in, a missing PC) are not touched.
 */
export async function queueUserTurnRecoveryInTransaction(
  tx: Tx,
  input: { runId: string; error: string | null | undefined; now: Date },
): Promise<string | null> {
  if (!isInterruptedRunError(input.error)) return null;
  const run = await tx.run.findUnique({
    where: { id: input.runId },
    select: {
      id: true, trigger: true, status: true, spaceId: true, userId: true, botId: true, threadId: true,
      clientNonce: true, createdAt: true, task: { select: { prompt: true } },
    },
  });
  if (!run || run.status !== "failed") return null;
  const recovered = run.clientNonce?.startsWith(USER_TURN_RECOVERY_NONCE_PREFIX)
    ? run.clientNonce.slice(USER_TURN_RECOVERY_NONCE_PREFIX.length).split(":")[0]
    : null;
  if (run.trigger !== "user" && !recovered) return null;
  const root = recovered || run.id;
  // The person moved on (a newer message or turn exists): do not act on an old request.
  const newer = await tx.run.count({
    where: { threadId: run.threadId, id: { not: run.id }, createdAt: { gt: run.createdAt } },
  });
  if (newer > 0) return null;
  const attempts = await tx.run.count({
    where: { threadId: run.threadId, clientNonce: { startsWith: `${USER_TURN_RECOVERY_NONCE_PREFIX}${root}:` } },
  });
  const delay = INTERRUPTED_TURN_RECOVERY_DELAYS_MS[attempts];
  if (delay === undefined) return null;
  const scope = { spaceId: run.spaceId, userId: run.userId };
  const bot = await tx.bot.findFirst({
    where: { id: run.botId, ...scope, archivedAt: null },
    select: { thread: { select: { id: true } } },
  });
  if (bot?.thread?.id !== run.threadId) return null;
  const thread = await tx.thread.findFirst({
    where: { id: run.threadId, ...scope, archivedAt: null, deleteAfter: null },
    select: { id: true },
  });
  if (!thread) return null;
  const prompt = run.task.prompt.split(WORK_RECOVERY_MARKER)[0] ?? run.task.prompt;
  const task = await tx.task.create({
    data: {
      ...scope, botId: run.botId, threadId: run.threadId, status: "queued",
      prompt: `${prompt}${WORK_RECOVERY_MARKER}${INTERRUPTED_TURN_RECOVERY_NOTE}`,
    },
    select: { id: true },
  });
  const recovery = await tx.run.create({
    data: {
      ...scope, botId: run.botId, threadId: run.threadId, taskId: task.id, status: "queued",
      trigger: "user", clientNonce: `${USER_TURN_RECOVERY_NONCE_PREFIX}${root}:${attempts + 1}`,
      wakeAt: new Date(input.now.getTime() + delay),
    },
    select: { id: true },
  });
  return recovery.id;
}
