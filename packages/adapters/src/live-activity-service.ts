import { randomUUID } from "node:crypto";
import {
  isTaskConversation,
  NotificationSettingsSchema,
  notificationAllowed,
} from "@mycellios/contracts";
import type {
  LiveActivityRegistration,
  LiveActivityUnregistration,
  NotificationSettings,
} from "@mycellios/contracts";
import { isBackgroundRunTrigger } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { currentMicoScriptQuestion, runAsSystem, withTransactionRetry } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { credentialDigest } from "./credential-digest.js";
import {
  ApnsLiveActivitySender,
  apnsConfigFromEnv,
  buildTurnActivityPush,
  turnActivityPhase,
  turnActivityState,
} from "./live-activity-push.js";
import type { TurnActivityAction, TurnActivityPhase } from "./live-activity-push.js";
import { EncryptedSecretStore } from "./secrets.js";

/**
 * Server side of iOS Live Activities (specs/apple-live-activities/spec.md), behind
 * MYCELLIOS_APPLE_COMPANIONS=1 and an APNs key.
 *
 * The phone registers an activity's push token per conversation (and, on iOS 17.2+, a
 * push-to-start token per device). The run lifecycle calls `observe` next to the notification
 * producers; a sweep repeats it for anything the hooks miss (stops, expiries, other replicas).
 * Each change becomes a row in an encrypted, durable outbox that one worker claims and sends.
 * Tokens, lines and names are never logged.
 */

/** Seconds between routine progress updates of one activity. */
const PROGRESS_INTERVAL_MS = 15_000;
/** Progress lines arriving faster than this per conversation are coalesced in memory first. */
const LINE_THROTTLE_MS = 5_000;
/** An activity lasts at most eight hours on iOS, plus up to four on the Lock Screen. */
const ACTIVITY_TOKEN_HOURS = 12;
const START_TOKEN_DAYS = 30;
/** Live Activity tokens per account, across activities and devices. */
export const LIVE_ACTIVITY_TOKEN_LIMIT = 20;
/** Only turns this recent are started remotely; older ones are already being watched or done. */
const START_WINDOW_MS = 2 * 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 300_000];
/** Turns another Mico started finish without notice, so they start no activity either. */
const OTHER_MICO_TRIGGERS = new Set(["bot_message", "delegated_task"]);
const ACTIVE_STATUSES = ["queued", "leased", "running", "waiting_input", "waiting_takeover"];

/** Without hidden previews' permission the activity shows these words and the app's name. */
const PRIVATE_NAME = "Mycellios";
const PRIVATE_START_BODY = "Your Mico is working.";

export class LiveActivityUnavailableError extends Error {
  constructor() {
    super("Live Activities are not available on this server");
  }
}
export class LiveActivitySessionEndedError extends Error {
  constructor() {
    super("Live Activity session ended");
  }
}
export class LiveActivityForbiddenError extends Error {
  constructor() {
    super("Conversation not available to this account");
  }
}

export type LiveActivityObservation = {
  userId: string;
  threadId: string;
  /** The run the caller saw; its line is used only while it is still the conversation's newest. */
  runId?: string;
  /** What the Mico is doing now, or what it asks. Shown only when previews are allowed. */
  line?: string;
};

/** What the executor needs: a cheap, non-blocking notice that a conversation's turn changed. */
export interface LiveActivityObserver {
  observe(input: LiveActivityObservation): Promise<void>;
}

type LiveActivitySender = Pick<ApnsLiveActivitySender, "send">;

type TokenRow = {
  id: string;
  userId: string;
  sessionId: string;
  kind: "activity" | "start";
  ciphertext: string;
  botId: string | null;
  threadId: string | null;
  lastPhase: string | null;
  lastSentAtMs: string | null;
};
type DeliveryRow = {
  id: string;
  tokenId: string;
  userId: string;
  spaceId: string;
  botId: string;
  threadId: string;
  runId: string;
  event: "start" | "update" | "end";
  ciphertext: string;
  attempts: number;
};
/** Sealed in each outbox row. */
type SealedPush = {
  status: string;
  line?: string;
  startedAt: number;
  /** When the change happened; the APNs timestamp, so iOS drops an older update. */
  at: number;
  botName?: string;
  /** An ordinary question with fixed answers the Lock Screen or watch may answer. */
  question?: WaitingQuestion;
};
type WaitingQuestion = { askId: string; runId: string; actions: TurnActivityAction[]; taskThread: boolean };
type ObservedRun = {
  id: string;
  spaceId: string;
  botId: string;
  threadId: string;
  status: string;
  trigger: string;
  routineId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  bot: { name: string; notifyOnFinish: boolean; archivedAt: Date | null };
  thread: {
    groupId: string | null;
    memberUserId: string | null;
    taskBotId: string | null;
    taskKey: string | null;
  };
};

