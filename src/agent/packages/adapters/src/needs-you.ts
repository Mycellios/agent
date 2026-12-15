import { MessageBlock } from "@mycellios/contracts";
import {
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
import { FAILED_WORK_WINDOW_DAYS, isOrdinaryMicoScriptQuestion, Prisma, type PrismaClient } from "@mycellios/db";
import type { NeedsYouItem } from "@mycellios/contracts";
import { ownerStartedTurns } from "./proactive-look.js";
import { isBackupApprovalMessage } from "./server-failover.js";

/**
 * Reads the sources of the merged "Needs you" list (specs/proactive-micos, phase 3) for one person
 * in one Space. Read-only, no model. Only the caller's own Micos are read; a Space member's turn,
 * a member's conversation, an outside messaging chat and a group chat never appear, and nothing
 * archived or being deleted does. Every read is bounded, and every bound applies after the read
 * has already excluded what is not listed and ordered what is left by the list's own priority, so
 * a bound can only cut the least urgent items.
 */

type Scope = { spaceId: string; userId: string };

/** Bounds of each read: the list is a summary, never an archive. */
export const NEEDS_YOU_BOT_LIMIT = 200;
export const NEEDS_YOU_WAITING_LIMIT = 50;
export const NEEDS_YOU_FAILED_LIMIT = 50;
export const NEEDS_YOU_SCRATCHPAD_LIMIT = 200;
/** A raised look older than this stops being listed; phase 2 pauses unanswered looks before that. */
export const NEEDS_YOU_RAISED_LOOK_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A person's "Run now" of a routine, as a LIKE pattern (the prefix escaped). */
const TEST_NONCE_PATTERN = `${ROUTINE_TEST_NONCE_PREFIX.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/**
 * Threads the person owns, still sees and can open from the list: not archived or being deleted,
 * not a member's, not an outside chat, and only a Mico's main chat or one of its conversations.
 * Group chats are left out: a group is archived on the group, not on its thread, and the list
 * cannot open one (`task` needs a Mico's conversation); the group's own rows show what it needs.
 */
function ownThread(userId: string, botIds: string[]) {
  return {
    userId, externalConversationId: null, memberUserId: null, archivedAt: null, deleteAfter: null, groupId: null,
    OR: [{ botId: { in: botIds } }, { taskBotId: { in: botIds } }],
  };
}

/** The same rule in SQL, for the thread `t` of a run `r` of Mico r."botId". */
function ownThreadSql(userId: string) {
  return Prisma.sql`t."userId" = ${userId} AND t."externalConversationId" IS NULL AND t."memberUserId" IS NULL
    AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL AND t."groupId" IS NULL
    AND (t."botId" = r."botId" OR t."taskBotId" = r."botId")`;
}

/** A turn the owner (or nobody) started; a Space member's turn is the member's to answer. */
function notMemberTurn(userId: string) {
  return { OR: [{ requestedByUserId: null }, { requestedByUserId: userId }] };
}

type Bot = { id: string; name: string; color: string; mainThreadId: string | null };

/** The conversation to open: null for the Mico's own main chat; a thread of another kind is not listed. */
function threadOf(bot: Bot, run: { threadId: string; threadBotId: string | null; threadTaskBotId: string | null }): string | null | undefined {
  if (run.threadBotId === bot.id) return run.threadId === bot.mainThreadId ? null : undefined;
  if (run.threadTaskBotId === bot.id) return run.threadId;
  return undefined;
}

/** What a waiting ask is, and its text only when it is an ordinary question. */
export function classifyNeedsYouAsk(blocks: unknown): { kind: "approval" | "question"; detail: string | null } | null {
  // A paid backup card (switch to another model and pay per use) is an approval without an
  // approval effect; its provider, model and price stay in the chat.
  if (isBackupApprovalMessage(blocks)) return { kind: "approval", detail: null };
  const parsed = MessageBlock.array().safeParse(blocks);
  if (!parsed.success) return null;
  const ask = [...parsed.data].reverse().find((block) => block.kind === "ask" && block.status !== "answered");
  if (!ask || ask.kind !== "ask") return null;
  if (isApprovalAskBlock(ask) || ask.approvalEffectId || ask.plan || ask.media || ask.appLaunch
    || ask.actions?.some((action) => action.id === "allow-backup")) return { kind: "approval", detail: null };
  // Secrets, locations, instruction updates and sites are asked in the chat; their content stays there.
  if (isSecretAskBlock(ask) || !isOrdinaryMicoScriptQuestion(ask)) return { kind: "question", detail: null };
  return { kind: "question", detail: plainTextFromMarkdown(ask.text).trim() || null };
}

/**
 * Per waiting run, the newest bot message of that run (in the run's own thread) that still holds an
 * unanswered ask. One row per run, ties broken by id; `kind` and `status` stay readable beside the
 * sealed block, and the chosen rows are then read through the client so their content is opened.
 */
async function newestAsks(prisma: PrismaClient, runIds: string[]): Promise<Map<string, unknown>> {
  if (!runIds.length) return new Map();
  const picked = await prisma.$queryRaw<Array<{ id: string; runId: string }>>`
    SELECT DISTINCT ON (m."runId") m.id, m."runId"
    FROM messages m
    JOIN runs r ON r.id = m."runId" AND r."threadId" = m."threadId"
    WHERE m."runId" IN (${Prisma.join(runIds)}) AND m.role = 'bot'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.blocks) = 'array' THEN m.blocks ELSE '[]'::jsonb END) b
        WHERE jsonb_typeof(b) = 'object' AND b->>'kind' = 'ask' AND COALESCE(b->>'status', '') <> 'answered')
    ORDER BY m."runId", m.seq DESC, m.id DESC
    LIMIT ${runIds.length}`;
  const rows = Array.isArray(picked) ? picked : [];
  if (!rows.length) return new Map();
  const messages = await prisma.message.findMany({
    where: { id: { in: rows.map((row) => row.id) }, runId: { in: runIds }, role: "bot" },
    take: rows.length,
    select: { runId: true, blocks: true },
  });
  return new Map(messages.flatMap((message) => (message.runId ? [[message.runId, message.blocks] as const] : [])));
}

/**
 * Waiting runs, the longest waiting first: an answer box (approval or question) before a takeover,
 * then by how long it waits, so a bound cuts the newest takeovers, never the oldest ask.
 */
async function waitingItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>): Promise<NeedsYouCandidate[]> {
  const botIds = [...bots.keys()];
  const runs = await prisma.run.findMany({
    where: {
      spaceId: scope.spaceId,
      userId: scope.userId,
      botId: { in: botIds },
      status: { in: [...WAITING_ON_USER_RUN_STATUSES] },
      ...notMemberTurn(scope.userId),
      thread: ownThread(scope.userId, botIds),
    },
    // "waiting_input" sorts before "waiting_takeover", matching the list's own order.
    orderBy: [{ status: "asc" }, { updatedAt: "asc" }, { id: "asc" }],
    take: NEEDS_YOU_WAITING_LIMIT,
    select: { id: true, botId: true, threadId: true, status: true, updatedAt: true, thread: { select: { botId: true, taskBotId: true } } },
  });
  const asks = await newestAsks(prisma, runs.filter((run) => run.status === "waiting_input").map((run) => run.id));
  return runs.flatMap((run): NeedsYouCandidate[] => {
    const bot = bots.get(run.botId);
    if (!bot) return [];
    const threadId = threadOf(bot, { threadId: run.threadId, threadBotId: run.thread.botId, threadTaskBotId: run.thread.taskBotId });
    if (threadId === undefined) return [];
    const base = { key: `run:${run.id}`, botId: bot.id, botName: bot.name, botColor: bot.color, count: 1, since: run.updatedAt, threadId };
    if (run.status === "waiting_takeover") return [{ ...base, kind: "takeover" as const, detail: null }];
    // No unanswered ask found (or none readable) is a question without text.
    const ask = asks.has(run.id) ? classifyNeedsYouAsk(asks.get(run.id)) : null;
    return [{ ...base, ...(ask ?? { kind: "question" as const, detail: null }) }];
  });
}

type FailedRow = {
  id: string; botId: string; threadId: string; routineId: string | null; trigger: string;
  routineName: string | null; updatedAt: Date; threadBotId: string | null; threadTaskBotId: string | null;
};

/**
 * Turns that failed in the last day and that nothing replaced, as the sidebar counts them
 * (failedWorkByBot): the newest run of its thread, not retried, and no later completed run of the
 * same routine. The query excludes the replaced ones before its bound, so resolved failures never
 * hide a standing one; the person's own work comes first, then the longest standing. One item per
 * conversation. A routine run stays a routine failure even when its routine was deleted
 * (`trigger = 'routine'`), as classifyManagedRoutineRun fails closed for such runs.
 */
async function failedItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const since = new Date(now.getTime() - FAILED_WORK_WINDOW_DAYS * DAY_MS);
  const rows = await prisma.$queryRaw<FailedRow[]>`
    SELECT r.id, r."botId", r."threadId", r."routineId", r.trigger, ro.name AS "routineName", r."updatedAt",
      t."botId" AS "threadBotId", t."taskBotId" AS "threadTaskBotId"
    FROM runs r
    JOIN threads t ON t.id = r."threadId"
    LEFT JOIN routines ro ON ro.id = r."routineId" AND ro."spaceId" = r."spaceId" AND ro."userId" = r."userId"
    WHERE r."spaceId" = ${scope.spaceId} AND r."userId" = ${scope.userId} AND r."botId" IN (${Prisma.join([...bots.keys()])})
      AND r.status = 'failed' AND r."createdAt" > ${since}
      AND (r."requestedByUserId" IS NULL OR r."requestedByUserId" = ${scope.userId})
      AND ${ownThreadSql(scope.userId)}
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n."threadId" = r."threadId"
        AND (n."createdAt" > r."createdAt" OR (n."createdAt" = r."createdAt" AND n.id > r.id)))
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n."retryOfRunId" = r.id)
      AND NOT (r."routineId" IS NOT NULL AND EXISTS (SELECT 1 FROM runs n WHERE n."routineId" = r."routineId"
        AND n.status = 'completed' AND n."createdAt" > r."createdAt"))
    ORDER BY (r."routineId" IS NOT NULL OR r.trigger = 'routine') ASC, r."updatedAt" ASC, r.id ASC
    LIMIT ${NEEDS_YOU_FAILED_LIMIT}`;
  return (Array.isArray(rows) ? rows : []).flatMap((run): NeedsYouCandidate[] => {
    const bot = bots.get(run.botId);
    if (!bot) return [];
    const threadId = threadOf(bot, run);
    if (threadId === undefined) return [];
    const base = { key: `failed:${run.id}`, botId: bot.id, botName: bot.name, botColor: bot.color, count: 1, since: run.updatedAt, threadId };
    return run.routineId || run.trigger === "routine"
      ? [{ ...base, kind: "failed_routine" as const, detail: run.routineName ?? null }]
      : [{ ...base, kind: "failed_work" as const, detail: null }];
  });
}

/**
 * Phase 1: open items nobody touched for a day, one item per Mico, titled by the oldest. Counted
 * per Mico in the query, so one Mico's long list never hides another's or caps its count.
 */
async function forgottenItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const where = {
    spaceId: scope.spaceId,
    userId: scope.userId,
    botId: { in: [...bots.keys()] },
    status: { in: ["open", "parked"] },
    updatedAt: { lte: new Date(now.getTime() - PENDING_REVIEW_STALE_MS) },
  };
  const groups = await prisma.scratchpadItem.groupBy({
    by: ["botId"],
    where,
    _count: { _all: true },
    _min: { updatedAt: true },
    orderBy: { botId: "asc" },
    take: NEEDS_YOU_BOT_LIMIT,
  });
  const oldestAt = new Map(groups.flatMap((group) => (group._min?.updatedAt ? [[group.botId, group._min.updatedAt] as const] : [])));
  if (!oldestAt.size) return [];
  const oldest = await prisma.scratchpadItem.findMany({
    where: { ...where, OR: [...oldestAt].map(([botId, updatedAt]) => ({ botId, updatedAt })) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: NEEDS_YOU_SCRATCHPAD_LIMIT,
    select: { botId: true, title: true },
  });
  const titleOf = new Map<string, string>();
  for (const row of oldest) if (!titleOf.has(row.botId)) titleOf.set(row.botId, row.title);
  return groups.flatMap((group): NeedsYouCandidate[] => {
    const bot = bots.get(group.botId);
    const since = oldestAt.get(group.botId);
    const count = typeof group._count === "object" && group._count ? group._count._all ?? 0 : 0;
    if (!bot || !since || count < 1) return [];
    return [{ key: `forgotten:${bot.id}`, kind: "forgotten" as const, botId: bot.id, botName: bot.name, botColor: bot.color,
      count, since, threadId: null, detail: titleOf.get(bot.id) ?? null }];
  });
}

type LookRow = { id: string; botId: string; threadId: string; createdAt: Date; updatedAt: Date; threadBotId: string | null; threadTaskBotId: string | null };

/**
 * Phase 2: each Mico's newest raised look (completed, not quiet, not a person's "Run now", not a
 * member's turn) in the last days, while the person has not started a turn in that chat since.
 * The query picks one look per Mico before its bound, so manual runs never hide a scheduled look.
 */
async function raisedLookItems(prisma: PrismaClient, scope: Scope, bots: Map<string, Bot>, now: Date): Promise<NeedsYouCandidate[]> {
  const since = new Date(now.getTime() - NEEDS_YOU_RAISED_LOOK_WINDOW_MS);
  const rows = await prisma.$queryRaw<LookRow[]>`
    SELECT DISTINCT ON (r."botId") r.id, r."botId", r."threadId", r."createdAt", r."updatedAt",
      t."botId" AS "threadBotId", t."taskBotId" AS "threadTaskBotId"
    FROM runs r
    JOIN routines ro ON ro.id = r."routineId"
    JOIN threads t ON t.id = r."threadId"
    WHERE r."spaceId" = ${scope.spaceId} AND r."userId" = ${scope.userId} AND r."botId" IN (${Prisma.join([...bots.keys()])})
      AND r.status = 'completed' AND r.quiet = false AND r."createdAt" >= ${since}
      AND (r."requestedByUserId" IS NULL OR r."requestedByUserId" = ${scope.userId})
      AND (r."clientNonce" IS NULL OR r."clientNonce" NOT LIKE ${TEST_NONCE_PATTERN})
      AND ro."createdByTokenName" = ${PROACTIVE_LOOK_SOURCE} AND ro."spaceId" = ${scope.spaceId}
      AND ro."userId" = ${scope.userId} AND ro."botId" = r."botId"
      AND ${ownThreadSql(scope.userId)}
    ORDER BY r."botId", r."createdAt" DESC, r.id DESC
    LIMIT ${bots.size}`;
  const newest = (Array.isArray(rows) ? rows : []).filter((run) => bots.has(run.botId));
  if (!newest.length) return [];
  const replies = await prisma.run.groupBy({
    by: ["threadId"],
    where: { userId: scope.userId, threadId: { in: [...new Set(newest.map((run) => run.threadId))] }, ...ownerStartedTurns(scope.userId) },
    _max: { createdAt: true },
  });
  const lastReply = new Map(replies.map((row) => [row.threadId, row._max.createdAt?.getTime() ?? 0]));
  return newest.flatMap((run): NeedsYouCandidate[] => {
    const bot = bots.get(run.botId);
    if (!bot || (lastReply.get(run.threadId) ?? 0) > run.createdAt.getTime()) return [];
    const threadId = threadOf(bot, run);
    if (threadId === undefined) return [];
    return [{ key: `look:${run.id}`, kind: "raised_look" as const, botId: bot.id, botName: bot.name, botColor: bot.color,
      count: 1, since: run.updatedAt, threadId, detail: null }];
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
