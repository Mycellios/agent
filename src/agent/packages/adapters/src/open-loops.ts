import { createHash } from "node:crypto";
import { routineJobKey, routineWakeupJob } from "@mycellios/adapter-kit";
import {
  MessageBlock,
  MicoOverrides,
  OPEN_LOOPS_DEFAULT_HOUR,
  type OpenLoopsSetting,
  type OpenLoopsState,
} from "@mycellios/contracts";
import {
  ACTIVE_RUN_STATUSES,
  effectiveOpenLoopsSetting,
  isManualOpenLoopsRun,
  isOpenLoopsRun,
  localClock,
  MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
  MANAGED_ROUTINE_SOURCES,
  managedRoutineSource,
  MORNING_BRIEF_RUN_NONCE_PREFIX,
  nextCronDate,
  OPEN_LOOP_STALE_MS,
  OPEN_LOOP_TITLE_PATTERN,
  OPEN_LOOP_TOPIC_CHECK_MAX_MS,
  OPEN_LOOP_TOPIC_STALE_MS,
  OPEN_LOOP_TOPIC_TITLE_PATTERN,
  OPEN_LOOPS_MAX_TOPICS,
  OPEN_LOOPS_LOOKBACK_MS,
  OPEN_LOOPS_MANUAL_NONCE_SUFFIX,
  OPEN_LOOPS_MAX_ITEMS,
  OPEN_LOOPS_MAX_THREADS,
  OPEN_LOOPS_MAX_THREADS_SCANNED,
  OPEN_LOOPS_MESSAGES_SCANNED,
  OPEN_LOOPS_PROMPT,
  OPEN_LOOPS_ROUTINE_NAME,
  OPEN_LOOPS_RUN_NONCE_PREFIX,
  OPEN_LOOPS_SOURCE,
  openLoopCandidate,
  openLoopsContentGate,
  openLoopsCron,
  openLoopsEnabled,
  openLoopsMicoAllowed,
  openLoopsIdle,
  openLoopsNote,
  openLoopsRunNonce,
  openLoopsSameDay,
  openLoopsScheduleGate,
  openLoopsTurnInWindow,
  type OpenLoopMessage,
  type OpenLoopsSkip,
  type OpenLoopThread,
  isOpenLoopItem,
} from "@mycellios/core";
import { morningBriefJitterMinute } from "@mycellios/core/node/morning-brief-hash";
import { organizationForMember, Prisma, type PrismaClient, withTransactionRetry } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { routineRunModelPin } from "./model-selection.js";
import { morningBriefTimeZone } from "./morning-brief.js";
import { isUnreadableMessageError } from "./needs-you.js";
import { forgottenEntrySetAside } from "./needs-you-state.js";
import { ownerStartedTurns } from "./proactive-look.js";
import { lockRoutineWriters, MAX_ACTIVE_ROUTINES_PER_BOT, type ScheduleToolDeps } from "./schedule-tools.js";

/**
 * A Mico's evening check of open loops (specs/proactive-micos, phase 5). One managed routine per
 * Mico, recognised by OPEN_LOOPS_SOURCE in its provenance (and no credential behind it), runs in the
 * Mico's main chat once a local evening. Its settings (`openLoops`) live in that Mico's preferences,
 * written only here. Preferences the server cannot read are never rewritten. A Mico with no stored
 * setting behaves as on at the default hour (effectiveOpenLoopsSetting): its routine is made the first
 * time it writes an open loop down in the owner's private chat (ensureOpenLoopsRoutine), and an
 * explicit off the person saved always wins.
 *
 * Everything is per Mico, never per person: the day's slot is this Mico's record and this Mico's own
 * check runs (their nonce names the Mico). Deleting a Mico deletes its routine, record and runs, and
 * with them the only thing that could ever run on its behalf; another Mico's slot never depends on
 * it, so a deletion can neither free nor spend someone else's day.
 *
 * Locks, always in the order of lockRoutineWriters (schedule-tools): the chat the new row points at
 * (FOR KEY SHARE), then the Mico's row, then its routine row; publication locks that chat first and
 * the Mico's row last, so a check made, claimed or run now while it publishes waits instead of
 * deadlocking. Each of these database-only transactions is retried on a deadlock or serialization
 * failure; wake-ups and thread events follow the commit.
 */

type BotScope = { spaceId: string; userId: string; botId: string };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Env = Record<string, string | undefined>;
type Db = PrismaClient | Tx;

/** A local day is at most 26 hours long: older check runs can never be on today's date. */
const SAME_DAY_LOOKBACK_MS = 48 * 60 * 60 * 1000;
/** A check the person asked for is still in progress in these states: a repeat press returns it. */
const UNFINISHED_RUN_STATUSES: string[] = [...ACTIVE_RUN_STATUSES];

function parsePreferences(value: unknown) {
  return value == null ? { success: true as const, data: {} as MicoOverrides } : MicoOverrides.safeParse(value);
}

const validDate = (value: string | undefined) => {
  const parsed = value ? new Date(value) : null;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed : null;
};

function lockBot(tx: Tx, botId: string) {
  return tx.$queryRaw`SELECT id FROM bots WHERE id = ${botId} FOR UPDATE`;
}

/**
 * Reads and writes one Mico's `openLoops` record under a lock on its row, taken after the chat
 * `threadId` the transaction will point a new row at (lockRoutineWriters). `decide` returns the new
 * record (undefined keeps it, null removes it) and the answer. Only the owner's own, non-archived
 * Mico is found. Unreadable preferences are never rewritten: the caller gets "unreadable".
 */
async function withOpenLoopsRecord<T>(
  tx: Tx,
  scope: BotScope,
  threadId: string | null,
  decide: (current: OpenLoopsSetting | null, bot: { agentEngine: string | null; modelProvider: string | null }) => Promise<{ next?: OpenLoopsSetting | null; result: T }> | { next?: OpenLoopsSetting | null; result: T },
): Promise<{ result: T } | "missing" | "unreadable"> {
  await lockRoutineWriters(tx, { threadId, botId: scope.botId });
  const bot = await tx.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { micoPreferences: true, agentEngine: true, modelProvider: true },
  });
  if (!bot) return "missing";
  const parsed = parsePreferences(bot.micoPreferences);
  if (!parsed.success) return "unreadable";
  const { openLoops: _old, ...rest } = parsed.data;
  const { next, result } = await decide(parsed.data.openLoops ?? null, bot);
  if (next !== undefined) {
    await tx.bot.update({ where: { id: scope.botId }, data: { micoPreferences: next ? { ...rest, openLoops: next } : rest } });
  }
  return { result };
}

/** This Mico's check routine (managed: the source AND no credential behind it). */
function openLoopsRoutine(db: Db, scope: BotScope) {
  return db.routine.findFirst({
    where: { spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, active: true, nextRunAt: true, timezone: true, crons: true },
  });
}

type OpenLoopsCreationBlock = { reason: "name_taken" | "routine_limit"; message: string };

/**
 * Why this Mico's check routine cannot be made now, if so: another active routine outside a group
 * already has its name (schedule tools find routines by name), or the Mico has no free routine slot.
 * One check for the status (what the settings screen explains) and for creation (under the locks).
 */
