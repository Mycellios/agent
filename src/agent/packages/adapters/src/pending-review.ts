import { MicoOverrides } from "@mycellios/contracts";
import {
  managedRoutineSource,
  PENDING_REVIEW_CLAIM_TTL_MS,
  PENDING_REVIEW_EVERY_MINUTES,
  PENDING_REVIEW_PROMPT,
  PENDING_REVIEW_ROUTINE_NAME,
  PENDING_REVIEW_SOURCE,
  pendingReviewEnabled,
} from "@mycellios/core";
import { type PrismaClient, withTransactionRetry } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { createScheduleFromTool, type ScheduleToolDeps } from "./schedule-tools.js";

type PendingReviewState = { state: "creating" | "created"; at: string } | null;

/**
 * Writes the Mico's pending-review record under a lock on its row, so concurrent callers take
 * turns. `decide` sees the current record and returns the new one (undefined keeps it) plus the
 * answer. The record lives in the Mico's preferences, not in the chat, so clearing the history
 * never brings a deleted routine back.
 */
async function withReviewRecord<T>(
  prisma: PrismaClient,
  scope: { spaceId: string; botId: string; userId: string },
  decide: (current: PendingReviewState, tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<{ next?: PendingReviewState; result: T }>,
): Promise<T | undefined> {
  return withTransactionRetry(() => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bots WHERE id = ${scope.botId} FOR UPDATE`;
    const bot = await tx.bot.findFirst({
      where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
      select: { micoPreferences: true },
    });
    if (!bot) return undefined;
    // Preferences this server cannot read (a newer key, say) are left exactly as they are:
    // rewriting them would erase the owner's settings, so the review is simply not set up.
    const parsed = bot.micoPreferences == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(bot.micoPreferences);
    if (!parsed.success) return undefined;
    const preferences = parsed.data;
    const { next, result } = await decide(preferences.pendingReview ?? null, tx);
    if (next !== undefined) {
      const { pendingReview: _old, ...rest } = preferences;
      await tx.bot.update({
        where: { id: scope.botId },
        data: { micoPreferences: next ? { ...rest, pendingReview: next } : rest },
      });
    }
    return result;
  }));
}

/**
 * Makes sure a Mico that keeps open work also reviews it (specs/proactive-micos, phase 1).
 * The first scratchpad item adds one ordinary routine, "Pending review", that watches for items
 * nobody touched for a day and then runs one short turn in the Mico's main chat. The routine is
 * marked in its provenance, so it is recognised after a rename. Its owner sees, pauses or
 * deletes it, and a record in the Mico's preferences, written under a row lock, makes two
 * simultaneous calls make one routine and a deleted one final. A claim abandoned by a crash is
 * retried after PENDING_REVIEW_CLAIM_TTL_MS. On unless MYCELLIOS_PENDING_REVIEW is 0, false or off.
 */
export async function ensurePendingReviewRoutine(
  deps: ScheduleToolDeps,
  input: { spaceId: string; botId: string; userId: string; threadId: string; inGroup?: boolean },
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
): Promise<"created" | "exists" | "off" | "skipped"> {
  if (!pendingReviewEnabled(env)) return "off";
  // A group's room is shared; the review belongs to the Mico's own main chat.
  if (input.inGroup) return "skipped";
  const prisma = deps.prisma;

  const claim = await withReviewRecord<"claimed" | "exists">(prisma, input, async (current, tx) => {
    if (current?.state === "created") return { result: "exists" };
    const claimedAt = current ? Date.parse(current.at) : Number.NaN;
    if (current?.state === "creating" && now.getTime() - claimedAt < PENDING_REVIEW_CLAIM_TTL_MS) {
      return { result: "exists" };
    }
    // A routine from an abandoned attempt (or made before the record existed) counts as made.
    const made = await tx.routine.findFirst({
      where: { spaceId: input.spaceId, botId: input.botId, createdByTokenName: PENDING_REVIEW_SOURCE, createdByTokenId: null },
      select: { id: true },
    });
    if (made) return { next: { state: "created", at: now.toISOString() }, result: "exists" };
    return { next: { state: "creating", at: now.toISOString() }, result: "claimed" };
  });
  if (claim === undefined) return "skipped";
  if (claim === "exists") return "exists";

  const created = await Promise.resolve().then(() => createScheduleFromTool(deps, {
    spaceId: input.spaceId,
    botId: input.botId,
    userId: input.userId,
    threadId: input.threadId,
    runIn: "chat",
    name: PENDING_REVIEW_ROUTINE_NAME,
    prompt: PENDING_REVIEW_PROMPT,
    schedule: { watch: { kind: "pending", everyMinutes: PENDING_REVIEW_EVERY_MINUTES } },
    // Counted and inserted under the main chat's and then the Mico's lock, like every other creator.
    provenance: { createdByTokenName: PENDING_REVIEW_SOURCE },
  })).catch((error: unknown) => ({ error: error instanceof Error ? error.name : "failed" }));

  if ("error" in created) {
    // Nothing usable was made. Drop a half-made (inactive) row from this attempt and release
    // the claim so a later item can try again; never touch an older or an owner-paused one.
    await prisma.routine
      .deleteMany({
        where: {
          spaceId: input.spaceId,
          botId: input.botId,
          createdByTokenName: PENDING_REVIEW_SOURCE,
          createdByTokenId: null,
          active: false,
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      })
      .catch(() => undefined);
    await withReviewRecord(prisma, input, async () => ({ next: null, result: null })).catch(() => undefined);
    getLogger().warn("pending_review.not_created", { reason: String(created.error).slice(0, 200) });
    return "skipped";
  }
  await withReviewRecord(prisma, input, async () => ({
    next: { state: "created", at: now.toISOString() },
    result: null,
  })).catch(() => undefined);
  return "created";
}

/**
 * True for the managed review routine of this Mico (by its provenance, so a rename or a routine
 * that merely shares the name changes nothing): its turn gets only the review's tools.
 */
export async function isPendingReviewRun(
  prisma: PrismaClient,
  run: { routineId: string | null; spaceId: string; userId: string; botId: string },
): Promise<boolean> {
  // A deleted routine's queued run has lost its link (set null). It is still restricted: the
  // restriction only narrows the tools, and nothing else says it was not the review.
  if (!run.routineId) return true;
  const routine = await prisma.routine.findUnique({
    where: { id: run.routineId },
    select: { spaceId: true, userId: true, botId: true, createdByTokenName: true, createdByTokenId: true },
  });
  if (!routine) return true;
  return (
    routine.spaceId === run.spaceId &&
    routine.userId === run.userId &&
    routine.botId === run.botId &&
    managedRoutineSource(routine) === PENDING_REVIEW_SOURCE
  );
}
