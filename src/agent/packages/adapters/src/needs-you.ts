import { MessageBlock } from "@mycellios/contracts";
import {
  forgottenScratchpadItems,
  isApprovalAskBlock,
  isSecretAskBlock,
  mergeNeedsYou,
  plainTextFromMarkdown,
  PENDING_REVIEW_STALE_MS,
  PROACTIVE_LOOK_SOURCE,
  ROUTINE_TEST_NONCE_PREFIX,
  WAITING_ON_USER_RUN_STATUSES,
  type NeedsYouCandidate,
} from "@mycellios/core";
import { FAILED_WORK_WINDOW_DAYS, isOrdinaryMicoScriptQuestion, type PrismaClient } from "@mycellios/db";
import type { NeedsYouItem } from "@mycellios/contracts";
import { ownerStartedTurns } from "./proactive-look.js";

/**
 * Reads the sources of the merged "Needs you" list (specs/proactive-micos, phase 3) for one person
 * in one Space. Read-only, no model. Only the caller's own Micos are read; a Space member's turn,
 * a member's conversation and an outside messaging chat never appear, and nothing archived or
 * being deleted does. Every read is bounded.
 */

type Scope = { spaceId: string; userId: string };

/** Bounds of each read: the list is a summary, never an archive. */
export const NEEDS_YOU_BOT_LIMIT = 200;
export const NEEDS_YOU_WAITING_LIMIT = 50;
export const NEEDS_YOU_FAILED_LIMIT = 50;
export const NEEDS_YOU_SCRATCHPAD_LIMIT = 200;
export const NEEDS_YOU_LOOK_LIMIT = 50;
/** A raised look older than this stops being listed; phase 2 pauses unanswered looks before that. */
export const NEEDS_YOU_RAISED_LOOK_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Threads the person owns and still sees: not archived or being deleted, not a member's, not an outside chat. */
function ownThread(userId: string) {
  return { userId, externalConversationId: null, memberUserId: null, archivedAt: null, deleteAfter: null };
}

/** A turn the owner (or nobody) started; a Space member's turn is the member's to answer. */
function notMemberTurn(userId: string) {
  return { OR: [{ requestedByUserId: null }, { requestedByUserId: userId }] };
}

type Bot = { id: string; name: string; color: string; mainThreadId: string | null };

const threadOf = (bot: Bot, threadId: string | null) => (threadId && threadId !== bot.mainThreadId ? threadId : null);

/** What a waiting ask is, and its text only when it is an ordinary question. */
function classifyAsk(blocks: unknown): { kind: "approval" | "question"; detail: string | null } | null {
  const parsed = MessageBlock.array().safeParse(blocks);
  if (!parsed.success) return null;
  const ask = [...parsed.data].reverse().find((block) => block.kind === "ask" && block.status !== "answered");
  if (!ask || ask.kind !== "ask") return null;
  if (isApprovalAskBlock(ask) || ask.approvalEffectId || ask.plan || ask.media || ask.appLaunch) return { kind: "approval", detail: null };
  // Secrets, locations, instruction updates and sites are asked in the chat; their content stays there.
  if (isSecretAskBlock(ask) || !isOrdinaryMicoScriptQuestion(ask)) return { kind: "question", detail: null };
  return { kind: "question", detail: plainTextFromMarkdown(ask.text).trim() || null };
}