const system = <T>(fn: () => Promise<T>) => runAsSystem("account-owned Live Activity delivery", fn);
const terminal = (phase: TurnActivityPhase) =>
  phase === "done" || phase === "failed" || phase === "stopped";

/** Opt-in previews still never carry common credentials or control characters. */
function cleanLine(text: string): string {
  const hidden = text
    .replace(/\b(?:Bearer\s+\S+|(?:sk-|rk-|ghp_|github_pat_)[A-Za-z0-9_-]+)\b/gi, "[hidden]")
    .replace(/(?:password|token|api[_ -]?key|secret)\s*[:=]\s*\S+/gi, "[hidden]");
  const visible = Array.from(hidden, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  });
  return visible.join("").slice(0, 400);
}

export class LiveActivityService implements LiveActivityObserver {
  private readonly encryption: EncryptedSecretStore;
  private tables?: { ok: boolean; at: number };
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private draining?: Promise<void>;
  private readonly lines = new Map<
    string,
    { at: number; pending?: LiveActivityObservation; timer?: ReturnType<typeof setTimeout> }
  >();

  private readonly clock: () => number;
  private readonly lineThrottleMs: number;

  constructor(
    private readonly db: PrismaClient,
    encryptionKey: string,
    private readonly apns?: { sender: LiveActivitySender; bundleId: string },
    options: { clock?: () => number; lineThrottleMs?: number } = {},
  ) {
    this.encryption = new EncryptedSecretStore(encryptionKey);
    this.clock = options.clock ?? Date.now;
    this.lineThrottleMs = options.lineThrottleMs ?? LINE_THROTTLE_MS;
  }

  /** APNs is configured, so registrations are accepted and pushes can leave. */
  get configured(): boolean {
    return Boolean(this.apns);
  }

  /**
   * Whether the additive tables exist. A release can run before its migration; then the feature
   * stays unavailable instead of failing requests or runs. A missing table is checked again
   * after a minute.
   */
  async available(): Promise<boolean> {
    if (!this.apns) return false;
    const now = this.clock();
    if (this.tables && (this.tables.ok || now - this.tables.at < 60_000)) return this.tables.ok;
    try {
      const rows = await system(() =>
        this.db.$queryRaw<Array<{ ok: boolean }>>`SELECT (to_regclass('live_activity_tokens') IS NOT NULL
          AND to_regclass('live_activity_deliveries') IS NOT NULL) AS ok`,
      );
      this.tables = { ok: rows[0]?.ok === true, at: now };
    } catch {
      this.tables = { ok: false, at: now };
    }
    return this.tables.ok;
  }

