import { ACTIVE_RUN_STATUSES, BACKGROUND_RUN_TRIGGERS, plainTextFromMarkdown } from "@mycellios/core";

import type { PrismaClient } from "./client.js";
import { Prisma } from "./client.js";

export const activeRunStatuses = [...ACTIVE_RUN_STATUSES];
const backgroundRunTriggers = [...BACKGROUND_RUN_TRIGGERS];
const userVisibleBotRunTriggers = ["bot_message", ...BACKGROUND_RUN_TRIGGERS];

/**
 * Active conversational/foreground runs for a bot's sidebar status. Background
 * ticket runs keep working silently, so they must not make the avatar spin.
 */
export const activeRunSelection = {
  where: {
    status: { in: activeRunStatuses },
    trigger: { notIn: backgroundRunTriggers },
    // Work waiting for the Mico's away PC (specs/pc-away-work) is not activity either,
    waitingForDevice: null,
    // nor a routine run waiting for a usage limit's reset (all three columns are compared
    // with IS NOT NULL or to a value, so the NOT never meets SQL NULL).
    NOT: { status: "queued", limitResetAt: { not: null }, wakeAt: { not: null } },
  },
  orderBy: { createdAt: "desc" as const },
  select: { status: true, threadId: true },
} as const;

/** Waiting, running, then leased work wins over queued work, regardless of creation order. */
export function primaryActiveRun<T extends { status: string; threadId?: string }>(runs: readonly T[], threadId?: string): T | undefined {
  const selected = threadId ? runs.filter(run => run.threadId === threadId) : runs;
  return (
    selected.find((run) => run.status === "waiting_takeover" || run.status === "waiting_input") ??
    selected.find((run) => run.status === "running") ??
    selected.find((run) => run.status === "leased") ??
    selected[0]
  );
}

/** Latest user-visible run per thread, bounded in SQL rather than by Prisma in memory. */
export async function withLatestBotRuns<T extends { thread: { id: string } | null }>(
  prisma: PrismaClient,
  parents: T[],
) {
  const threadIds = parents.flatMap((parent) => (parent.thread ? [parent.thread.id] : []));
  const loaded =
    threadIds.length === 0
      ? []
      : await prisma.$queryRaw<Array<{ id: string; threadId: string; status: string; updatedAt: Date }>>(Prisma.sql`
    SELECT r.id, r."threadId", r.status, r."updatedAt"
    FROM unnest(${threadIds}::text[]) AS t(id)
    CROSS JOIN LATERAL (
      SELECT id, "threadId", status, "updatedAt"
      FROM runs
      WHERE "threadId" = t.id AND trigger NOT IN (${Prisma.join(userVisibleBotRunTriggers)})
      ORDER BY "createdAt" DESC, id DESC
      LIMIT 1
    ) r
  `);
  const byThread = new Map(loaded.map((run) => [run.threadId, run]));
  return parents.map((parent) => {
    const run = parent.thread ? byThread.get(parent.thread.id) : undefined;
    return {
      ...parent,
      thread: parent.thread ? { ...parent.thread, runs: run ? [run] : [] } : null,
    };
  });
}

export function previewFromBlocks(blocks: unknown): string {
  const rows = Array.isArray(blocks) ? blocks : [];
  for (const block of rows) {
    // A routine run marker names its routine; the answer stays in the routine conversation.
    if (
      block &&
      typeof block === "object" &&
      (block as { kind?: unknown }).kind === "routine_run" &&
      typeof (block as { routineName?: unknown }).routineName === "string"
    ) {
      return (block as { routineName: string }).routineName;
    }
    if (
      block &&
      typeof block === "object" &&
      "text" in block &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      return plainTextFromMarkdown((block as { text: string }).text);
    }
  }
  return "";
}