async function openLoopsCreationBlock(db: Db, scope: BotScope): Promise<OpenLoopsCreationBlock | null> {
  const active = await db.routine.findMany({
    where: { spaceId: scope.spaceId, botId: scope.botId, active: true },
    select: { name: true, thread: { select: { groupId: true } } },
  });
  const sameName = active.find((row) => !row.thread?.groupId && row.name.trim().toLowerCase() === OPEN_LOOPS_ROUTINE_NAME.toLowerCase());
  if (sameName) return { reason: "name_taken", message: `An active routine named "${sameName.name}" already exists.` };
  if (active.length >= MAX_ACTIVE_ROUTINES_PER_BOT) {
    return { reason: "routine_limit", message: `This Mico already has ${MAX_ACTIVE_ROUTINES_PER_BOT} active routines.` };
  }
  return null;
}

/** The latest turn the person started in this Space (never a member's, a webhook's or an outside chat's). */
async function lastOwnerActivity(prisma: PrismaClient, scope: { spaceId: string; userId: string }): Promise<Date | null> {
  const row = await prisma.run.findFirst({
    where: { spaceId: scope.spaceId, userId: scope.userId, ...ownerStartedTurns(scope.userId) },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

/** When this Mico's scheduled check runs of the last two days were made (a Run now never counts). */
async function scheduledCheckRunsAt(db: Db, scope: BotScope, now: Date): Promise<Date[]> {
  const rows = await db.run.findMany({
    where: {
      spaceId: scope.spaceId,
      botId: scope.botId,
      trigger: "routine",
      clientNonce: { startsWith: `${OPEN_LOOPS_RUN_NONCE_PREFIX}${scope.botId}:` },
      NOT: { clientNonce: { endsWith: OPEN_LOOPS_MANUAL_NONCE_SUFFIX } },
      createdAt: { gte: new Date(now.getTime() - SAME_DAY_LOOKBACK_MS) },
    },
    select: { createdAt: true },
    take: 50,
  });
  return rows.map((row) => row.createdAt);
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);
const OPEN_LOOPS_RUN_PATTERN = `${escapeLike(OPEN_LOOPS_RUN_NONCE_PREFIX)}%`;
const MORNING_BRIEF_RUN_PATTERN = `${escapeLike(MORNING_BRIEF_RUN_NONCE_PREFIX)}%`;

type ScannedThread = { id: string; threadBotId: string | null; last: Date };
type ScannedMessage = { id: string; threadId: string; createdAt: Date; seq: number; speaker: "person" | "mico" | "other" };

/**
 * What one opened message says, or null when it is malformed: not a list of blocks, or any block
 * that does not meet the full message-block contract (an unknown kind, a file or picture without its
 * fields, a text block without text). Such a chat is never guessed at. A message without text (a
 * valid file or picture) still says something: the person's file in reply is an answer.
 */
function readBlocks(blocks: unknown): { text: string; attachment: "file" | "image" | "other" | null } | null {
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  const texts: string[] = [];
  let attachment: "file" | "image" | "other" | null = null;
  for (const raw of blocks) {
    const parsed = MessageBlock.safeParse(raw);
    if (!parsed.success) return null;
    const block = parsed.data;
    if (block.kind === "text") texts.push(block.text);
    else if (block.kind === "file" || block.kind === "image") attachment ??= block.kind;
    else attachment ??= "other";
  }
  // Leading whitespace is kept until the question test: an indented line is code, not prose.
  const text = texts.join("\n").trimEnd();
  return { text: text.trim() ? text : "", attachment };
}

/** How a person's message without text is shown to the check. */
const ATTACHMENT_TEXT = { file: "(sent a file)", image: "(sent a picture)", other: "(sent something without text)" } as const;

/**
 * The owner's private chats with this Mico that may end on an open loop, read without any model:
 * the Mico's main chat and its own conversations (never a group, an outside chat, a Space member's
 * conversation, a shared channel, a routine's own conversation, an archived or deleting one), with
 * activity in the last day; the most recently active first, at most OPEN_LOOPS_MAX_THREADS_SCANNED,
 * each read to its OPEN_LOOPS_MESSAGES_SCANNED newest messages of the last day after its context
 * boundary ("New chat"): both limits are applied in SQL, so nothing older and nothing before the
 * boundary is ever opened. Only the person's own messages (not a member's, not a webhook, messaging
 * or script payload) and this Mico's replies (not those of a managed check, brief, look or review,
 * which would otherwise feed the next evening) count; only they are opened, on the server. A chat
 * with a message that cannot be opened or is malformed is left out (fail closed); a person's reply
 * that is only a file or a picture counts as a reply. Nothing is stored or logged.
 */
/** A candidate chat and its version: the id of its newest message the pre-filter read. */
export type CollectedOpenLoopThread = OpenLoopThread & { version: string };

export async function collectOpenLoopThreads(prisma: PrismaClient, scope: BotScope, now: Date = new Date()): Promise<CollectedOpenLoopThread[]> {
  const since = new Date(now.getTime() - OPEN_LOOPS_LOOKBACK_MS);
  const threads = await prisma.$queryRaw<ScannedThread[]>`
    SELECT t.id, t."botId" AS "threadBotId", MAX(m."createdAt") AS last
    FROM threads t
    JOIN bots b ON b.id = ${scope.botId} AND b."spaceId" = ${scope.spaceId} AND b."userId" = ${scope.userId} AND b."archivedAt" IS NULL
    JOIN messages m ON m."threadId" = t.id AND m."createdAt" >= ${since} AND m.seq >= t."contextStartSeq"
    WHERE t."spaceId" = ${scope.spaceId} AND t."userId" = ${scope.userId}
      AND (t."botId" = ${scope.botId} OR t."taskBotId" = ${scope.botId})
      AND t."externalConversationId" IS NULL AND t."memberUserId" IS NULL AND t."groupId" IS NULL
      AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL
      AND COALESCE(t."startedBy", '') <> 'routine'
      AND NOT EXISTS (SELECT 1 FROM shared_channel_members c WHERE c."threadId" = t.id)
      AND NOT EXISTS (SELECT 1 FROM routines rt WHERE rt."threadId" = t.id AND t."botId" IS NULL)
    GROUP BY t.id, t."botId"
    ORDER BY MAX(m."createdAt") DESC, t.id ASC
    LIMIT ${OPEN_LOOPS_MAX_THREADS_SCANNED}`;
  const scanned = Array.isArray(threads) ? threads : [];
  if (!scanned.length) return [];
  const rows = await prisma.$queryRaw<ScannedMessage[]>`
    SELECT x.id, x."threadId", x."createdAt", x.seq, x.speaker FROM (
      SELECT m.id, m."threadId", m."createdAt", m.seq,
        CASE
          WHEN m.role = 'user' AND m."botId" IS NULL AND m."authorUserId" IS NULL
            AND NOT EXISTS (SELECT 1 FROM runs sr WHERE sr."sourceMessageId" = m.id
              AND (sr.trigger NOT IN ('user', 'call_end', 'follow_up')
                OR (sr."requestedByUserId" IS NOT NULL AND sr."requestedByUserId" <> ${scope.userId})))
            THEN 'person'
          WHEN m.role = 'bot' AND (m."botId" IS NULL OR m."botId" = ${scope.botId})
            AND NOT EXISTS (SELECT 1 FROM runs mr WHERE mr.id = m."runId" AND mr.trigger = 'routine'
              AND (COALESCE(mr."clientNonce", '') LIKE ${OPEN_LOOPS_RUN_PATTERN}
                OR COALESCE(mr."clientNonce", '') LIKE ${MORNING_BRIEF_RUN_PATTERN}
                OR EXISTS (SELECT 1 FROM routines ro WHERE ro.id = mr."routineId" AND ro."createdByTokenId" IS NULL
                  AND ro."createdByTokenName" IN (${Prisma.join([...MANAGED_ROUTINE_SOURCES])}))))
            THEN 'mico'
          ELSE 'other'
        END AS speaker,
        row_number() OVER (PARTITION BY m."threadId" ORDER BY m.seq DESC) AS rn
      FROM messages m
      JOIN threads mt ON mt.id = m."threadId"
      WHERE m."threadId" IN (${Prisma.join(scanned.map((thread) => thread.id))})
        AND m."createdAt" >= ${since} AND m.seq >= mt."contextStartSeq"
    ) x
    WHERE x.rn <= ${OPEN_LOOPS_MESSAGES_SCANNED}
    ORDER BY x."threadId", x.seq ASC`;
  const messages = (Array.isArray(rows) ? rows : []).filter((row) => row.speaker === "person" || row.speaker === "mico");
  if (!messages.length) return [];
  const opened = await openMessages(prisma, messages.map((row) => row.id));
  const byThread = new Map<string, ScannedMessage[]>();
  for (const row of messages) byThread.set(row.threadId, [...(byThread.get(row.threadId) ?? []), row]);
  const found: CollectedOpenLoopThread[] = [];
  for (const thread of scanned) {
    const list = byThread.get(thread.id) ?? [];
    // A message that could not be opened, or is malformed, leaves its whole chat out: nothing
    // partial or guessed reaches the model.
    if (!list.length || list.some((row) => !opened.get(row.id))) continue;
    const chat: OpenLoopMessage[] = list.flatMap((row): OpenLoopMessage[] => {
      const read = opened.get(row.id)!;
      const createdAt = new Date(row.createdAt);
      if (row.speaker === "person") {
        // A reply without text (the invoice itself) is still the person's reply.
        const text = read.text || ATTACHMENT_TEXT[read.attachment ?? "other"];
        return [{ speaker: "person", text, createdAt }];
      }
      // A Mico message without text asks nothing and answers nothing.
      return read.text ? [{ speaker: "mico", text: read.text, createdAt }] : [];
    });
    const reason = openLoopCandidate(chat, now);
    if (reason) found.push({ threadId: thread.id, botId: scope.botId, main: thread.threadBotId === scope.botId, reason, messages: chat, version: list.at(-1)!.id });
  }
  return found;
}

/** Opens the chosen messages on the server; one that cannot be opened is absent, a malformed one is null. */
async function openMessages(prisma: PrismaClient, ids: string[]): Promise<Map<string, ReturnType<typeof readBlocks>>> {
  const read = (batch: string[]) => prisma.message.findMany({ where: { id: { in: batch } }, take: batch.length, select: { id: true, blocks: true } });
  let rows: Array<{ id: string; blocks: unknown }>;
  try {
    rows = await read(ids);
  } catch (error) {
    if (!isUnreadableMessageError(error)) throw error;
    rows = [];
    for (const id of ids) {
      rows.push(...await read([id]).catch((cause: unknown) => {
        if (isUnreadableMessageError(cause)) return [];
        throw cause;
      }));
    }
  }
  return new Map(rows.map((row) => [row.id, readBlocks(row.blocks)]));
}

/**
 * This Mico's open questions and tasks untouched for 3 hours, oldest first (one more than shown, to
 * count). Topics left open have their own reading (eligibleTopicItems).
 */
export async function staleOpenLoopItems(prisma: PrismaClient, scope: BotScope, now: Date = new Date()) {
  const rows = await prisma.$queryRaw<Array<{ id: string; title: string; status: string; updatedAt: Date }>>`
    SELECT s.id, s.title, s.status, s."updatedAt" FROM scratchpad_items s
    WHERE s."spaceId" = ${scope.spaceId} AND s."botId" = ${scope.botId} AND s."userId" = ${scope.userId}
      AND s.status IN ('open', 'parked') AND ltrim(s.title) LIKE ${OPEN_LOOP_TITLE_PATTERN}
      AND ltrim(s.title) NOT LIKE ${OPEN_LOOP_TOPIC_TITLE_PATTERN}
      AND s."updatedAt" <= ${new Date(now.getTime() - OPEN_LOOP_STALE_MS)}
    ORDER BY s."updatedAt" ASC, s.id ASC
    LIMIT ${OPEN_LOOPS_MAX_ITEMS + 1}`;
  return Array.isArray(rows) ? rows.map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) })) : [];
}

