import { createHash, randomUUID } from "node:crypto";
import type { AdapterContext, NotificationMessage, NotificationProvider } from "@mycellios/adapter-kit";
import { isTaskConversation, notificationAllowed, type NotificationSettings } from "@mycellios/contracts";
import { runAsSystem, type PrismaClient } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";

/**
 * One grouped reminder for the questions and approvals still waiting for an answer. Only requests
 * whose first notice reached a channel count. Each person gets at most one per Space for a batch,
 * and a request is never part of two.
 *
 * A reminded request is recorded beside its notice in notification_requests, already resolved so
 * the request sweep never closes anything for it. That sweep deletes rows after two days, which is
 * longer than a request stays eligible here.
 */

/** Every member of a batch has waited at least this long. */
export const REQUEST_REMINDER_DELAY_MS = 2 * 60 * 60_000;
/** Older requests are stale: no reminder. */
export const REQUEST_REMINDER_MAX_AGE_MS = 24 * 60 * 60_000;
/** Least time between two reminders for one person in one Space. */
export const REQUEST_REMINDER_COOLDOWN_MS = 6 * 60 * 60_000;

const MARKER_KIND = "reminder";
const MARKER_RUN = "reminder:";
const SWEEP_LIMIT = 1000;

/** The extra field tells a transport this notice repeats an earlier request. */
export type RequestReminderMessage = NotificationMessage & {
  requestReminder: { batchId: string; count: number };
};

type Pending = {
  userId: string;
  spaceId: string;
  botId: string;
  threadId: string;
  runId: string;
  eventId: string;
  createdAt: Date;
  groupId: string | null;
  taskBotId: string | null;
  taskKey: string | null;
};

type Deps = {
  prisma: PrismaClient;
  notifications: NotificationProvider;
  /** The account's notification settings, with its pause and per-Mico choices. */
  settings: (userId: string) => Promise<NotificationSettings>;
  now?: Date;
  signal?: AbortSignal;
};

/** Counts only: no Mico, conversation or request text. */
export function requestReminderText(count: number) {
  return {
    title: "Mycellios",
    body: count === 1
      ? "1 request is still waiting for your answer."
      : `${count} requests are still waiting for your answer.`,
  };
}

/** The worker's reconciliation step; no model run. */
export async function sweepRequestReminders(deps: Deps): Promise<{ sent: number }> {
  const now = deps.now ?? new Date();
  return runAsSystem("remind people of their unanswered requests", async () => {
    const batches = new Map<string, Pending[]>();
    for (const row of await pendingRequests(deps.prisma, now)) {
      const key = JSON.stringify([row.userId, row.spaceId]);
      const batch = batches.get(key);
      if (batch) batch.push(row);
      else batches.set(key, [row]);
    }
    let sent = 0;
    for (const batch of batches.values()) {
      if (deps.signal?.aborted) break;
      try {
        if (await remind(deps, batch, now)) sent += 1;
      } catch (error) {
        getLogger().warn("request_reminder.failed", { error: error instanceof Error ? error.name : "unknown" });
      }
    }
    return { sent };
  });
}

/**
 * Notified requests that still wait: the run waits on that same event, and its Mico, conversation
 * and membership are live. Spaces reminded within the cooldown are left out.
 */