async function waitingItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>): Promise<NeedsYouCandidate[]> {
  const runs = await prisma.run.findMany({
    where: {
      spaceId: scope.spaceId,
      userId: scope.userId,
      botId: { in: [...bots.keys()] },
      status: { in: [...WAITING_ON_USER_RUN_STATUSES] },
      ...notMemberTurn(scope.userId),
      thread: ownThread(scope.userId),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: NEEDS_YOU_WAITING_LIMIT,
    select: { id: true, botId: true, threadId: true, status: true, updatedAt: true },
  });
  const asking = runs.filter((run) => run.status === "waiting_input");
  const messages = asking.length
    ? await prisma.message.findMany({
        where: { runId: { in: asking.map((run) => run.id) }, threadId: { in: asking.map((run) => run.threadId) }, role: "bot" },
        orderBy: { seq: "desc" },
        take: 200,
        select: { runId: true, blocks: true },
      })
    : [];
  return runs.flatMap((run): NeedsYouCandidate[] => {
    const bot = bots.get(run.botId);
    if (!bot) return [];
    const base = { key: `run:${run.id}`, botId: bot.id, botName: bot.name, botColor: bot.color, count: 1,
      since: run.updatedAt, threadId: threadOf(bot, run.threadId) };
    if (run.status === "waiting_takeover") return [{ ...base, kind: "takeover" as const, detail: null }];
    // The newest bot message of the run that still holds an unanswered ask decides; none found is a question.
    for (const message of messages) {
      if (message.runId !== run.id) continue;
      const ask = classifyAsk(message.blocks);
      if (ask) return [{ ...base, ...ask }];
    }
    return [{ ...base, kind: "question" as const, detail: null }];
  });
}

/**
 * Turns that failed in the last day and that nothing replaced, as the sidebar counts them
 * (failedWorkByBot): the newest run of its thread, not retried, and no later completed run of the
 * same routine. One item per conversation; a routine's failure is its own kind.
 */
async function failedItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const failed = await prisma.run.findMany({
    where: {
      spaceId: scope.spaceId,
      userId: scope.userId,
      botId: { in: [...bots.keys()] },
      status: "failed",
      createdAt: { gt: new Date(now.getTime() - FAILED_WORK_WINDOW_DAYS * DAY_MS) },
      ...notMemberTurn(scope.userId),
      thread: ownThread(scope.userId),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: NEEDS_YOU_FAILED_LIMIT,
    select: { id: true, botId: true, threadId: true, routineId: true, createdAt: true, updatedAt: true, routine: { select: { name: true } } },
  });
  if (!failed.length) return [];
  const threadIds = [...new Set(failed.map((run) => run.threadId))];
  const routineIds = [...new Set(failed.flatMap((run) => (run.routineId ? [run.routineId] : [])))];
  const [latestByThread, retries, completedByRoutine] = await Promise.all([
    prisma.run.groupBy({ by: ["threadId"], where: { threadId: { in: threadIds } }, _max: { createdAt: true } }),
    prisma.run.findMany({ where: { retryOfRunId: { in: failed.map((run) => run.id) } }, select: { retryOfRunId: true } }),
    routineIds.length
      ? prisma.run.groupBy({ by: ["routineId"], where: { routineId: { in: routineIds }, status: "completed" }, _max: { createdAt: true } })
      : Promise.resolve([]),
  ]);
  const latest = new Map(latestByThread.map((row) => [row.threadId, row._max.createdAt?.getTime() ?? 0]));
  const retried = new Set(retries.map((row) => row.retryOfRunId));
  const completed = new Map(completedByRoutine.map((row) => [row.routineId, row._max.createdAt?.getTime() ?? 0]));
  return failed.flatMap((run): NeedsYouCandidate[] => {
    const bot = bots.get(run.botId);
    const created = run.createdAt.getTime();
    if (!bot || retried.has(run.id) || (latest.get(run.threadId) ?? created) > created) return [];
    if (run.routineId && (completed.get(run.routineId) ?? 0) > created) return [];
    const base = { key: `failed:${run.id}`, botId: bot.id, botName: bot.name, botColor: bot.color, count: 1,
      since: run.updatedAt, threadId: threadOf(bot, run.threadId) };
    return run.routineId
      ? [{ ...base, kind: "failed_routine" as const, detail: run.routine?.name ?? null }]
      : [{ ...base, kind: "failed_work" as const, detail: null }];
  });
}

/** Phase 1: open items nobody touched for a day, one item per Mico, titled by the oldest. */
async function forgottenItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const rows = await prisma.scratchpadItem.findMany({
    where: {
      spaceId: scope.spaceId,
      userId: scope.userId,
      botId: { in: [...bots.keys()] },
      status: { in: ["open", "parked"] },
      updatedAt: { lte: new Date(now.getTime() - PENDING_REVIEW_STALE_MS) },
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: NEEDS_YOU_SCRATCHPAD_LIMIT,
    select: { id: true, botId: true, title: true, updatedAt: true },
  });
  const perBot = new Map<string, typeof rows>();
  for (const row of forgottenScratchpadItems(rows, now)) perBot.set(row.botId, [...(perBot.get(row.botId) ?? []), row]);
  return [...perBot].flatMap(([botId, items]) => {
    const bot = bots.get(botId);
    const oldest = items[0];
    if (!bot || !oldest) return [];
    return [{ key: `forgotten:${botId}`, kind: "forgotten" as const, botId, botName: bot.name, botColor: bot.color,
      count: items.length, since: oldest.updatedAt, threadId: null, detail: oldest.title }];
  });
}

/**
 * Phase 2: each Mico's newest raised look (completed, not quiet, not a person's "Run now") in the
 * last days, while the person has not started a turn in that chat since.
 */
async function raisedLookItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const runs = await prisma.run.findMany({
    where: {
      spaceId: scope.spaceId,
      userId: scope.userId,
      botId: { in: [...bots.keys()] },
      status: "completed",
      quiet: false,
      createdAt: { gte: new Date(now.getTime() - NEEDS_YOU_RAISED_LOOK_WINDOW_MS) },
      routine: { createdByTokenName: PROACTIVE_LOOK_SOURCE, spaceId: scope.spaceId, userId: scope.userId },
      thread: ownThread(scope.userId),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: NEEDS_YOU_LOOK_LIMIT,
    select: { id: true, botId: true, threadId: true, createdAt: true, updatedAt: true, clientNonce: true },
  });
  const newest = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    if ((run.clientNonce ?? "").startsWith(ROUTINE_TEST_NONCE_PREFIX) || newest.has(run.botId)) continue;
    newest.set(run.botId, run);
  }
  if (!newest.size) return [];
  const replies = await prisma.run.groupBy({
    by: ["threadId"],
    where: { userId: scope.userId, threadId: { in: [...new Set([...newest.values()].map((run) => run.threadId))] }, ...ownerStartedTurns(scope.userId) },
    _max: { createdAt: true },
  });
  const lastReply = new Map(replies.map((row) => [row.threadId, row._max.createdAt?.getTime() ?? 0]));
  return [...newest.values()].flatMap((run) => {
    const bot = bots.get(run.botId);
    if (!bot || (lastReply.get(run.threadId) ?? 0) > run.createdAt.getTime()) return [];
    return [{ key: `look:${run.id}`, kind: "raised_look" as const, botId: bot.id, botName: bot.name, botColor: bot.color,
      count: 1, since: run.updatedAt, threadId: threadOf(bot, run.threadId), detail: null }];
  });
}

/** The ranked list for one person in one Space. */
export async function collectNeedsYou(prisma: PrismaClient, scope: Scope, now: Date = new Date()): Promise<NeedsYouItem[]> {
  const rows = await prisma.bot.findMany({
    where: { spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: NEEDS_YOU_BOT_LIMIT,
    select: { id: true, name: true, color: true, thread: { select: { id: true } } },
  });
  const bots = new Map(rows.map((row) => [row.id, { id: row.id, name: row.name, color: row.color, mainThreadId: row.thread?.id ?? null }]));
  if (!bots.size) return [];
  const sources = await Promise.all([
    waitingItems(prisma, scope, bots),
    failedItems(prisma, scope, bots, now),
    raisedLookItems(prisma, scope, bots, now),
    forgottenItems(prisma, scope, bots, now),
  ]);
  return mergeNeedsYou(sources.flat());
}