type TopicRow = { id: string; title: string; status: string; updatedAt: Date };

/**
 * This Mico's topics left open that the evening check may be handed (phase 5 topics): open (not done
 * or parked), untouched at least 12 hours and less than 48 hours (both bounds in SQL, so with one check
 * a day a topic is handed over on at most two evenings; any edit restarts it), the oldest first, at most
 * OPEN_LOOPS_MAX_TOPICS; none when the person set aside this Mico's current forgotten entry in Needs you
 * (Done still holding, Not useful or held back: read only when some topic is found). Reads only, zero
 * model cost; with the switch off, nothing.
 */
export async function eligibleTopicItems(prisma: PrismaClient, scope: BotScope, now: Date = new Date(), env: Env = process.env): Promise<TopicRow[]> {
  if (!openLoopsEnabled(env)) return [];
  const rows = await prisma.$queryRaw<TopicRow[]>`
    SELECT s.id, s.title, s.status, s."updatedAt" FROM scratchpad_items s
    WHERE s."spaceId" = ${scope.spaceId} AND s."botId" = ${scope.botId} AND s."userId" = ${scope.userId}
      AND s.status = 'open' AND ltrim(s.title) LIKE ${OPEN_LOOP_TOPIC_TITLE_PATTERN}
      AND s."updatedAt" <= ${new Date(now.getTime() - OPEN_LOOP_TOPIC_STALE_MS)}
      AND s."updatedAt" > ${new Date(now.getTime() - OPEN_LOOP_TOPIC_CHECK_MAX_MS)}
    ORDER BY s."updatedAt" ASC, s.id ASC
    LIMIT ${OPEN_LOOPS_MAX_TOPICS}`;
  const eligible = (Array.isArray(rows) ? rows : []).map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) }));
  if (!eligible.length || await forgottenEntrySetAside(prisma, scope, now, { openLoops: true })) return [];
  return eligible;
}

/** The deterministic pre-filter: zero model cost. */
export async function openLoopsWork(prisma: PrismaClient, scope: BotScope, now: Date = new Date(), env: Env = process.env) {
  // With the switch off nothing is read and nothing runs.
  if (!openLoopsEnabled(env)) return { threads: [], items: [], topics: [], gate: openLoopsContentGate({ candidates: 0, staleItems: 0, topics: 0 }) };
  const [threads, items, topics] = await Promise.all([
    collectOpenLoopThreads(prisma, scope, now),
    staleOpenLoopItems(prisma, scope, now),
    eligibleTopicItems(prisma, scope, now, env),
  ]);
  return { threads, items, topics, gate: openLoopsContentGate({ candidates: threads.length, staleItems: items.length, topics: topics.length }) };
}

