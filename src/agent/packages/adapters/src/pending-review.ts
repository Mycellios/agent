import type { PrismaClient } from "@mycellios/db";
import {
  PENDING_REVIEW_EVERY_MINUTES,
  PENDING_REVIEW_NOTICE,
  PENDING_REVIEW_PROMPT,
  PENDING_REVIEW_ROUTINE_NAME,
  pendingReviewEnabled,
} from "@mycellios/core";
import { appendEventInTransaction } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

/**
 * Makes sure a Mico that keeps open work also reviews it (specs/proactive-micos, phase 1).
 * The first scratchpad item adds one ordinary routine, "Pending review", that watches for items
 * nobody touched for a day and then runs one short turn in the Mico's main chat. It is a normal
 * routine: its owner sees, pauses or deletes it. The creation is recorded once in the main chat
 * (a thread.meta notice, under the thread lock) so two simultaneous calls make one routine and a
 * routine the owner deleted is never made again. Off unless MYCELLIOS_PENDING_REVIEW is set.
 */
export async function ensurePendingReviewRoutine(
  deps: ScheduleToolDeps,
  input: { spaceId: string; botId: string; userId: string; threadId: string; inGroup?: boolean },
  env: Record<string, string | undefined> = process.env,
): Promise<"created" | "exists" | "off" | "skipped"> {
  if (!pendingReviewEnabled(env)) return "off";
  // A group's room is shared; the review belongs to the Mico's own main chat.
  if (input.inGroup) return "skipped";
  const main = await deps.prisma.thread.findFirst({
    where: { botId: input.botId, spaceId: input.spaceId, userId: input.userId },
    select: { id: true },
  });
  if (!main) return "skipped";

  const markerId = await deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${main.id} FOR UPDATE`;
    const [marked, routine] = await Promise.all([
      tx.event.findFirst({
        where: { threadId: main.id, type: "thread.meta", payload: { path: ["notice"], equals: PENDING_REVIEW_NOTICE } },
        select: { id: true },
      }),
      tx.routine.findFirst({
        where: { spaceId: input.spaceId, botId: input.botId, name: PENDING_REVIEW_ROUTINE_NAME },
        select: { id: true },
      }),
    ]);
    if (marked || routine) return null;
    const event = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: main.id,
      botId: input.botId,
      type: "thread.meta",
      payload: { notice: PENDING_REVIEW_NOTICE },
    });
    return event.id;
  });
  if (!markerId) return "exists";

  const created = await createScheduleFromTool(deps, {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    threadId: input.threadId,
    runIn: "chat",
    name: PENDING_REVIEW_ROUTINE_NAME,
    prompt: PENDING_REVIEW_PROMPT,
    schedule: { watch: { kind: "pending", everyMinutes: PENDING_REVIEW_EVERY_MINUTES } },
  }).catch((error: unknown) => ({ error: error instanceof Error ? error.name : "failed" }));
  if ("error" in created) {
    // Nothing was made: forget the claim so a later item can try again.
    await deps.prisma.event.deleteMany({ where: { id: markerId } }).catch(() => undefined);
    getLogger().warn("pending_review.not_created", { reason: String(created.error).slice(0, 200) });
    return "skipped";
  }
  return "created";
}

/** True for the managed review routine of this Mico: its turn gets only the review's tools. */
export async function isPendingReviewRun(
  prisma: PrismaClient,
  run: { routineId: string | null; spaceId: string; userId: string; botId: string },
): Promise<boolean> {
  if (!run.routineId) return false;
  const routine = await prisma.routine.findUnique({
    where: { id: run.routineId },
    select: { spaceId: true, userId: true, botId: true, name: true, watch: true },
  });
  const watch = routine?.watch as { kind?: unknown } | null | undefined;
  return (
    routine != null &&
    routine.spaceId === run.spaceId &&
    routine.userId === run.userId &&
    routine.botId === run.botId &&
    routine.name === PENDING_REVIEW_ROUTINE_NAME &&
    watch?.kind === "pending"
  );
}
