import type { PrismaClient } from "@mycellios/db";
import { ORPCError } from "@orpc/server";

const DAY_MS = 86_400_000;
/** Only new accounts are asked, so the answer is about a first useful task. */
const ASKED_FOR_MS = 30 * DAY_MS;
const MAX_ANSWERS = 3;

/** Asks until the person says yes, at most once a day and three times in all. */
export function asksTaskFeedback(
  accountCreatedAt: Date,
  answers: { useful: boolean | null; createdAt: Date }[],
  now = Date.now(),
): boolean {
  return (
    now - accountCreatedAt.getTime() < ASKED_FOR_MS &&
    answers.length < MAX_ANSWERS &&
    answers.every((answer) => !answer.useful && now - answer.createdAt.getTime() >= DAY_MS)
  );
}

/** Only the person's own finished task counts. A later answer never takes a yes back. */
export async function saveTaskFeedback(
  prisma: PrismaClient,
  userId: string,
  runId: string,
  useful: boolean | null,
): Promise<void> {
  const run = await prisma.run.findFirst({
    where: {
      id: runId,
      OR: [{ requestedByUserId: userId }, { userId, requestedByUserId: null }],
      trigger: "user",
      status: "completed",
      firstResponseAt: { not: null },
    },
    select: { id: true },
  });
  if (!run) throw new ORPCError("BAD_REQUEST", { message: "This task is not finished" });
  await prisma.taskFeedback.upsert({
    where: { runId: run.id },
    create: { runId: run.id, userId, useful },
    update: useful ? { useful } : {},
  });
}
