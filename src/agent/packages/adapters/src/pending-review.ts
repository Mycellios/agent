import {
  PENDING_REVIEW_EVERY_MINUTES,
  PENDING_REVIEW_PROMPT,
  PENDING_REVIEW_ROUTINE_NAME,
  pendingReviewEnabled,
} from "@mycellios/core";
import { getLogger } from "@mycellios/logging";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

/**
 * Makes sure a Mico that keeps open work also reviews it (specs/proactive-micos, phase 1).
 * The first scratchpad item adds one ordinary routine, "Pending review", that watches for items
 * nobody touched for a day and then runs one short turn in the Mico's main chat. It is a normal
 * routine: its owner sees, pauses or deletes it, and a deleted or paused one is never remade.
 * Off unless the operator sets MYCELLIOS_PENDING_REVIEW.
 */
export async function ensurePendingReviewRoutine(
  deps: ScheduleToolDeps,
  input: { spaceId: string; botId: string; userId: string; threadId: string; inGroup?: boolean },
  env: Record<string, string | undefined> = process.env,
): Promise<"created" | "exists" | "off" | "skipped"> {
  if (!pendingReviewEnabled(env)) return "off";
  // A group's room is shared; the review belongs to the Mico's own main chat.
  if (input.inGroup) return "skipped";
  const existing = await deps.prisma.routine.findFirst({
    where: { spaceId: input.spaceId, botId: input.botId, name: PENDING_REVIEW_ROUTINE_NAME },
    select: { id: true },
  });
  if (existing) return "exists";
  const created = await createScheduleFromTool(deps, {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    threadId: input.threadId,
    runIn: "chat",
    name: PENDING_REVIEW_ROUTINE_NAME,
    prompt: PENDING_REVIEW_PROMPT,
    schedule: { watch: { kind: "pending", everyMinutes: PENDING_REVIEW_EVERY_MINUTES } },
  });
  if ("error" in created) {
    getLogger().warn("pending_review.not_created", { reason: String(created.error).slice(0, 200) });
    return "skipped";
  }
  return "created";
}
