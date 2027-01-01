import { MessageBlock } from "@mycellios/contracts";
import {
  isApprovalAskBlock,
  isSecretAskBlock,
  mergeNeedsYou,
  MORNING_BRIEF_RUN_NONCE_PREFIX,
  OPEN_LOOP_STALE_MS,
  OPEN_LOOP_TITLE_PATTERN,
  OPEN_LOOP_TOPIC_IGNORED_MS,
  OPEN_LOOP_TOPIC_STALE_MS,
  OPEN_LOOP_TOPIC_TITLE_PATTERN,
  OPEN_LOOPS_RUN_NONCE_PREFIX,
  openLoopsEnabled,
  plainTextFromMarkdown,
  PENDING_REVIEW_STALE_MS,
  PROACTIVE_LOOK_SOURCE,
  ROUTINE_TEST_NONCE_PREFIX,
  runErrorNotice,
  WAITING_ON_USER_RUN_STATUSES,
  type NeedsYouCandidate,
} from "@mycellios/core";
import {
  ContentDecryptionError,
  FAILED_WORK_WINDOW_DAYS,
  isLeadflowDecisionWait,
  isOrdinaryMicoScriptQuestion,
  Prisma,
  type PrismaClient,
} from "@mycellios/db";
import type { NeedsYouItem } from "@mycellios/contracts";
import { isBackupApprovalMessage } from "./server-failover.js";

/**
 * Reads the sources of the merged "Needs you" list (specs/proactive-micos, phase 3) for one person
 * in one Space. Read-only, no model. Only the caller's own Micos are read; a Space member's turn,
 * a member's conversation, an outside messaging chat and a group chat never appear, and nothing
 * archived or being deleted does. Every read starts from what needs the person (never from a list
 * of Micos), excludes what is not listed and orders the rest by the list's own priority before its
 * bound, so a bound can only cut the least urgent items; when one does, the result says so.
 */

type Scope = { spaceId: string; userId: string };