  async register(userId: string, sessionId: string, input: LiveActivityRegistration) {
    if (!(await this.available())) throw new LiveActivityUnavailableError();
    const token = input.token.toLowerCase();
    if (!/^[0-9a-f]{16,200}$/.test(token)) throw new LiveActivityForbiddenError();
    const digest = credentialDigest(`live-activity:${token}`);
    const id = randomUUID();
    if (input.kind === "activity") {
      // Only the account's own one-to-one conversations with its own Mico: no groups and no
      // Space member's conversation, whose turns never notify the owner either.
      const thread = await system(() =>
        this.db.thread.findFirst({
          where: {
            id: input.threadId,
            userId,
            groupId: null,
            memberUserId: null,
            OR: [{ botId: input.botId }, { taskBotId: input.botId }],
            space: { memberships: { some: { userId } } },
          },
          select: { id: true },
        }),
      );
      const bot = await system(() =>
        this.db.bot.findFirst({
          where: { id: input.botId, userId, archivedAt: null },
          select: { id: true },
        }),
      );
      if (!thread || !bot) throw new LiveActivityForbiddenError();
    }
    const ciphertext = await this.seal(token, `live-activity-token:${id}`, userId);
    const now = this.clock();
    const expiresAt = new Date(
      now + (input.kind === "activity" ? ACTIVITY_TOKEN_HOURS * 3_600_000 : START_TOKEN_DAYS * 86_400_000),
    ).toISOString();
    await system(() =>
      withTransactionRetry(() =>
        this.db.$transaction(async (tx) => {
          // The account lock is shared with sign-out; the token lock with a device handover.
          for (const key of [`liveactivity:${userId}`, `liveactivity-token:${digest}`].sort())
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
          const sessions = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "session"
            WHERE id = ${sessionId} AND "userId" = ${userId} AND "expiresAt" > (now() AT TIME ZONE 'UTC') FOR UPDATE`;
          if (!sessions.length) throw new LiveActivitySessionEndedError();
          // A token belongs to the account that registered it last.
          await tx.$executeRaw`DELETE FROM live_activity_tokens WHERE digest = ${digest}`;
          if (input.kind === "activity")
            await tx.$executeRaw`DELETE FROM live_activity_tokens WHERE "userId" = ${userId}
              AND "sessionId" = ${sessionId} AND kind = 'activity' AND "threadId" = ${input.threadId}`;
          else
            await tx.$executeRaw`DELETE FROM live_activity_tokens WHERE "userId" = ${userId}
              AND "sessionId" = ${sessionId} AND kind = 'start'`;
          await tx.$executeRaw`INSERT INTO live_activity_tokens
            (id, "userId", "sessionId", kind, digest, ciphertext, "botId", "threadId", "expiresAt", "updatedAt")
            VALUES (${id}, ${userId}, ${sessionId}, ${input.kind}, ${digest}, ${ciphertext},
              ${input.kind === "activity" ? input.botId : null}, ${input.kind === "activity" ? input.threadId : null},
              ${expiresAt}::timestamptz, now())`;
          await tx.$executeRaw`DELETE FROM live_activity_tokens WHERE id IN (
            SELECT id FROM live_activity_tokens WHERE "userId" = ${userId}
            ORDER BY "updatedAt" DESC, id DESC OFFSET ${LIVE_ACTIVITY_TOKEN_LIMIT})`;
        }),
      ),
    );
    // A token can arrive after the turn moved on, or ended: bring the activity up to date now.
    if (input.kind === "activity") await this.observe({ userId, threadId: input.threadId });
  }

  async unregister(userId: string, sessionId: string, input: LiveActivityUnregistration = {}) {
    if (!(await this.available())) return;
    await system(
      () => this.db.$executeRaw`DELETE FROM live_activity_tokens WHERE "userId" = ${userId}
        AND "sessionId" = ${sessionId}
        AND (${input.kind ?? null}::text IS NULL OR kind = ${input.kind ?? null})
        AND (${input.threadId ?? null}::text IS NULL OR "threadId" = ${input.threadId ?? null})`,
    );
  }

  /** Sign-out removes the session's tokens; a session replacement keeps them on the new one. */
  async endSession(userId: string, sessionId: string, nextSessionId?: string) {
    if (!(await this.available())) return;
    await system(() =>
      this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`liveactivity:${userId}`}, 0))::text`;
        const next = nextSessionId
          ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "session"
            WHERE id = ${nextSessionId} AND "userId" = ${userId} AND "expiresAt" > (now() AT TIME ZONE 'UTC') FOR UPDATE`
          : [];
        if (next.length)
          await tx.$executeRaw`UPDATE live_activity_tokens SET "sessionId" = ${nextSessionId!}
            WHERE "userId" = ${userId} AND "sessionId" = ${sessionId}`;
        else
          await tx.$executeRaw`DELETE FROM live_activity_tokens WHERE "userId" = ${userId} AND "sessionId" = ${sessionId}`;
      }),
    );
  }

  /**
   * The run lifecycle hook. Looks at the conversation's newest turn and queues what its activity
   * should show: an update when the phase or (with previews) the line changed, the end once the
   * turn finished, failed or stopped, or a push-to-start for a turn that began elsewhere.
   */
  async observe(input: LiveActivityObservation): Promise<void> {
    if (!(await this.available())) return;
    if (input.line && this.throttleLine(input)) return;
    const queued = await system(() => this.observeNow(input));
    if (queued) this.kick();
  }

  /** Coalesces fast progress lines per conversation; the latest one is sent after the pause. */
  private throttleLine(input: LiveActivityObservation): boolean {
    const key = `${input.userId}:${input.threadId}`;
    const now = this.clock();
    const entry = this.lines.get(key);
    if (!entry || now - entry.at >= this.lineThrottleMs) {
      this.lines.set(key, { at: now });
      if (this.lines.size > 1_000) this.lines.delete(this.lines.keys().next().value!);
      return false;
    }
    entry.pending = input;
    entry.timer ??= setTimeout(() => {
      const latest = this.lines.get(key);
      this.lines.delete(key);
      if (latest?.pending)
        void this.observe(latest.pending).catch(() => getLogger().warn("Live Activity update unavailable"));
    }, this.lineThrottleMs - (now - entry.at));
    entry.timer.unref?.();
    return true;
  }

  private async observeNow(input: LiveActivityObservation): Promise<boolean> {
    const tokens = await this.db.$queryRaw<TokenRow[]>`SELECT id, "userId", "sessionId", kind, ciphertext,
        "botId", "threadId", "lastPhase", (extract(epoch FROM "lastSentAt")*1000)::text AS "lastSentAtMs"
      FROM live_activity_tokens
      WHERE "userId" = ${input.userId} AND "expiresAt" > now() AND (kind = 'start' OR "threadId" = ${input.threadId})`;
    if (!tokens.length) return false;
    const run = (await this.db.run.findFirst({
      where: { threadId: input.threadId, userId: input.userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        spaceId: true,
        botId: true,
        threadId: true,
        status: true,
        trigger: true,
        routineId: true,
        createdAt: true,
        startedAt: true,
        bot: { select: { name: true, notifyOnFinish: true, archivedAt: true } },
        thread: { select: { groupId: true, memberUserId: true, taskBotId: true, taskKey: true } },
      },
    })) as ObservedRun | null;
    if (!run || run.thread.groupId || run.thread.memberUserId) return false;
    const phase = turnActivityPhase(run.status);
    if (!phase) return false;
    const line = input.runId === run.id && input.line?.trim() ? cleanLine(input.line) : undefined;
    const question = run.status === "waiting_input" ? await this.waitingQuestion(run) : undefined;
    const activities = tokens.filter(
      (token) => token.kind === "activity" && token.botId === run.botId && token.lastPhase !== "ended",
    );
    let queued = false;
    for (const token of activities)
      queued = (await this.queueActivity(token, run, phase, line, question)) || queued;
    if (!activities.length && !terminal(phase)) {
      const starts = tokens.filter((token) => token.kind === "start");
      if (starts.length) queued = (await this.queueStarts(starts, run, input.userId, line, question)) || queued;
    }
    return queued;
  }

  /**
   * The waiting turn's question when it is an ordinary one (currentMicoScriptQuestion: never an
   * approval, a secret, a plan, a location or a site) with fixed answers and no typed input. Its
   * message id is what threads/answer checks the answer against.
   */
  private async waitingQuestion(run: ObservedRun): Promise<WaitingQuestion | undefined> {
    const question = await currentMicoScriptQuestion(this.db, run.threadId, run.id).catch(() => null);
    const ask = question?.ask;
    if (!question || !ask || ask.kind !== "ask" || ask.input || ask.questions?.length) return undefined;
    const actions = (ask.actions ?? [])
      .filter((action) => !action.outcome && action.id && action.label.trim())
      .map((action) => ({ id: action.id, label: action.label }));
    if (!actions.length) return undefined;
    return {
      askId: question.id,
      runId: run.id,
      actions,
      taskThread: !run.thread.groupId && run.thread.taskBotId === run.botId,
    };
  }

  private sealedPush(
    run: ObservedRun,
    line: string | undefined,
    botName?: string,
    question?: WaitingQuestion,
  ): SealedPush {
    return {
      status: run.status,
      ...(line ? { line } : {}),
      startedAt: (run.startedAt ?? run.createdAt).getTime(),
      at: this.clock(),
      ...(botName ? { botName } : {}),
      ...(question ? { question } : {}),
    };
  }

  private async queueActivity(
    token: TokenRow,
    run: ObservedRun,
    phase: TurnActivityPhase,
    line: string | undefined,
    question?: WaitingQuestion,
  ): Promise<boolean> {
    const user = token.userId;
    if (terminal(phase)) {
      const ciphertext = await this.seal(JSON.stringify(this.sealedPush(run, undefined)), `live-activity:${token.id}`, user);
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`liveactivity-push:${token.id}`}, 0))::text`;
        // Progress not yet claimed is superseded by the end.
        await tx.$executeRaw`DELETE FROM live_activity_deliveries WHERE "tokenId" = ${token.id}
          AND event = 'update' AND "finishedAt" IS NULL AND ("leaseUntil" IS NULL OR "leaseUntil" < now())`;
        await tx.$executeRaw`INSERT INTO live_activity_deliveries
          (id, "tokenId", "userId", "spaceId", "botId", "threadId", "runId", event, "eventKey", ciphertext, "dueAt", "expiresAt")
          VALUES (${randomUUID()}, ${token.id}, ${user}, ${run.spaceId}, ${run.botId}, ${run.threadId}, ${run.id},
            'end', ${`end:${run.id}`}, ${ciphertext}, now(), now() + interval '1 hour')
          ON CONFLICT ("tokenId", "eventKey") DO NOTHING`;
        await tx.$executeRaw`UPDATE live_activity_tokens SET "lastPhase" = 'ended' WHERE id = ${token.id}`;
      });
      return true;
    }
    // A new question while waiting is a change too: the activity must offer its answers.
    const key = question ? `${phase}:${question.askId}` : phase;
    const changed = token.lastPhase !== key;
    if (!changed && !line) return false;
    // With hidden previews a new line changes nothing on screen.
    if (!changed && !(await this.settings(user)).previews) return false;
    const now = this.clock();
    const lastSent = token.lastSentAtMs ? Number(token.lastSentAtMs) : 0;
    const due = new Date(changed ? now : Math.max(now, lastSent + PROGRESS_INTERVAL_MS)).toISOString();
    const ciphertext = await this.seal(
      JSON.stringify(this.sealedPush(run, line, undefined, question)),
      `live-activity:${token.id}`,
      user,
    );
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`liveactivity-push:${token.id}`}, 0))::text`;
      // One waiting update per activity: newer progress replaces it, keeping the earlier due time.
      const replaced = await tx.$executeRaw`UPDATE live_activity_deliveries SET ciphertext = ${ciphertext},
          "runId" = ${run.id}, "dueAt" = LEAST("dueAt", ${due}::timestamptz), "expiresAt" = now() + interval '10 minutes'
        WHERE "tokenId" = ${token.id} AND event = 'update' AND "finishedAt" IS NULL
          AND ("leaseUntil" IS NULL OR "leaseUntil" < now())`;
      if (!replaced)
        await tx.$executeRaw`INSERT INTO live_activity_deliveries
          (id, "tokenId", "userId", "spaceId", "botId", "threadId", "runId", event, "eventKey", ciphertext, "dueAt", "expiresAt")
          VALUES (${randomUUID()}, ${token.id}, ${user}, ${run.spaceId}, ${run.botId}, ${run.threadId}, ${run.id},
            'update', ${`update:${randomUUID()}`}, ${ciphertext}, ${due}::timestamptz, now() + interval '10 minutes')`;
      await tx.$executeRaw`UPDATE live_activity_tokens SET "lastPhase" = ${key} WHERE id = ${token.id}`;
    });
    return true;
  }

  /** Whether a turn that began elsewhere may start an activity, by the notice rules for finishes. */
  private async mayStart(run: ObservedRun, userId: string, recent = true): Promise<boolean> {
    if (isBackgroundRunTrigger(run.trigger) || OTHER_MICO_TRIGGERS.has(run.trigger) || run.bot.archivedAt)
      return false;
    if (recent && run.createdAt.getTime() < this.clock() - START_WINDOW_MS) return false;
    const routine = run.routineId
      ? await this.db.routine.findUnique({ where: { id: run.routineId }, select: { notify: true } })
      : null;
    if (routine ? !routine.notify : !run.bot.notifyOnFinish) return false;
    return notificationAllowed(await this.settings(userId), run.botId, "completion", this.clock(), {
      taskConversation: isTaskConversation(run.thread, run.botId),
    });
  }

  private async queueStarts(
    starts: TokenRow[],
    run: ObservedRun,
    userId: string,
    line: string | undefined,
    question?: WaitingQuestion,
  ): Promise<boolean> {
    if (!(await this.mayStart(run, userId))) return false;
    let queued = false;
    for (const token of starts) {
      const ciphertext = await this.seal(
        JSON.stringify(this.sealedPush(run, line, run.bot.name, question)),
        `live-activity:${token.id}`,
        userId,
      );
      // Once per turn and device. The short delay lets an open app register its own activity.
      const inserted = await this.db.$executeRaw`INSERT INTO live_activity_deliveries
        (id, "tokenId", "userId", "spaceId", "botId", "threadId", "runId", event, "eventKey", ciphertext, "dueAt", "expiresAt")
        VALUES (${randomUUID()}, ${token.id}, ${userId}, ${run.spaceId}, ${run.botId}, ${run.threadId}, ${run.id},
          'start', ${`start:${run.id}`}, ${ciphertext}, now() + interval '5 seconds', now() + interval '5 minutes')
        ON CONFLICT ("tokenId", "eventKey") DO NOTHING`;
      queued = queued || inserted > 0;
    }
    return queued;
  }

  /** Sends at once from a process that runs the outbox; others leave it to the next tick. */
  private kick() {
    if (!this.timer || this.draining) return;
    this.draining = this.deliverDue()
      .catch(() => getLogger().warn("Live Activity outbox unavailable"))
      .then(() => undefined)
      .finally(() => {
        this.draining = undefined;
      });
  }

  /** One pass of the durable repair: housekeeping, reconciliation and delivery. */
  async tick() {
    if (this.ticking || !(await this.available())) return;
    this.ticking = true;
    try {
      await system(async () => {
        await this.db.$executeRaw`DELETE FROM live_activity_deliveries WHERE "expiresAt" < now() - interval '1 day'`;
        await this.db.$executeRaw`DELETE FROM live_activity_tokens WHERE "expiresAt" < now()`;
        await this.db.$executeRaw`DELETE FROM live_activity_tokens t WHERE NOT EXISTS
          (SELECT 1 FROM "session" s WHERE s.id = t."sessionId" AND s."userId" = t."userId" AND s."expiresAt" > (now() AT TIME ZONE 'UTC'))`;
      });
      const watched = await system(() =>
        this.db.$queryRaw<Array<{ userId: string; threadId: string }>>`SELECT DISTINCT "userId", "threadId"
          FROM live_activity_tokens WHERE kind = 'activity' AND "lastPhase" IS DISTINCT FROM 'ended' LIMIT 200`,
      );
      const starters = await system(() =>
        this.db.$queryRaw<Array<{ userId: string }>>`SELECT DISTINCT "userId" FROM live_activity_tokens
          WHERE kind = 'start' LIMIT 500`,
      );
      const recent = starters.length
        ? await system(() =>
            this.db.run.findMany({
              where: {
                userId: { in: starters.map((row) => row.userId) },
                status: { in: ACTIVE_STATUSES },
                createdAt: { gt: new Date(this.clock() - START_WINDOW_MS) },
              },
              select: { userId: true, threadId: true },
              orderBy: { createdAt: "desc" },
              take: 200,
            }),
          )
        : [];
      const seen = new Set<string>();
      for (const conversation of [...watched, ...recent]) {
        const key = `${conversation.userId}:${conversation.threadId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await system(() => this.observeNow(conversation)).catch(() =>
          getLogger().warn("Live Activity reconciliation unavailable"),
        );
      }
      await this.deliverDue();
    } finally {
      this.ticking = false;
    }
  }

  start(intervalMs = 10_000) {
    if (!this.apns || this.timer) return;
    const tick = () => void this.tick().catch(() => getLogger().warn("Live Activity outbox unavailable"));
    tick();
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const entry of this.lines.values()) clearTimeout(entry.timer);
    this.lines.clear();
  }

  /** Claims due rows once across processes and sends them. */
  async deliverDue(limit = 50): Promise<number> {
    if (!this.apns || !(await this.available())) return 0;
    const rows = await system(
      () => this.db.$queryRaw<DeliveryRow[]>`UPDATE live_activity_deliveries SET
          "leaseUntil" = now() + interval '30 seconds', attempts = attempts + 1
        WHERE id IN (SELECT id FROM live_activity_deliveries
          WHERE "finishedAt" IS NULL AND "dueAt" <= now() AND "expiresAt" > now() AND attempts < ${MAX_ATTEMPTS}
            AND ("leaseUntil" IS NULL OR "leaseUntil" < now())
          ORDER BY "dueAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING id, "tokenId", "userId", "spaceId", "botId", "threadId", "runId", event, ciphertext, attempts`,
    );
    for (const row of rows)
      await system(() => this.deliver(row)).catch(() => getLogger().warn("Live Activity delivery unavailable"));
    return rows.length;
  }

  private async deliver(row: DeliveryRow) {
    const finish = () =>
      this.db.$executeRaw`UPDATE live_activity_deliveries SET "finishedAt" = now(), "leaseUntil" = NULL WHERE id = ${row.id}`;
    const [token] = await this.db.$queryRaw<TokenRow[]>`SELECT t.id, t."userId", t."sessionId", t.kind, t.ciphertext,
        t."botId", t."threadId", t."lastPhase", NULL::text AS "lastSentAtMs"
      FROM live_activity_tokens t JOIN "session" s ON s.id = t."sessionId" AND s."userId" = t."userId"
      WHERE t.id = ${row.tokenId} AND t."userId" = ${row.userId} AND t."expiresAt" > now()
        AND s."expiresAt" > (now() AT TIME ZONE 'UTC')`;
    if (!token) return finish();
    const settings = await this.settings(row.userId);
    const now = this.clock();
    // Paused or silenced notices pause the activity too; only its end still goes, so nothing
    // stale stays on the Lock Screen.
    if (row.event === "update" && !notificationAllowed(settings, row.botId, "help", now)) return finish();
    if (row.event === "start" && !(await this.startStillWanted(row))) return finish();
    // Like other new notices, a remote start waits while the person has the app in front of them.
    if (row.event === "start" && (await this.anyFocused(row.userId))) {
      await this.db.$executeRaw`UPDATE live_activity_deliveries SET "leaseUntil" = NULL, attempts = attempts - 1,
        "dueAt" = now() + interval '15 seconds' WHERE id = ${row.id}`;
      return;
    }
    const saved = JSON.parse(await this.encryption.load(row.ciphertext, `live-activity:${token.id}`)) as SealedPush;
    const privatePreview = !settings.previews;
    const state = turnActivityState({
      status: saved.status,
      line: saved.line,
      startedAt: new Date(saved.startedAt),
      ...(saved.question
        ? {
            askId: saved.question.askId,
            runId: saved.question.runId,
            actions: saved.question.actions,
            taskThread: saved.question.taskThread,
          }
        : {}),
      privatePreview,
    });
    if (!state) return finish();
    const name = !privatePreview && saved.botName?.trim() ? saved.botName : PRIVATE_NAME;
    const push = buildTurnActivityPush({
      event: row.event,
      state,
      bundleId: this.apns!.bundleId,
      now: new Date(saved.at),
      ...(row.event === "start"
        ? {
            attributes: { botId: row.botId, threadId: row.threadId, botName: name },
            alert: { title: name, body: privatePreview ? PRIVATE_START_BODY : state.line, sound: false },
          }
        : {}),
    });
    const activityToken = await this.encryption.load(token.ciphertext, `live-activity-token:${token.id}`);
    let outcome: "sent" | "forget" | "retry";
    try {
      outcome = await this.apns!.sender.send(activityToken, push);
    } catch {
      outcome = "retry";
    }
    if (outcome === "sent") {
      await this.db.$executeRaw`UPDATE live_activity_deliveries SET "finishedAt" = now(), "sentAt" = now(), "leaseUntil" = NULL WHERE id = ${row.id}`;
      // An ended activity takes no further pushes; its token goes with it.
      if (row.event === "end") await this.db.$executeRaw`DELETE FROM live_activity_tokens WHERE id = ${token.id}`;
      else await this.db.$executeRaw`UPDATE live_activity_tokens SET "lastSentAt" = now() WHERE id = ${token.id}`;
    } else if (outcome === "forget") {
      await this.db.$executeRaw`DELETE FROM live_activity_tokens WHERE id = ${token.id}`;
    } else if (row.attempts < MAX_ATTEMPTS) {
      const delay = RETRY_DELAYS_MS[Math.min(row.attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
      await this.db.$executeRaw`UPDATE live_activity_deliveries SET "leaseUntil" = NULL,
        "dueAt" = ${new Date(now + delay).toISOString()}::timestamptz WHERE id = ${row.id}`;
    } else {
      await finish();
    }
  }

  /** A remote start only while the turn still runs and no activity was registered meanwhile. */
  private async startStillWanted(row: DeliveryRow): Promise<boolean> {
    const run = (await this.db.run.findFirst({
      where: { id: row.runId, userId: row.userId, botId: row.botId, threadId: row.threadId },
      select: {
        id: true,
        spaceId: true,
        botId: true,
        threadId: true,
        status: true,
        trigger: true,
        routineId: true,
        createdAt: true,
        startedAt: true,
        bot: { select: { name: true, notifyOnFinish: true, archivedAt: true } },
        thread: { select: { groupId: true, memberUserId: true, taskBotId: true, taskKey: true } },
      },
    })) as ObservedRun | null;
    if (!run || run.thread.groupId || run.thread.memberUserId) return false;
    const phase = turnActivityPhase(run.status);
    if (!phase || terminal(phase)) return false;
    const registered = await this.db.$queryRaw<Array<{ id: string }>>`SELECT id FROM live_activity_tokens
      WHERE "userId" = ${row.userId} AND kind = 'activity' AND "threadId" = ${row.threadId}
        AND "lastPhase" IS DISTINCT FROM 'ended' AND "expiresAt" > now() LIMIT 1`;
    if (registered.length) return false;
    // Queued within the window; a held start keeps its claim until the row expires.
    return this.mayStart(run, row.userId, false);
  }

  private async anyFocused(userId: string) {
    const rows = await this.db.$queryRaw<Array<{ clientId: string }>>`SELECT p."clientId" FROM web_push_presence p
      JOIN "session" s ON s.id = p."sessionId" AND s."userId" = p."userId"
      WHERE p."userId" = ${userId} AND p."focusedUntil" > now() AND s."expiresAt" > (now() AT TIME ZONE 'UTC') LIMIT 1`;
    return rows.length > 0;
  }

  /** The account's notification settings, as the Web Push service stores them. */
  private async settings(userId: string): Promise<NotificationSettings> {
    const rows = await this.db.$queryRaw<Array<{ settings: unknown }>>`
      SELECT settings FROM web_push_settings WHERE "userId" = ${userId}`;
    return NotificationSettingsSchema.parse(rows[0]?.settings ?? {});
  }

  private async seal(value: string, recordId: string, userId: string) {
    return (
      await this.encryption.put(
        value,
        {
          operationId: "liveactivity",
          traceId: "liveactivity",
          userId,
          spaceId: "",
          signal: new AbortController().signal,
        },
        { recordId },
      )
    ).ciphertext;
  }
}

/**
 * The service when the build flag is on; undefined otherwise. Without a valid APNs key it still
 * exists but stays unavailable, so a misconfiguration never stops the API or worker.
 */
export function liveActivityServiceFromEnv(
  db: PrismaClient,
  encryptionKey: string,
  env: NodeJS.ProcessEnv,
): LiveActivityService | undefined {
  if (env.MYCELLIOS_APPLE_COMPANIONS !== "1") return undefined;
  let apns: { sender: LiveActivitySender; bundleId: string } | undefined;
  try {
    const config = apnsConfigFromEnv(env);
    if (config) apns = { sender: new ApnsLiveActivitySender(config), bundleId: config.bundleId };
  } catch (error) {
    // The message names the missing or invalid settings, never their values.
    getLogger().warn("Live Activity push is not configured", { reason: (error as Error).message });
  }
  return new LiveActivityService(db, encryptionKey, apns);
}