/** What the settings screen shows. Reads only; unreadable preferences are reported, never rewritten. */
export async function openLoopsStatus(
  prisma: PrismaClient,
  scope: BotScope,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<OpenLoopsState | null> {
  // With the switch off nothing is read at all: the answer is this fixed state (enabled: false even if
  // a saved setting is on), so the screen offers no switch, hour or Run now. Nothing runs while it is
  // off; updateOpenLoops still accepts enabled: false from any other caller.
  if (!openLoopsEnabled(env)) {
    return {
      available: false, enabled: false, hour: OPEN_LOOPS_DEFAULT_HOUR, timezone: null, pausedReason: null,
      routineId: null, nextRunAt: null, lastCheckAt: null, unreadable: false,
    };
  }
  const bot = await prisma.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { micoPreferences: true, agentEngine: true, modelProvider: true },
  });
  if (!bot) return null;
  const parsed = parsePreferences(bot.micoPreferences);
  const stored = parsed.success ? parsed.data.openLoops : undefined;
  const setting = parsed.success ? effectiveOpenLoopsSetting(stored) : undefined;
  const [routine, timezone] = await Promise.all([openLoopsRoutine(prisma, scope), morningBriefTimeZone(prisma, scope.userId)]);
  // A saved setting is on only while its routine exists and runs: deleting the routine stays final
  // until turned on again. With nothing saved the check is on by default (its routine is made with the
  // Mico's first open loop), unless a routine exists and its owner paused it.
  const enabled = stored ? Boolean(stored.enabled && routine?.active) : Boolean(setting?.enabled && (routine ? routine.active : true));
  // On by default but not made yet, and making it would be refused (the same check as creation): another
  // active routine already has its name, or the Mico has no free routine slot.
  const blocked = enabled && !routine ? await openLoopsCreationBlock(prisma, scope) : null;
  let pausedReason: OpenLoopsState["pausedReason"] = null;
  if (enabled && !openLoopsMicoAllowed(bot)) pausedReason = "engine";
  else if (enabled && !timezone) pausedReason = "no_timezone";
  else if (blocked) pausedReason = blocked.reason;
  else if (enabled && openLoopsIdle(await lastOwnerActivity(prisma, scope), validDate(setting?.since), now)) pausedReason = "inactive";
  return {
    available: true,
    enabled,
    hour: setting?.hour ?? OPEN_LOOPS_DEFAULT_HOUR,
    timezone,
    pausedReason,
    routineId: routine?.id ?? null,
    nextRunAt: enabled && timezone ? (routine?.nextRunAt?.toISOString() ?? null) : null,
    lastCheckAt: setting?.lastAt ?? null,
    unreadable: !parsed.success,
  };
}

export type OpenLoopsUpdateResult =
  | { ok: true }
  | { ok: false; code: "off" | "not_found" | "no_timezone" | "unreadable" | "engine" | "failed"; message?: string };

type UpdateOutcome =
  | Extract<OpenLoopsUpdateResult, { ok: false }>
  | { ok: true; wake: { routineId: string; at: Date } | null; cancel: string | null; created: { routineId: string; threadId: string } | null };

class UpdateRefusal extends Error {
  constructor(readonly outcome: Extract<OpenLoopsUpdateResult, { ok: false }>) {
    super(outcome.code);
  }
}

/**
 * The person's own change to a Mico's evening check: turn it on or off, or pick the local hour. The
 * only way the check is turned back on after a saved off: no routine, tool or model reaches that.
 * With nothing saved yet the check is on by default, so picking an hour then also makes it. Turning
 * it on needs a time zone saved in the person's profile (never UTC by default) and a Mico on the
 * server's Pi loop. One transaction under the Mico's row lock, then the routine row: two
 * simultaneous turn-ons make one routine; a refusal (a routine of the same name, the active-routine
 * limit, no main chat) rolls everything back. On unless MYCELLIOS_OPEN_LOOPS is 0, false or off
 * (turning off always works).
 *
 * `onlyIfUnset` (ensureOpenLoopsRoutine): act only while this Mico has no saved setting and no check
 * routine; otherwise change nothing.
 */
export async function updateOpenLoops(
  deps: ScheduleToolDeps,
  scope: BotScope,
  patch: { enabled?: boolean; hour?: number },
  env: Env = process.env,
  now: Date = new Date(),
  options: { onlyIfUnset?: boolean } = {},
): Promise<OpenLoopsUpdateResult> {
  if (!openLoopsEnabled(env) && patch.enabled !== false) return { ok: false, code: "off" };
  const unchanged: UpdateOutcome = { ok: true, wake: null, cancel: null, created: null };
  const outcome = await withTransactionRetry(() => deps.prisma.$transaction(async (tx): Promise<UpdateOutcome> => {
    // The main chat, which a new check routine points at: locked before the Mico (lockRoutineWriters).
    const main = await tx.thread.findFirst({ where: { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId }, select: { id: true } });
    const written = await withOpenLoopsRecord<UpdateOutcome>(tx, scope, main?.id ?? null, async (current, bot) => {
      if (options.onlyIfUnset && (current || await openLoopsRoutine(tx, scope))) return { result: unchanged };
      const timezone = await morningBriefTimeZone(tx, scope.userId);
      const setting: OpenLoopsSetting = { ...effectiveOpenLoopsSetting(current) };
      if (patch.hour !== undefined) setting.hour = patch.hour;
      // Nothing saved yet means on by default: any change that does not turn it off turns it on.
      const turnOn = patch.enabled === true || (patch.enabled === undefined && !current);
      if (turnOn) {
        if (!timezone) return { result: { ok: false, code: "no_timezone" } };
        if (!openLoopsMicoAllowed(bot)) return { result: { ok: false, code: "engine" } };
        setting.enabled = true;
        setting.since = now.toISOString();
      } else if (patch.enabled === false) {
        setting.enabled = false;
      }
      const routine = await openLoopsRoutine(tx, scope);
      const cron = openLoopsCron(setting.hour, morningBriefJitterMinute(scope.userId, scope.botId));
      if (!routine) {
        // Nothing exists yet and the check is not being turned on: only the record keeps the choice.
        if (!turnOn) return { next: setting, result: { ok: true, wake: null, cancel: null, created: null } };
        if (!main) throw new UpdateRefusal({ ok: false, code: "failed", message: "This Mico has no main chat." });
        const blocked = await openLoopsCreationBlock(tx, scope);
        if (blocked) throw new UpdateRefusal({ ok: false, code: "failed", message: blocked.message });
        const nextRunAt = nextCronDate(cron, now, timezone!);
        const row = await tx.routine.create({
          data: {
            spaceId: scope.spaceId, botId: scope.botId, userId: scope.userId, threadId: main.id,
            name: OPEN_LOOPS_ROUTINE_NAME, prompt: OPEN_LOOPS_PROMPT, crons: [cron], timezone: timezone!,
            notify: true, active: true, nextRunAt,
            createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null,
          },
          select: { id: true },
        });
        return {
          next: setting,
          result: { ok: true, wake: nextRunAt ? { routineId: row.id, at: nextRunAt } : null, cancel: null, created: { routineId: row.id, threadId: main.id } },
        };
      }
      // The routine exists: bring it in line with the record (and the saved zone, when there is one).
      const active = patch.enabled === undefined ? routine.active : patch.enabled;
      if (patch.enabled === undefined && !current) setting.enabled = routine.active;
      const zone = timezone ?? routine.timezone;
      const nextRunAt = active && timezone ? nextCronDate(cron, now, zone) : null;
      await tx.routine.update({
        where: { id: routine.id },
        data: {
          crons: [cron], timezone: zone, prompt: OPEN_LOOPS_PROMPT, active, nextRunAt,
          // An older row with an outside trigger switched on normalizes itself on every save.
          ...MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS,
          ...(patch.enabled === undefined ? {} : { pausedByRunId: null, pausedByRunAt: null }),
        },
      });
      return {
        next: setting,
        result: { ok: true, wake: nextRunAt ? { routineId: routine.id, at: nextRunAt } : null, cancel: nextRunAt ? null : routine.id, created: null },
      };
    });
    if (written === "missing") return { ok: false, code: "not_found" };
    if (written === "unreadable") return { ok: false, code: "unreadable" };
    return written.result;
  })).catch((error: unknown) => {
    if (error instanceof UpdateRefusal) return error.outcome;
    throw error;
  });
  if (!outcome.ok) return outcome;
  // After the commit: the wake-ups follow the rows (the job reconciler repairs a missed one).
  if (outcome.cancel) await deps.jobs.cancel(routineJobKey(outcome.cancel)).catch(() => undefined);
  if (outcome.wake) {
    await deps.jobs.enqueue(routineWakeupJob(outcome.wake.routineId, outcome.wake.at)).catch((error: unknown) =>
      getLogger().warn("open_loops.wake_not_scheduled", { "routine.id": outcome.wake!.routineId, error: error instanceof Error ? error.name : "failed" }));
  }
  if (outcome.created) {
    await deps.events.append({
      spaceId: scope.spaceId, threadId: outcome.created.threadId, botId: scope.botId,
      type: "routine.created", payload: { name: OPEN_LOOPS_ROUTINE_NAME },
    }).catch(() => undefined);
  }
  return { ok: true };
}