async function pendingRequests(prisma: Pick<PrismaClient, "$queryRaw">, now: Date, eventIds?: string[]): Promise<Pending[]> {
  const since = new Date(now.getTime() - REQUEST_REMINDER_MAX_AGE_MS).toISOString();
  const due = new Date(now.getTime() - REQUEST_REMINDER_DELAY_MS).toISOString();
  const cooldown = new Date(now.getTime() - REQUEST_REMINDER_COOLDOWN_MS).toISOString();
  return prisma.$queryRaw<Pending[]>`
    SELECT q."userId", q."spaceId", q."botId", q."threadId", q."runId", q."eventId", q."createdAt",
      t."groupId", t."taskBotId", t."taskKey"
    FROM notification_requests q
    JOIN runs r ON r.id = q."runId" AND r."userId" = q."userId" AND r."spaceId" = q."spaceId"
      AND r."botId" = q."botId" AND r."threadId" = q."threadId" AND r.status = 'waiting_input'
      AND (r."requestedByUserId" IS NULL OR r."requestedByUserId" = q."userId")
    JOIN bots b ON b.id = q."botId" AND b."userId" = q."userId" AND b."spaceId" = q."spaceId"
      AND b."archivedAt" IS NULL
    JOIN threads t ON t.id = q."threadId" AND t."userId" = q."userId" AND t."spaceId" = q."spaceId"
      AND t."memberUserId" IS NULL AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL
    LEFT JOIN web_push_settings w ON w."userId" = q."userId"
    WHERE (${eventIds ?? null}::text[] IS NULL OR q."eventId" = ANY(${eventIds ?? []}::text[]))
      AND w.settings->>'level' IS DISTINCT FROM 'off'
      AND w.settings->'bots'->>q."botId" IS DISTINCT FROM 'off'
      AND COALESCE((w.settings->>'mutedUntil')::timestamptz, '-infinity') <= ${now.toISOString()}::timestamptz
      AND q.kind = 'help' AND q."resolvedAt" IS NULL AND q."createdAt" > ${since}::timestamptz
      AND q."createdAt" <= ${due}::timestamptz
      AND (b."notifyOnFinish" OR t."groupId" IS NOT NULL)
      AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId" = q."spaceId" AND m."userId" = q."userId")
      AND q."eventId" = (SELECT e.id FROM events e WHERE e."runId" = q."runId" AND e.type = 'run.waiting_input'
        ORDER BY e.seq DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM notification_requests d
        WHERE d."runId" = ${MARKER_RUN} || q."runId" AND d."eventId" = q."eventId")
      AND NOT EXISTS (SELECT 1 FROM notification_requests c
        WHERE c."userId" = q."userId" AND c."spaceId" = q."spaceId" AND c.kind = ${MARKER_KIND}
          AND c."createdAt" > ${cooldown}::timestamptz)
    ORDER BY q."createdAt", q.id
    LIMIT ${SWEEP_LIMIT}`;
}

async function remind(deps: Deps, pending: Pending[], now: Date): Promise<boolean> {
  const { userId, spaceId } = pending[0]!;
  const settings = await deps.settings(userId);
  // Muted Micos and a paused or switched-off account stay unrecorded, so they are decided again later.
  const rows = pending.filter((row) =>
    now.getTime() - row.createdAt.getTime() >= REQUEST_REMINDER_DELAY_MS &&
    notificationAllowed(settings, row.botId, "help", now.getTime()));
  const first = rows[0];
  if (!first) return false;
  if (deps.notifications.hasPushRecipient && !(await deps.notifications.hasPushRecipient(userId))) return false;
  // Unknown delivery outcomes keep their claim. A definitive rejection can be retried.
  const claimed = await claim(deps.prisma, rows, now);
  if (!claimed) return false;

  const batchId = `request-reminder-${createHash("sha256")
    .update(JSON.stringify([userId, spaceId, rows.map((row) => row.eventId).sort()]))
    .digest("hex").slice(0, 40)}`;
  const message: RequestReminderMessage = {
    kind: "help",
    requestId: first.eventId,
    ...requestReminderText(rows.length),
    requestReminder: { batchId, count: rows.length },
    botId: first.botId,
    threadId: first.threadId,
    ...(first.groupId ? { groupId: first.groupId }
      : first.taskBotId === first.botId ? { taskThreadId: first.threadId } : {}),
    ...(isTaskConversation(first, first.botId) ? { taskConversation: true } : {}),
  };
  const context: AdapterContext = {
    operationId: batchId, traceId: batchId, runId: first.runId, userId, spaceId,
    botId: first.botId, signal: AbortSignal.timeout(20_000),
  };
  if (deps.notifications.deliver) {
    if (await deps.notifications.deliver(message, context) !== "delivered") {
      await deps.prisma.notificationRequest.deleteMany({
        where: { userId, spaceId, kind: MARKER_KIND, id: { in: claimed } },
      });
      return false;
    }
  } else {
    await deps.notifications.send(message, context);
  }
  getLogger().info("request_reminder.sent", { "request.count": rows.length });
  return true;
}

/** One claim per person and Space at a time, across workers. */
async function claim(prisma: PrismaClient, rows: Pending[], now: Date): Promise<string[] | undefined> {
  const { userId, spaceId } = rows[0]!;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`request-reminder:${userId}:${spaceId}`}, 0))::text`;
    // Recheck the complete batch under the lock. If it changed, regroup on the next sweep.
    const live = await pendingRequests(tx, now, rows.map(row => row.eventId));
    if (live.length !== rows.length) return undefined;
    const data = rows.map(row => ({
      id: randomUUID(), userId, spaceId, botId: row.botId, threadId: row.threadId,
      runId: `${MARKER_RUN}${row.runId}`, eventId: row.eventId, kind: MARKER_KIND,
      createdAt: now, resolvedAt: now,
    }));
    await tx.notificationRequest.createMany({ data });
    return data.map(row => row.id);
  });
}