/** Bounds of each read: the list is a summary, never an archive. A read past its bound sets `truncated`. */
/** Runs waiting for an answer whose ask is opened and classified (approval or question) before any cut. */
export const NEEDS_YOU_WAITING_LIMIT = 200;
export const NEEDS_YOU_TAKEOVER_LIMIT = 50;
export const NEEDS_YOU_FAILED_LIMIT = 50;
/** Micos with a raised look, and Micos with forgotten items (one item per Mico). */
export const NEEDS_YOU_LOOK_LIMIT = 200;
export const NEEDS_YOU_FORGOTTEN_LIMIT = 200;
/** A raised look older than this stops being listed. */
export const NEEDS_YOU_RAISED_LOOK_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A person's "Run now" of a routine, as a LIKE pattern (the prefix escaped). */
const TEST_NONCE_PATTERN = `${ROUTINE_TEST_NONCE_PREFIX.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/**
 * A morning brief run (its provenance is its nonce). It never replaces a failure: the brief runs in
 * the main chat and only words this list, so a failure it follows still needs the person (and the
 * brief that reports it must not make it disappear from the next read).
 */
const MORNING_BRIEF_RUN_PATTERN = `${MORNING_BRIEF_RUN_NONCE_PREFIX.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
/** The evening check of open loops (phase 5) runs in the main chat too and only reads: same rule. */
const OPEN_LOOPS_RUN_PATTERN = `${OPEN_LOOPS_RUN_NONCE_PREFIX.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
export function morningBriefRunSql(alias: string) {
  // COALESCE: a run without a nonce is no brief. Without it the NOT around this test would be
  // unknown (NULL) for an ordinary routine run, so that later run would never replace a failure.
  return Prisma.sql`(${Prisma.raw(alias)}.trigger = 'routine' AND (COALESCE(${Prisma.raw(alias)}."clientNonce", '') LIKE ${MORNING_BRIEF_RUN_PATTERN}
    OR COALESCE(${Prisma.raw(alias)}."clientNonce", '') LIKE ${OPEN_LOOPS_RUN_PATTERN}))`;
}

/** The Mico `alias` of a row is the caller's own, in this Space, and not archived. */
function ownBotSql(alias: string, botColumn: Prisma.Sql, scope: Scope) {
  return Prisma.sql`JOIN bots ${Prisma.raw(alias)} ON ${Prisma.raw(alias)}.id = ${botColumn}
    AND ${Prisma.raw(alias)}."spaceId" = ${scope.spaceId} AND ${Prisma.raw(alias)}."userId" = ${scope.userId}
    AND ${Prisma.raw(alias)}."archivedAt" IS NULL`;
}

/**
 * Threads the person owns, still sees and can open from the list, for the thread `t` of a run `r`
 * of Mico r."botId": not archived or being deleted, not a member's, not an outside chat, and only
 * a Mico's main chat or one of its conversations. Group chats are left out: a group is archived on
 * the group, not on its thread, and the list cannot open one (`task` needs a Mico's conversation);
 * the group's own rows show what it needs.
 */
function ownThreadSql(userId: string) {
  return Prisma.sql`t."userId" = ${userId} AND t."externalConversationId" IS NULL AND t."memberUserId" IS NULL
    AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL AND t."groupId" IS NULL
    AND (t."botId" = r."botId" OR t."taskBotId" = r."botId")`;
}

/** A turn the owner (or nobody) started; a Space member's turn is the member's to answer. */
function notMemberTurnSql(userId: string) {
  return Prisma.sql`(r."requestedByUserId" IS NULL OR r."requestedByUserId" = ${userId})`;
}

/** Rows read with one extra beyond the bound: the extra only says that something was cut. */
function bounded<T>(rows: unknown, limit: number): { rows: T[]; truncated: boolean } {
  const list = (Array.isArray(rows) ? rows : []) as T[];
  return { rows: list.slice(0, limit), truncated: list.length > limit };
}

/** What a source found, before the Mico's name and color are read. */
type Found = Omit<NeedsYouCandidate, "botName" | "botColor">;
export type NeedsYouSource = { found: Found[]; truncated: boolean };
type Source = NeedsYouSource;

type ThreadRow = { threadId: string; threadBotId: string | null; threadTaskBotId: string | null };

/**
 * The conversation to open: null for the Mico's own main chat (a thread's `botId` is unique to it),
 * its id for one of the Mico's conversations; a thread of another kind is not listed.
 */
function threadOf(botId: string, run: ThreadRow): string | null | undefined {
  if (run.threadBotId === botId) return null;
  if (run.threadTaskBotId === botId) return run.threadId;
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
 * A sealed message that cannot be opened: its ciphertext fails authentication, names a key that is
 * gone, or opens to something that is not JSON. Only such a message is left out; a database or
 * connection failure is not this and still fails the read.
 */
export function isUnreadableMessageError(error: unknown): boolean {
  return error instanceof ContentDecryptionError || error instanceof SyntaxError || error instanceof TypeError;
}

/** How many waiting messages are opened at once when they have to be read one by one. */
const ONE_BY_ONE_BATCH = 10;

/**
 * Per waiting run, the newest bot message of that run (in the run's own thread) that still holds an
 * unanswered ask. One row per run, ties broken by id; `kind` and `status` stay readable beside the
 * sealed block, and the chosen rows are then read through the client so their content is opened.
 * One message that cannot be opened never takes the list down: the messages are then read one by
 * one and the unreadable one is left out, so its run is a question without text (never an approval).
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
  const read = (ids: string[]) => prisma.message.findMany({
    where: { id: { in: ids }, runId: { in: runIds }, role: "bot" },
    take: ids.length,
    select: { runId: true, blocks: true },
  });
  let messages: Array<{ runId: string | null; blocks: unknown }>;
  try {
    messages = await read(rows.map((row) => row.id));
  } catch (error) {
    if (!isUnreadableMessageError(error)) throw error;
    messages = [];
    for (let start = 0; start < rows.length; start += ONE_BY_ONE_BATCH) {
      const batch = await Promise.all(rows.slice(start, start + ONE_BY_ONE_BATCH).map((row) => read([row.id]).catch((cause: unknown) => {
        if (isUnreadableMessageError(cause)) return [];
        throw cause;
      })));
      messages.push(...batch.flat());
    }
  }
  return new Map(messages.flatMap((message) => (message.runId ? [[message.runId, message.blocks] as const] : [])));
}

type WaitingRow = ThreadRow & { id: string; botId: string; checkpoint: string | null; updatedAt: Date;
  oldestRank: number | bigint; newestRank: number | bigint };

/**
 * How a bound of waiting runs is shared: half the longest waiting, half the newest. The ask that
 * tells an approval from a question is sealed (only its `kind` and `status` are readable in SQL),
 * so the query cannot put approvals first; a window taken from one end only would let 200+ old
 * questions hide an approval that arrived five minutes ago (or 200+ new ones hide an old approval).
 */
export function waitingWindow(limit: number): { oldest: number; newest: number } {
  const oldest = Math.floor(limit / 2);
  return { oldest, newest: limit - oldest };
}

/**
 * The caller's own waiting runs of one status, in their own chats: a mixed window of the longest
 * waiting and the newest (`waitingWindow`), never overlapping, so neither end can push the other
 * out. Ranked from both ends in one query; one extra row on the newest side only says that runs in
 * between were left out (`truncated`). Known limit: with more than `limit` waiting runs, the ones in
 * the middle are not listed (the list then says it is incomplete).
 */
async function waitingRuns(prisma: PrismaClient, scope: Scope, status: (typeof WAITING_ON_USER_RUN_STATUSES)[number], limit: number) {
  const { oldest, newest } = waitingWindow(limit);
  const read = await prisma.$queryRaw<WaitingRow[]>`
    SELECT w.* FROM (
      SELECT r.id, r."botId", r."threadId", r.checkpoint, r."updatedAt", t."botId" AS "threadBotId", t."taskBotId" AS "threadTaskBotId",
        (ROW_NUMBER() OVER (ORDER BY r."updatedAt" ASC, r.id ASC))::int AS "oldestRank",
        (ROW_NUMBER() OVER (ORDER BY r."updatedAt" DESC, r.id DESC))::int AS "newestRank"
      FROM runs r
      JOIN threads t ON t.id = r."threadId"
      ${ownBotSql("b", Prisma.sql`r."botId"`, scope)}
      WHERE r."spaceId" = ${scope.spaceId} AND r."userId" = ${scope.userId} AND r.status = ${status}
        AND ${notMemberTurnSql(scope.userId)} AND ${ownThreadSql(scope.userId)}
    ) w
    WHERE w."oldestRank" <= ${oldest} OR w."newestRank" <= ${newest + 1}
    ORDER BY w."updatedAt" ASC, w.id ASC`;
  const list = Array.isArray(read) ? read : [];
  const kept = list.filter((run) => Number(run.oldestRank) <= oldest || Number(run.newestRank) <= newest);
  return { rows: kept.slice(0, limit), truncated: kept.length < list.length || kept.length > limit };
}

/**
 * Waiting runs. An approval and a question are told apart only by the (sealed) ask, so every
 * waiting answer box within the bound is opened and classified before anything is cut: an old
 * question can never hide a newer approval, and the bound is a mixed window of the longest waiting
 * and the newest, so 200+ old questions never hide a recent approval (nor 200+ new ones an old
 * one). Takeovers are read on their own with the same kind of window. A private Leadflow decision
 * card is a question whose text stays in the chat.
 */
async function waitingItems(prisma: PrismaClient, scope: Scope): Promise<Source> {
  const [inputs, takeovers] = await Promise.all([
    waitingRuns(prisma, scope, "waiting_input", NEEDS_YOU_WAITING_LIMIT),
    waitingRuns(prisma, scope, "waiting_takeover", NEEDS_YOU_TAKEOVER_LIMIT),
  ]);
  const asks = await newestAsks(prisma, inputs.rows.filter((run) => !isLeadflowDecisionWait(run.checkpoint)).map((run) => run.id));
  const found = [
    ...inputs.rows.map((run) => ({ run, kind: "input" as const })),
    ...takeovers.rows.map((run) => ({ run, kind: "takeover" as const })),
  ].flatMap(({ run, kind }): Found[] => {
    const threadId = threadOf(run.botId, run);
    if (threadId === undefined) return [];
    const base = { key: `run:${run.id}`, botId: run.botId, count: 1, since: run.updatedAt, threadId };
    if (kind === "takeover") return [{ ...base, kind: "takeover", detail: null }];
    if (isLeadflowDecisionWait(run.checkpoint)) return [{ ...base, kind: "question", detail: null }];
    // No unanswered ask found (or none readable) is a question without text.
    const ask = asks.has(run.id) ? classifyNeedsYouAsk(asks.get(run.id)) : null;
    return [{ ...base, ...(ask ?? { kind: "question" as const, detail: null }) }];
  });
  return { found, truncated: inputs.truncated || takeovers.truncated };
}

type FailedRow = ThreadRow & { id: string; botId: string; routineId: string | null; trigger: string; routineName: string | null; updatedAt: Date; error: string | null; failures: number };

/**
 * Turns that failed in the last day and that nothing replaced, as the sidebar counts them
 * (failedWorkByBot): the newest run of its thread (a morning brief run never counts as newer), not retried, and no later completed run of the
 * same routine. The query excludes the replaced ones before its bound, so resolved failures never
 * hide a standing one; the person's own work comes first, then the longest standing. One item per
 * conversation, except work that arrives by webhook: each delivery can open its own conversation, so
 * one Mico's failed deliveries share one item (its newest, with how many) and never fill the bound
 * and hide another Mico that stopped. A routine run stays a routine failure even when its routine was deleted
 * (`trigger = 'routine'`), as classifyManagedRoutineRun fails closed for such runs.
 */
async function failedItems(prisma: PrismaClient, scope: Scope, now: Date): Promise<Source> {
  const since = new Date(now.getTime() - FAILED_WORK_WINDOW_DAYS * DAY_MS);
  const { rows, truncated } = bounded<FailedRow>(await prisma.$queryRaw<FailedRow[]>`
    SELECT f.* FROM (SELECT r.id, r."botId", r."threadId", r."routineId", r.trigger, ro.name AS "routineName", r."updatedAt", r.error,
      t."botId" AS "threadBotId", t."taskBotId" AS "threadTaskBotId",
      (count(*) OVER same)::int AS failures,
      row_number() OVER (same ORDER BY r."createdAt" DESC, r.id DESC) AS newest
    FROM runs r
    JOIN threads t ON t.id = r."threadId"
    ${ownBotSql("b", Prisma.sql`r."botId"`, scope)}
    LEFT JOIN routines ro ON ro.id = r."routineId" AND ro."spaceId" = r."spaceId" AND ro."userId" = r."userId"
    WHERE r."spaceId" = ${scope.spaceId} AND r."userId" = ${scope.userId}
      AND r.status = 'failed' AND r."createdAt" > ${since}
      AND ${notMemberTurnSql(scope.userId)}
      AND ${ownThreadSql(scope.userId)}
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n."threadId" = r."threadId"
        AND (n."createdAt" > r."createdAt" OR (n."createdAt" = r."createdAt" AND n.id > r.id))
        AND NOT ${morningBriefRunSql("n")})
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n."retryOfRunId" = r.id)
      AND NOT (r."routineId" IS NOT NULL AND EXISTS (SELECT 1 FROM runs n WHERE n."routineId" = r."routineId"
        AND n.status = 'completed' AND n."createdAt" > r."createdAt"))
    WINDOW same AS (PARTITION BY CASE WHEN r.trigger = 'webhook' AND r."routineId" IS NULL THEN 'webhook:' || r."botId" ELSE r.id END)) f
    WHERE f.newest = 1
    ORDER BY (f."routineId" IS NOT NULL OR f.trigger = 'routine') ASC, f."updatedAt" ASC, f.id ASC
    LIMIT ${NEEDS_YOU_FAILED_LIMIT + 1}`, NEEDS_YOU_FAILED_LIMIT);
  const found = rows.flatMap((run): Found[] => {
    const threadId = threadOf(run.botId, run);
    if (threadId === undefined) return [];
    const cause = runErrorNotice(run.error);
    const base = { key: `failed:${run.id}`, botId: run.botId, count: run.failures ?? 1, since: run.updatedAt, threadId,
      ...(cause === "failure" ? {} : { cause }) };
    return run.routineId || run.trigger === "routine"
      ? [{ ...base, kind: "failed_routine", detail: run.routineName ?? null }]
      : [{ ...base, kind: "failed_work", detail: null }];
  });
  return { found, truncated };
}

type ForgottenRow = { botId: string; count: number | bigint; oldest: Date; fingerprint: string };

/** A forgotten item's set fingerprint: 16 hex characters of a hash of its items' ids, never content. */
const FINGERPRINT = /^[0-9a-f]{16}$/;

/**
 * Phase 1: open items nobody touched for a day, one item per Mico, titled by its oldest. Counted per
 * Mico in the query, the Micos with the oldest items first, so one Mico's long list never hides
 * another's or caps its count. The title is one row per Mico (DISTINCT ON, ties broken by id), so
 * many items sharing one Mico's oldest time never take another Mico's title. The key carries a
 * fingerprint of the exact set (a hash of its items' sorted ids, computed in the same query), so a
 * set that changed at the same count and oldest time ({A, B} to {A, C}) is another item: a "done" on
 * the old set never hides the new one, and a click from a screen that showed the old set is refused.
 */
export async function forgottenItems(
  prisma: PrismaClient,
  scope: Scope,
  now: Date,
  /**
   * `botId`: only that Mico's entry, read directly (never through the list's bound across Micos).
   * `openLoops`: the phase 5 switch as the caller knows it (default: the process environment).
   */
  options: { botId?: string; openLoops?: boolean } = {},
): Promise<Source> {
  const staleBefore = new Date(now.getTime() - PENDING_REVIEW_STALE_MS);
  // Phase 5: with its switch on, an open loop (title marked) is forgotten after 3 hours instead of a
  // day, and a topic left open (second marker) after 12 hours, ignored once untouched for more than
  // 7 days; all under the same key, count and fingerprint rules. With the switch off the query is
  // unchanged.
  const staleSql = (options.openLoops ?? openLoopsEnabled())
    ? Prisma.sql`((ltrim(s.title) NOT LIKE ${OPEN_LOOP_TOPIC_TITLE_PATTERN} AND (s."updatedAt" <= ${staleBefore} OR (ltrim(s.title) LIKE ${OPEN_LOOP_TITLE_PATTERN} AND s."updatedAt" <= ${new Date(now.getTime() - OPEN_LOOP_STALE_MS)})))
      OR (ltrim(s.title) LIKE ${OPEN_LOOP_TOPIC_TITLE_PATTERN} AND s."updatedAt" <= ${new Date(now.getTime() - OPEN_LOOP_TOPIC_STALE_MS)} AND s."updatedAt" >= ${new Date(now.getTime() - OPEN_LOOP_TOPIC_IGNORED_MS)}))`
    : Prisma.sql`s."updatedAt" <= ${staleBefore}`;
  const stale = Prisma.sql`s."spaceId" = ${scope.spaceId} AND s."userId" = ${scope.userId}
    AND s.status IN ('open', 'parked') AND ${staleSql}${options.botId ? Prisma.sql` AND s."botId" = ${options.botId}` : Prisma.empty}`;
  const { rows, truncated } = bounded<ForgottenRow>(await prisma.$queryRaw<ForgottenRow[]>`
    SELECT s."botId", COUNT(*)::int AS count, MIN(s."updatedAt") AS oldest,
      left(md5(string_agg(s.id, ',' ORDER BY s.id)), 16) AS fingerprint
    FROM scratchpad_items s
    ${ownBotSql("b", Prisma.sql`s."botId"`, scope)}
    WHERE ${stale}
    GROUP BY s."botId"
    ORDER BY MIN(s."updatedAt") ASC, s."botId" ASC
    LIMIT ${NEEDS_YOU_FORGOTTEN_LIMIT + 1}`, NEEDS_YOU_FORGOTTEN_LIMIT);
  if (!rows.length) return { found: [], truncated };
  const titles = await prisma.$queryRaw<Array<{ botId: string; title: string }>>`
    SELECT DISTINCT ON (s."botId") s."botId", s.title
    FROM scratchpad_items s
    WHERE ${stale} AND s."botId" IN (${Prisma.join(rows.map((row) => row.botId))})
    ORDER BY s."botId", s."updatedAt" ASC, s.id ASC
    LIMIT ${rows.length}`;
  const titleOf = new Map((Array.isArray(titles) ? titles : []).map((row) => [row.botId, row.title]));
  const found = rows.flatMap((row): Found[] => {
    const count = Number(row.count);
    // Without a fingerprint the set could not be told apart: the item is not listed, never keyed loosely.
    if (!(count >= 1) || typeof row.fingerprint !== "string" || !FINGERPRINT.test(row.fingerprint)) return [];
    return [{ key: `forgotten:${row.botId}.${row.fingerprint}`, kind: "forgotten", botId: row.botId, count, since: row.oldest, threadId: null,
      detail: titleOf.get(row.botId) ?? null }];
  });
  return { found, truncated };
}

type LookRow = ThreadRow & { notice?: string | null; id: string; botId: string; createdAt: Date; updatedAt: Date };

/**
 * Phase 2: each Mico's newest raised look (completed, not quiet, not a person's "Run now", not a
 * member's turn) in the last days, while the person has not started a turn in that chat since.
 * The query keeps each classified notice (one per Mico for legacy rows) and leaves out answered ones before its
 * bound, so neither manual runs nor answered looks ever hide one that waits; the bound then cuts
 * the most recent looks first. A turn the person started is counted as `ownerStartedTurns` counts
 * it (`user`, `call_end`, or a follow-up from a user message; never a Space member's), in the
 * look's own chat, which is never an outside chat.
 */
async function raisedLookItems(prisma: PrismaClient, scope: Scope, now: Date): Promise<Source> {
  const since = new Date(now.getTime() - NEEDS_YOU_RAISED_LOOK_WINDOW_MS);
  const { rows, truncated } = bounded<LookRow>(await prisma.$queryRaw<LookRow[]>`
    SELECT l.* FROM (
      SELECT DISTINCT ON (r."botId", CASE WHEN e.notice IS NOT NULL THEN r.id END)
        e.notice, r.id, r."botId", r."threadId", r."createdAt", r."updatedAt",
        t."botId" AS "threadBotId", t."taskBotId" AS "threadTaskBotId"
      FROM runs r
      JOIN routines ro ON ro.id = r."routineId"
      LEFT JOIN LATERAL (
        SELECT payload->>'notice' AS notice FROM events
        WHERE "runId" = r.id AND "threadId" = r."threadId" AND "spaceId" = r."spaceId" AND "botId" = r."botId"
          AND type = 'run.completed' AND payload->>'notice' IN (
            'look:now:mico', 'look:now:gmail', 'look:now:calendar', 'look:now:multiple',
            'look:now:jmail', 'look:now:jchat', 'look:now:outlook_mail', 'look:now:outlook_calendar',
            'look:today:jmail', 'look:today:jchat', 'look:today:outlook_mail', 'look:today:outlook_calendar',
            'look:today:mico', 'look:today:gmail', 'look:today:calendar', 'look:today:multiple'
          )
        ORDER BY seq DESC LIMIT 1
      ) e ON true
      JOIN threads t ON t.id = r."threadId"
      ${ownBotSql("b", Prisma.sql`r."botId"`, scope)}
      WHERE r."spaceId" = ${scope.spaceId} AND r."userId" = ${scope.userId}
        AND r.status = 'completed' AND r.quiet = false AND r."createdAt" >= ${since}
        AND ${notMemberTurnSql(scope.userId)}
        AND (r."clientNonce" IS NULL OR r."clientNonce" NOT LIKE ${TEST_NONCE_PATTERN})
        AND ro."createdByTokenName" = ${PROACTIVE_LOOK_SOURCE} AND ro."createdByTokenId" IS NULL AND ro."spaceId" = ${scope.spaceId}
        AND ro."userId" = ${scope.userId} AND ro."botId" = r."botId"
        AND ${ownThreadSql(scope.userId)}
      ORDER BY r."botId", CASE WHEN e.notice IS NOT NULL THEN r.id END, r."createdAt" DESC, r.id DESC
    ) l
    WHERE NOT EXISTS (SELECT 1 FROM runs p
      LEFT JOIN messages sm ON sm.id = p."sourceMessageId"
      WHERE p."threadId" = l."threadId" AND p."userId" = ${scope.userId} AND p."createdAt" > l."createdAt"
        AND (p.trigger IN ('user', 'call_end') OR (p.trigger = 'follow_up' AND sm.role = 'user'))
        AND (p."requestedByUserId" IS NULL OR p."requestedByUserId" = ${scope.userId}))
    ORDER BY COALESCE(l.notice LIKE 'look:now:%', false) DESC, l."updatedAt" ASC, l.id ASC
    LIMIT ${NEEDS_YOU_LOOK_LIMIT + 1}`, NEEDS_YOU_LOOK_LIMIT);
  const found = rows.flatMap((run): Found[] => {
    const threadId = threadOf(run.botId, run);
    if (threadId === undefined) return [];
    const source = run.notice?.split(":")[2];
    return [{
      key: `look:${run.id}`, kind: "raised_look", botId: run.botId, count: 1, since: run.updatedAt, threadId,
      detail: null, urgentLook: run.notice?.startsWith("look:now:"),
      ...(source === "gmail" || source === "calendar" || source === "jmail" || source === "jchat" || source === "outlook_mail" || source === "outlook_calendar" || source === "multiple" ? { source } : {}),
    }];
  });
  return { found, truncated };
}

export type NeedsYouCollected = { items: NeedsYouItem[]; truncated: boolean };

/**
 * The ranked list for one person in one Space. The sources start from what needs the person; the
 * Micos named in it are read afterwards (only the caller's own, here, not archived), so having
 * many Micos never hides the one that needs attention.
 */
export async function collectNeedsYou(prisma: PrismaClient, scope: Scope, now: Date = new Date()): Promise<NeedsYouCollected> {
  const sources = await Promise.all([
    waitingItems(prisma, scope),
    failedItems(prisma, scope, now),
    raisedLookItems(prisma, scope, now),
    forgottenItems(prisma, scope, now),
  ]);
  const truncated = sources.some((source) => source.truncated);
  const found = sources.flatMap((source) => source.found);
  const botIds = [...new Set(found.map((entry) => entry.botId))];
  if (!botIds.length) return { items: [], truncated };
  const bots = await prisma.bot.findMany({
    where: { id: { in: botIds }, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    take: botIds.length,
    select: { id: true, name: true, color: true },
  });
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const candidates = found.flatMap((entry): NeedsYouCandidate[] => {
    const bot = byId.get(entry.botId);
    return bot ? [{ ...entry, botName: bot.name, botColor: bot.color }] : [];
  });
  return { items: mergeNeedsYou(candidates), truncated };
}