/**
 * Makes the evening check of a Mico that has none yet, on by default at the default hour
 * (specs/proactive-micos, phase 5): called when the Mico writes an open loop down in a turn its
 * owner started in their own private chat. It acts only while the Mico has no saved setting and no
 * check routine, so an explicit off, a routine the owner paused or deleted, or an hour they chose is
 * never touched. It needs what turning it on needs (switch, time zone, a Mico on the server's Pi
 * loop, a main chat, a free routine slot); without one of them nothing is written and a later open
 * loop tries again. It runs no model and costs nothing: each evening the deterministic pre-filter
 * still ends quiet before any model turn when nothing is open.
 */
export async function ensureOpenLoopsRoutine(
  deps: ScheduleToolDeps,
  scope: BotScope,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<OpenLoopsUpdateResult> {
  if (!openLoopsEnabled(env)) return { ok: false, code: "off" };
  return updateOpenLoops(deps, scope, { enabled: true }, env, now, { onlyIfUnset: true });
}

/**
 * After the person's saved time zone changed or was cleared: every check routine of theirs that is
 * on follows it, under each Mico's row lock (in id order, then the routine row). Without a zone it
 * stays on but holds no next time (never a UTC guess); with one, it is realigned from now. Only while
 * the server switch is on, and only for a Mico whose own setting is on (or unset, which is on):
 * otherwise nothing is written
 * or woken (a check turned back on later is realigned by its own wake-up or its settings).
 */
export async function realignOpenLoopsTimezone(
  deps: Pick<ScheduleToolDeps, "prisma" | "jobs">,
  userId: string,
  now: Date = new Date(),
  env: Env = process.env,
): Promise<{ wake: Array<{ routineId: string; at: Date }>; cancel: string[] }> {
  if (!openLoopsEnabled(env)) return { wake: [], cancel: [] };
  const outcome = await deps.prisma.$transaction(async (tx) => {
    const timezone = await morningBriefTimeZone(tx, userId);
    const candidates = await tx.routine.findMany({
      where: { userId, active: true, createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null },
      select: { id: true, botId: true },
      orderBy: { botId: "asc" },
      take: 200,
    });
    const botIds = [...new Set(candidates.map((row) => row.botId))].sort();
    for (const botId of botIds) await lockBot(tx, botId);
    // Read under the locks: a Mico whose setting is off (or unreadable) is left exactly as it is.
    const settingOn = new Set((await tx.bot.findMany({
      where: { id: { in: botIds }, userId, archivedAt: null },
      select: { id: true, micoPreferences: true },
    })).filter((bot) => {
      const parsed = parsePreferences(bot.micoPreferences);
      return parsed.success && effectiveOpenLoopsSetting(parsed.data.openLoops).enabled;
    }).map((bot) => bot.id));
    const wake: Array<{ routineId: string; at: Date }> = [];
    const cancel: string[] = [];
    for (const { id, botId } of candidates) {
      if (!settingOn.has(botId)) continue;
      const routine = await tx.routine.findFirst({ where: { id, userId, active: true }, select: { id: true, timezone: true, crons: true, nextRunAt: true } });
      if (!routine) continue;
      if (!timezone) {
        if (routine.nextRunAt === null) continue;
        await tx.routine.updateMany({ where: { id, userId, active: true }, data: { nextRunAt: null } });
        cancel.push(id);
        continue;
      }
      if (routine.timezone === timezone && routine.nextRunAt !== null) continue;
      const cron = routine.crons[0];
      const nextRunAt = cron ? nextCronDate(cron, now, timezone) : null;
      await tx.routine.updateMany({ where: { id, userId, active: true }, data: { timezone, nextRunAt } });
      if (nextRunAt) wake.push({ routineId: id, at: nextRunAt });
      else cancel.push(id);
    }
    return { wake, cancel };
  });
  for (const id of outcome.cancel) await deps.jobs.cancel(routineJobKey(id)).catch(() => undefined);
  for (const { routineId, at } of outcome.wake) {
    await deps.jobs.enqueue(routineWakeupJob(routineId, at)).catch((error: unknown) =>
      getLogger().warn("open_loops.wake_not_scheduled", { "routine.id": routineId, error: error instanceof Error ? error.name : "failed" }));
  }
  return outcome;
}

type CheckRoutine = { id: string; spaceId: string; userId: string; botId: string; timezone: string };

export type OpenLoopsGate = { run: true } | { run: false; reason: OpenLoopsSkip; realignTimezone?: string };

/**
 * Whether a scheduled check may start now, without any model turn and without writing anything:
 * switch, the person's setting, the Mico still the owner's and on the Pi loop, the saved time zone,
 * the local evening window, one scheduled check per local day of this Mico, two weeks of inactivity
 * (quiet until their next action) and then the chats themselves: nothing open means quiet. The day
 * is consumed only by claimOpenLoopsRun, with the run, in one transaction.
 */
export async function evaluateOpenLoops(
  prisma: PrismaClient,
  routine: CheckRoutine,
  micoPreferences: unknown,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<OpenLoopsGate> {
  const switchOn = openLoopsEnabled(env);
  if (!switchOn) return { run: false, reason: "off" };
  const parsed = parsePreferences(micoPreferences);
  const setting = parsed.success ? effectiveOpenLoopsSetting(parsed.data.openLoops) : undefined;
  if (!setting?.enabled) return { run: false, reason: "paused" };
  const scope = { spaceId: routine.spaceId, userId: routine.userId, botId: routine.botId };
  const bot = await prisma.bot.findFirst({ where: { id: routine.botId, spaceId: routine.spaceId, userId: routine.userId, archivedAt: null }, select: { agentEngine: true, modelProvider: true } });
  if (!bot) return { run: false, reason: "not_owner" };
  if (!openLoopsMicoAllowed(bot)) return { run: false, reason: "engine" };
  const [timezone, lastActivityAt, scheduledRunsAt] = await Promise.all([
    morningBriefTimeZone(prisma, routine.userId),
    lastOwnerActivity(prisma, scope),
    scheduledCheckRunsAt(prisma, scope, now),
  ]);
  const schedule = openLoopsScheduleGate({
    switchOn, enabled: setting.enabled, timezone, routineTimezone: routine.timezone, hour: setting.hour,
    lastAt: validDate(setting.lastAt), scheduledRunsAt, lastActivityAt, since: validDate(setting.since), now,
  });
  if (!schedule.run) {
    return schedule.reason === "timezone_changed" && timezone
      ? { run: false, reason: schedule.reason, realignTimezone: timezone }
      : { run: false, reason: schedule.reason };
  }
  const work = await openLoopsWork(prisma, scope, now, env);
  return work.gate.run ? { run: true } : { run: false, reason: "nothing" };
}

type CheckRunRow = Awaited<ReturnType<Tx["run"]["create"]>>;

export type OpenLoopsClaim =
  | { run: CheckRunRow }
  /** Not admitted. `advanced`: the schedule already moved on in the same transaction. */
  | { skipped: OpenLoopsSkip; advanced: boolean }
  | null;

/**
 * Admits one scheduled check and makes its run, in ONE transaction under the Mico's row lock and
 * then the routine's row: the schedule is claimed (moved on only if still at this occurrence, so of
 * two simultaneous wake-ups only one claims it), the switch, setting, engine, zone and this Mico's
 * day are checked again, then the run is written and the record takes the day. A second wake-up
 * waits for the first to commit and finds the occurrence claimed. null: another wake-up claimed it.
 */
export async function claimOpenLoopsRun(
  prisma: PrismaClient,
  input: { routine: CheckRoutine; scheduledAt: Date; nextRunAt: Date | null; threadId: string; env?: Env; now?: Date },
): Promise<OpenLoopsClaim> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const { routine } = input;
  const scope = { spaceId: routine.spaceId, userId: routine.userId, botId: routine.botId };
  try {
    return await withTransactionRetry(() => prisma.$transaction(async (tx): Promise<OpenLoopsClaim> => {
      const outcome = await withOpenLoopsRecord<OpenLoopsClaim>(tx, scope, input.threadId, async (stored, bot) => {
        const current = effectiveOpenLoopsSetting(stored);
        const claimed = await tx.routine.updateMany({
          where: { id: routine.id, active: true, nextRunAt: input.scheduledAt, createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null, bot: { archivedAt: null } },
          data: { lastRunAt: now, nextRunAt: input.nextRunAt, ...(input.nextRunAt ? {} : { active: false }) },
        });
        if (claimed.count !== 1) return { result: null };
        if (!openLoopsEnabled(env)) return { result: { skipped: "off", advanced: true } };
        if (!current.enabled) return { result: { skipped: "paused", advanced: true } };
        if (!openLoopsMicoAllowed(bot)) return { result: { skipped: "engine", advanced: true } };
        const timezone = await morningBriefTimeZone(tx, routine.userId);
        if (!timezone) return { result: { skipped: "no_timezone", advanced: true } };
        if (timezone !== routine.timezone) return { result: { skipped: "timezone_changed", advanced: true } };
        const clock = localClock(now, timezone);
        if (!clock) return { result: { skipped: "no_timezone", advanced: true } };
        const runsAt = await scheduledCheckRunsAt(tx, scope, now);
        if (openLoopsSameDay({ timezone, date: clock.date, lastAt: validDate(current.lastAt), scheduledRunsAt: runsAt })) {
          return { result: { skipped: "same_day", advanced: true } };
        }
        const model = await tx.routine.findUnique({ where: { id: routine.id }, select: { modelProvider: true, modelId: true, thinkingLevel: true } });
        const task = await tx.task.create({
          // The current instructions, never the routine's stored copy (an older wording lacks newer rules).
          data: { spaceId: routine.spaceId, botId: routine.botId, threadId: input.threadId, userId: routine.userId, prompt: OPEN_LOOPS_PROMPT, status: "queued", createdAt: now },
        });
        const run = await tx.run.create({
          data: {
            createdAt: now,
            spaceId: routine.spaceId, botId: routine.botId, threadId: input.threadId, taskId: task.id, userId: routine.userId,
            status: "queued", trigger: "routine", routineId: routine.id,
            clientNonce: openLoopsRunNonce(routine.botId, now),
            ...(model ? routineRunModelPin(model) : {}),
          },
        });
        return { next: { ...current, lastAt: now.toISOString(), attemptRunId: run.id }, result: { run } };
      });
      if (outcome === "missing" || outcome === "unreadable") return { skipped: "paused", advanced: false };
      return outcome.result;
    }));
  } catch (error) {
    // The same instant's nonce already exists (a duplicate delivery): nothing committed.
    if ((error as { code?: unknown })?.code === "P2002") return { skipped: "same_day", advanced: false };
    throw error;
  }
}

export type ManualOpenLoopsResult =
  | { ok: true; runId: string | null; created: boolean; nothing: boolean }
  | { ok: false; code: "off" | "paused" | "engine" | "unreadable" | "not_found" };

/**
 * How long before a press a Run now may have ended and still count as overlapping it: its end is
 * stamped inside its publication's transaction, before that commits, and by the worker's clock.
 */
export const OPEN_LOOPS_MANUAL_OVERLAP_MS = 10_000;

/**
 * The original Run now of this request, or the latest that overlaps a press at `pressedAt`: still unfinished,
 * or completed (or failed) at most OPEN_LOOPS_MANUAL_OVERLAP_MS before the press (it finished while the
 * press was being read or decided, or the two presses came together), if any.
 */
async function previousManualRun(
  db: Db,
  scope: BotScope,
  routineId: string,
  pressedAt: Date,
  requestTag: string,
) {
  // A retry may arrive after the overlap window, even while a different check is active.
  // Prefer the exact request in both reads. Cancelled work is never returned as a success.
  if (requestTag) {
    const previous = await db.run.findFirst({
      where: {
        spaceId: scope.spaceId,
        userId: scope.userId,
        botId: scope.botId,
        routineId,
        trigger: "routine",
        status: { not: "cancelled" },
        clientNonce: {
          startsWith: `${OPEN_LOOPS_RUN_NONCE_PREFIX}${scope.botId}:`,
          endsWith: `${requestTag}${OPEN_LOOPS_MANUAL_NONCE_SUFFIX}`,
        },
      },
      select: { id: true },
    });
    if (previous) return previous;
  }
  return db.run.findFirst({
    where: {
      spaceId: scope.spaceId, botId: scope.botId, routineId, trigger: "routine",
      clientNonce: { startsWith: `${OPEN_LOOPS_RUN_NONCE_PREFIX}${scope.botId}:`, endsWith: OPEN_LOOPS_MANUAL_NONCE_SUFFIX },
      OR: [
        { status: { in: UNFINISHED_RUN_STATUSES } },
        // A run the person cancelled is never returned: pressing again then means another check.
        { status: { in: ["completed", "failed"] }, completedAt: { gte: new Date(pressedAt.getTime() - OPEN_LOOPS_MANUAL_OVERLAP_MS) } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
}

/**
 * The person's Run now of a Mico's check. It never spends the day's scheduled check (it writes no
 * record and its nonce says so). With nothing open it starts no turn and costs nothing. A press that
 * overlaps an earlier Run now of this Mico (still unfinished, or ended just before or while this press
 * was read) returns that run: first read without any lock, so a press while that run's reply is being
 * published (which holds the main chat) returns it at once instead of waiting and starting a second
 * turn; then, if none, decided again and written under the main chat's and the Mico's locks. Both
 * reads use the press's own start, so a run that finished between them (or before a delayed first
 * read) is still the one returned: two presses together make one turn.
 */
export async function queueManualOpenLoops(
  prisma: PrismaClient,
  input: {
    scope: BotScope;
    threadId: string;
    pressedAt?: Date;
    clientNonce?: string;
    env?: Env;
    now?: Date;
  },
): Promise<ManualOpenLoopsResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  // Setup can outlast the overlap window. Only deduplication uses the API arrival time.
  const pressedAt = input.pressedAt ?? now;
  // Preserve the admission timestamp and manual suffix without persisting raw client input.
  const requestTag = input.clientNonce
    ? `:request:${createHash("sha256").update(input.clientNonce).digest("hex")}`
    : "";
  const { scope } = input;
  if (!openLoopsEnabled(env)) return { ok: false, code: "off" };
  const work = await openLoopsWork(prisma, scope, now, env);
  const seen = await prisma.bot.findFirst({
    where: { id: scope.botId, spaceId: scope.spaceId, userId: scope.userId, archivedAt: null },
    select: { micoPreferences: true, agentEngine: true, modelProvider: true },
  });
  const seenPreferences = seen ? parsePreferences(seen.micoPreferences) : null;
  if (seen && seenPreferences?.success && effectiveOpenLoopsSetting(seenPreferences.data.openLoops).enabled && openLoopsMicoAllowed(seen)) {
    const routine = await openLoopsRoutine(prisma, scope);
    const pending = routine?.active
      ? await previousManualRun(prisma, scope, routine.id, pressedAt, requestTag)
      : null;
    if (pending) return { ok: true, runId: pending.id, created: false, nothing: false };
  }
  return withTransactionRetry(() => prisma.$transaction(async (tx): Promise<ManualOpenLoopsResult> => {
    const outcome = await withOpenLoopsRecord<ManualOpenLoopsResult>(tx, scope, input.threadId, async (current, bot) => {
      if (!effectiveOpenLoopsSetting(current).enabled) return { result: { ok: false, code: "paused" } };
      const routine = await openLoopsRoutine(tx, scope);
      if (!routine?.active) return { result: { ok: false, code: "paused" } };
      if (!openLoopsMicoAllowed(bot)) return { result: { ok: false, code: "engine" } };
      const pending = await previousManualRun(tx, scope, routine.id, pressedAt, requestTag);
      if (pending) return { result: { ok: true, runId: pending.id, created: false, nothing: false } };
      if (!work.gate.run) return { result: { ok: true, runId: null, created: false, nothing: true } };
      const model = await tx.routine.findUnique({ where: { id: routine.id }, select: { modelProvider: true, modelId: true, thinkingLevel: true } });
      const task = await tx.task.create({
        data: { spaceId: scope.spaceId, botId: scope.botId, threadId: input.threadId, userId: scope.userId, prompt: OPEN_LOOPS_PROMPT, status: "queued", createdAt: now },
      });
      const run = await tx.run.create({
        data: {
          createdAt: now,
          spaceId: scope.spaceId, botId: scope.botId, threadId: input.threadId, taskId: task.id, userId: scope.userId,
          status: "queued", trigger: "routine", routineId: routine.id,
          clientNonce: `${openLoopsRunNonce(scope.botId, now)}${requestTag}${OPEN_LOOPS_MANUAL_NONCE_SUFFIX}`,
          ...(model ? routineRunModelPin(model) : {}),
        },
        select: { id: true },
      });
      return { result: { ok: true, runId: run.id, created: true, nothing: false } };
    });
    if (outcome === "missing") return { ok: false, code: "not_found" };
    if (outcome === "unreadable") return { ok: false, code: "unreadable" };
    return outcome.result;
  }));
}

/**
 * What the model saw of one scratchpad item: the version every write of the turn compares with (one
 * conditional statement), advanced only by the turn's own successful write.
 */
export type OpenLoopItemSnapshot = { id: string; title: string; status: string; updatedAt: Date };

/**
 * The loops one turn was given: each candidate chat with the version it was read at and the link
 * the note gave for it, and the open-loop items listed, each as the model saw it. Only what the note
 * shows (at most OPEN_LOOPS_MAX_THREADS chats and OPEN_LOOPS_MAX_ITEMS items) is given.
 */
export type OpenLoopsGiven = {
  threads: Array<{ threadId: string; version: string; chat?: string }>;
  /** Every item handed over (questions and tasks, then topics), each re-checked like a chat. */
  items: OpenLoopItemSnapshot[];
  /** The ids of the topics among them (the only topics the turn's context and tools show or change). */
  topicIds?: string[];
};

/** The link the note gives a chat (the Mico's main chat, or one of its conversations). */
export function openLoopChatPath(thread: { botId: string; threadId: string; main: boolean }): string {
  return `/app/${encodeURIComponent(thread.botId)}${thread.main ? "" : `?task=${encodeURIComponent(thread.threadId)}`}`;
}

export type OpenLoopsTurn =
  | { ok: true; note: string; given: OpenLoopsGiven }
  | { ok: false; reason: OpenLoopsTurnRefusal };

type OpenLoopsTurnRefusal = "off" | "not_admitted" | "routine_gone" | "paused" | "engine" | "not_owner" | "no_timezone" | "outside_window" | "nothing" | "not_eligible";

type CheckRun = { id: string; spaceId: string; userId: string; botId: string; routineId: string | null; trigger: string; clientNonce: string | null; createdAt: Date };

/**
 * Whether an admitted check may still reach the model, without reading any chat: the switch is on,
 * the run is this Mico's admitted check (its nonce names this Mico; a scheduled one is the record's
 * attempt), its routine is still managed and on, the Mico is still the owner's and on the Pi loop and
 * a scheduled check is still in its local evening (one asked for: within three hours).
 */
async function admitOpenLoopsTurn(prisma: PrismaClient, run: CheckRun, env: Env, now: Date): Promise<{ ok: true; manual: boolean } | { ok: false; reason: OpenLoopsTurnRefusal }> {
  if (!openLoopsEnabled(env)) return { ok: false, reason: "off" };
  if (!isOpenLoopsRun(run) || !(run.clientNonce ?? "").startsWith(`${OPEN_LOOPS_RUN_NONCE_PREFIX}${run.botId}:`)) return { ok: false, reason: "not_admitted" };
  const manual = isManualOpenLoopsRun(run);
  const routine = run.routineId
    ? await prisma.routine.findFirst({
        where: { id: run.routineId, spaceId: run.spaceId, userId: run.userId, botId: run.botId },
        select: { active: true, timezone: true, createdByTokenName: true, createdByTokenId: true },
      })
    : null;
  if (!routine || managedRoutineSource(routine) !== OPEN_LOOPS_SOURCE) return { ok: false, reason: "routine_gone" };
  if (!routine.active) return { ok: false, reason: "paused" };
  const bot = await prisma.bot.findFirst({
    where: { id: run.botId, spaceId: run.spaceId, userId: run.userId, archivedAt: null },
    select: { micoPreferences: true, agentEngine: true, modelProvider: true },
  });
  if (!bot) return { ok: false, reason: "not_owner" };
  const parsed = parsePreferences(bot.micoPreferences);
  const setting = parsed.success ? effectiveOpenLoopsSetting(parsed.data.openLoops) : undefined;
  if (!setting?.enabled) return { ok: false, reason: "paused" };
  if (!manual && setting.attemptRunId !== run.id) return { ok: false, reason: "not_admitted" };
  if (!openLoopsMicoAllowed(bot)) return { ok: false, reason: "engine" };
  let timezone: string | null = null;
  if (!manual) {
    timezone = await morningBriefTimeZone(prisma, run.userId);
    if (!timezone || timezone !== routine.timezone) return { ok: false, reason: "no_timezone" };
  }
  if (!openLoopsTurnInWindow({ manual, createdAt: run.createdAt, now, timezone: timezone ?? routine.timezone, hour: setting.hour })) {
    return { ok: false, reason: "outside_window" };
  }
  return { ok: true, manual };
}

/**
 * Checked when a check's turn is about to start (first start, after a usage-limit wait, any resume):
 * admitted as above and something still open. Otherwise the turn ends quiet with no model. The data
 * it gets is read now, on the server, and never stored; `given` says which loops it holds.
 */
export async function prepareOpenLoopsTurn(
  prisma: PrismaClient,
  run: CheckRun,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<OpenLoopsTurn> {
  const admitted = await admitOpenLoopsTurn(prisma, run, env, now);
  if (!admitted.ok) return admitted;
  const scope = { spaceId: run.spaceId, userId: run.userId, botId: run.botId };
  const work = await openLoopsWork(prisma, scope, now, env);
  if (!work.gate.run) return { ok: false, reason: "nothing" };
  const { topics } = work;
  const snapshot = (item: OpenLoopItemSnapshot): OpenLoopItemSnapshot => ({ id: item.id, title: item.title, status: item.status, updatedAt: item.updatedAt });
  return {
    ok: true,
    note: openLoopsNote({ threads: work.threads, items: work.items, ...(topics.length ? { topics } : {}), now, manual: admitted.manual }),
    given: {
      threads: work.threads.slice(0, OPEN_LOOPS_MAX_THREADS).map((thread) => ({ threadId: thread.threadId, version: thread.version, chat: openLoopChatPath(thread) })),
      items: [...work.items.slice(0, OPEN_LOOPS_MAX_ITEMS).map(snapshot), ...topics.map(snapshot)],
      ...(topics.length ? { topicIds: topics.map((topic) => topic.id) } : {}),
    },
  };
}

/**
 * Before every later model call and right before publishing: the check is still admitted, and what
 * it holds is still true. Each chat it was given is still a candidate at the same version (any new
 * message there, the person's answer included, makes the excerpt it holds out of date) and each item
 * it was given is still an open loop that is open or parked at exactly the version in `given` (the
 * caller passes its snapshot, which only the turn's own writes advance: the owner's edit, rename or
 * completion makes it out of date). A loop that appeared since is not one it holds, so it changes
 * nothing. Out of date: the turn ends quiet, since the model already read the answered excerpt.
 *
 * When it was handed topics, the person must not have set aside this Mico's current forgotten entry in
 * Needs you since (Done, Not useful or held).
 *
 * `lock` (the publication's own check, inside its transaction after the destination thread's lock):
 * the given chats and items are locked first, in id order, so an answer or an edit either committed
 * before this read (and is seen) or waits until the publication has committed.
 */
export async function recheckOpenLoopsTurn(
  prisma: PrismaClient,
  run: CheckRun,
  given: OpenLoopsGiven,
  env: Env = process.env,
  now: Date = new Date(),
  options: { lock?: boolean } = {},
): Promise<{ ok: true } | { ok: false; reason: OpenLoopsTurnRefusal | "answered" }> {
  if (options.lock) {
    const threadIds = [...new Set(given.threads.map((thread) => thread.threadId))].sort();
    const itemIds = [...new Set(given.items.map((item) => item.id))].sort();
    if (threadIds.length) await prisma.$queryRaw`SELECT id FROM threads WHERE id IN (${Prisma.join(threadIds)}) ORDER BY id FOR SHARE`;
    if (itemIds.length) await prisma.$queryRaw`SELECT id FROM scratchpad_items WHERE id IN (${Prisma.join(itemIds)}) ORDER BY id FOR SHARE`;
  }
  const admitted = await admitOpenLoopsTurn(prisma, run, env, now);
  if (!admitted.ok) return admitted;
  if (!given.threads.length && !given.items.length) return { ok: false, reason: "nothing" };
  const scope = { spaceId: run.spaceId, userId: run.userId, botId: run.botId };
  if (given.threads.length) {
    const current = new Map((await collectOpenLoopThreads(prisma, scope, now)).map((thread) => [thread.threadId, thread.version]));
    if (given.threads.some((thread) => current.get(thread.threadId) !== thread.version)) return { ok: false, reason: "answered" };
  }
  if (given.items.length) {
    const rows = await prisma.scratchpadItem.findMany({
      where: { id: { in: given.items.map((item) => item.id) }, ...scope, status: { in: ["open", "parked"] } },
      select: { id: true, title: true, status: true, updatedAt: true },
      take: given.items.length,
    });
    const current = new Map(rows.filter((row) => isOpenLoopItem(row)).map((row) => [row.id, row]));
    const unchanged = (item: OpenLoopItemSnapshot) => {
      const row = current.get(item.id);
      return Boolean(row) && row!.title === item.title && row!.status === item.status && row!.updatedAt.getTime() === item.updatedAt.getTime();
    };
    if (!given.items.every(unchanged)) return { ok: false, reason: "answered" };
    if (given.topicIds?.length && await forgottenEntrySetAside(prisma, scope, now, { openLoops: true })) return { ok: false, reason: "not_eligible" };
  }
  return { ok: true };
}

/**
 * Whether the owner's wallet can pay a check that runs on Credits: the account is in Credit mode and
 * its balance, less Credits whose lot already expired, is above zero. Without it the check ends quiet
 * before the model: no failure, no message (an unattended paid extra never fails loudly).
 */
export async function openLoopsCreditsAvailable(prisma: PrismaClient, scope: { spaceId: string; userId: string }, now: Date = new Date()): Promise<boolean> {
  const membership = await organizationForMember(prisma, scope);
  if (!membership) return false;
  const account = await prisma.modelCreditAccount.findUnique({ where: { organizationId: membership.organizationId }, select: { mode: true, balanceMicros: true } });
  if (!account || account.mode !== "credits") return false;
  const expired = await prisma.modelCreditLot.aggregate({
    where: { organizationId: membership.organizationId, expiresAt: { lte: now }, availableMicros: { gt: 0n } },
    _sum: { availableMicros: true },
  });
  return account.balanceMicros - (expired._sum.availableMicros ?? 0n) > 0n;
}
