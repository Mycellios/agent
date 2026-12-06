import type { AdapterContext, JobPublisher, NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import type { NotStartedCursor, NotStartedNotice, PrismaClient } from "@mycellios/db";
import { claimNotStartedWork, notStartedNoticeOpen } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";

/**
 * Delegated work that has not started (specs/mico-progress/spec.md, part A): the job reconciler's
 * pass claims it once, wakes the request that delegated it and sends the owner one `not_started`
 * notice that opens that request's conversation. Work waiting for an away PC is the pc_away
 * notice's (pc-away-notices.ts), and a delegation never alerts twice.
 */

type Deps = {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueue">;
  /** Absent only where no channel is configured: the claim and the wake still happen. */
  notifications?: NotificationProvider;
  now?: Date;
};

/** Shown with previews on; hidden previews use the fixed `not_started` copy of each channel. */
export function notStartedNoticeText(notice: Pick<NotStartedNotice, "workerName" | "title">) {
  const name = notice.workerName.trim() || "A Mico";
  return {
    title: `${name} has not started`,
    body: notice.title
      ? `"${notice.title}" has waited 10 minutes. Open the chat to stop, reassign or cancel it.`
      : "A delegated task has waited 10 minutes. Open the chat to stop, reassign or cancel it.",
  };
}

export async function sweepNotStartedWork(deps: Deps, cursor?: NotStartedCursor) {
  const { runIds, notices, next } = await claimNotStartedWork(deps.prisma, deps.now ?? new Date(), cursor);
  for (const runId of runIds) await deps.jobs.enqueue({ ...runContinueJob(runId), keepExisting: true });
  let notified = 0;
  for (const notice of notices) if (await sendNotStartedNotice(deps, notice)) notified += 1;
  if (notices.length) getLogger().info("work.not_started", { "work.count": notices.length, "work.woke": runIds.length });
  return { woke: runIds.length, notified, ...(next ? { next } : {}) };
}

async function sendNotStartedNotice(deps: Deps, notice: NotStartedNotice): Promise<boolean> {
  const notifications = deps.notifications;
  if (!notifications) return false;
  const message: NotificationMessage = {
    kind: "not_started",
    workNotStarted: { taskId: notice.taskId },
    requestId: notice.taskId,
    ...notStartedNoticeText(notice),
    botId: notice.parentBotId,
    threadId: notice.parentThreadId,
    ...(notice.groupId ? { groupId: notice.groupId }
      : notice.taskConversation ? { taskThreadId: notice.parentThreadId, taskConversation: true } : {}),
  };
  const context: AdapterContext = {
    operationId: `work-not-started:${notice.taskId}`, traceId: notice.taskId, userId: notice.userId,
    spaceId: notice.spaceId, botId: notice.parentBotId, signal: AbortSignal.timeout(20_000),
  };
  try {
    if (!await notStartedNoticeOpen(deps.prisma, notice)) return false;
    const outcome = notifications.deliver
      ? await notifications.deliver(message, context)
      : (await notifications.send(message, context), "delivered" as const);
    return outcome === "delivered";
  } catch (error) {
    // The claim stays: the wake and the list already say it, and a delegation alerts once.
    getLogger().warn("work.not_started_notice_failed", { error: error instanceof Error ? error.name : "unknown" });
    return false;
  }
}
