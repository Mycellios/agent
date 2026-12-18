import { randomUUID } from "node:crypto";
import { OPEN_LOOPS_SOURCE, PENDING_REVIEW_SOURCE } from "@mycellios/core";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { asSystem, createDb, createThreadEvents, finalizeRun, provisionMessagingIdentity, runAsSystem, runAsTenant, sendUserMessage } from "@mycellios/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRunExecutor, reviewRunHasPriorWork } from "./executor.js";
import { ensureOpenLoopsRoutine, openLoopsStatus, queueManualOpenLoops } from "./open-loops.js";
import { ensurePendingReviewRoutine } from "./pending-review.js";
import { checkRoutineWatch, readForgottenReviewItems } from "./routine-watch.js";
import { createScheduleFromTool, MAX_ACTIVE_ROUTINES_PER_BOT } from "./schedule-tools.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Every writer of a Mico's routines takes the same locks in the same order (lockRoutineWriters): the
 * chat a new row points at, then the Mico's row. Against real PostgreSQL, as the worker and the API run
 * them (also as a role without superuser or BYPASSRLS): a publication in the main chat never deadlocks
 * with a lazy review, a lazy evening check or Run now; the per-Mico routine limit holds for every
 * creator; the evening check's status says when its name is taken; and a scheduled pending review that
 * ends quiet before any model turn gives its claim back. Run with the files one at a time (the waits
 * read pg_stat_activity).
 */
describePostgres("Routine writers (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];

  async function provision(): Promise<Identity> {
    const address = `routine-writers-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("routine writers fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    await system.user.update({ where: { id: identity.userId }, data: { timezone: "Europe/Madrid" } });
    return identity;
  }
  const tenant = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId });
  const scopeOf = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId, botId: who.botId });
  const deps = () => ({
    prisma: db.prisma,
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), close: vi.fn(async () => undefined) },
    events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) },
  });
  const fill = (who: Identity, count: number) => system.routine.createMany({ data: Array.from({ length: count }, (_, index) => ({
    spaceId: who.spaceId, botId: who.botId, userId: who.userId, threadId: who.threadId,
    name: `Routine ${index}`, prompt: "fixture", crons: ["0 9 * * *"], timezone: "Europe/Madrid", active: true,
  })) });
  const active = (who: Identity) => system.routine.count({ where: { botId: who.botId, active: true } });

  /** Waits until another session waits for a row lock (true), or gives up after about two seconds. */
  async function someoneWaits(): Promise<boolean> {
    for (let tries = 0; tries < 200; tries += 1) {
      const [row] = await system.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`;
      if ((row?.n ?? 0) > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
  }
  /** Whether the Mico's row can be locked right now from another session (nobody holds it). */
  const botFree = (botId: string) =>
    system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM bots WHERE id = ${botId} FOR UPDATE NOWAIT`;
      return true;
    }).catch(() => false);

  /** A running turn in the Mico's main chat, held by worker-1 under fence 1, with its attempt. */
  async function mainChatTurn(who: Identity) {
    const task = await system.task.create({ data: { ...scopeOf(who), threadId: who.threadId, prompt: "fixture", status: "running" } });
    const run = await system.run.create({ data: {
      ...scopeOf(who), threadId: who.threadId, taskId: task.id, trigger: "user", status: "running", startedAt: new Date(),
      leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 5 * MINUTE),
    } });
    const attempt = await system.attempt.create({ data: { runId: run.id, fence: 1, status: "running" } });
    return { run, attempt };
  }

  /**
   * Publishes a reply in the main chat; while publication holds that chat's lock (inside its own
   * transaction), `competing` starts and is let run until it waits for a lock. Returns whether the
   * Mico's row was free while it waited, the publication's result and the competitor's.
   */
  async function publishWhile<T>(who: Identity, competing: () => Promise<T>) {
    const { run, attempt } = await mainChatTurn(who);
    let started: Promise<T | { failed: string }> | undefined;
    let waited = false;
    let free: boolean | undefined;
    const published = await runAsTenant(tenant(who), () => finalizeRun(db.prisma, {
      spaceId: who.spaceId, threadId: who.threadId, botId: who.botId, runId: run.id, taskId: run.taskId, attemptId: attempt.id,
      leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Here is your answer." }],
      privateRun: {
        requireLiveLease: true,
        stillCurrent: async (_tx: Prisma.TransactionClient) => {
          if (!started) {
            started = competing().catch((error: unknown) => ({ failed: (error as { code?: string })?.code ?? String(error) }));
            waited = await someoneWaits();
            // The competitor waits for the chat this publication holds, without holding the Mico.
            free = await botFree(who.botId);
          }
          return true;
        },
      },
    }));
    return { published, waited, free, result: await started };
  }

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: identities.map((identity) => identity.spaceId) } } });
      await system.user.deleteMany({ where: { id: { in: identities.map((identity) => identity.userId) } } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("never deadlocks with a publication in the main chat: the lazy pending review waits for it (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      // Asked from a side conversation; the review routine itself runs in the main chat.
      const side = await system.thread.create({ data: { ...tenant(owner), taskBotId: owner.botId, taskKey: randomUUID(), projectKey: randomUUID() } });
      const outcome = await publishWhile(owner, () =>
        runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: side.id }, {})));
      expect(outcome).toMatchObject({ waited: true, free: true, result: "created" });
      expect(outcome.published).toBeTruthy();
      expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: PENDING_REVIEW_SOURCE, active: true } })).toBe(1);
    }
  });

  it("never deadlocks with a publication in the main chat: the lazy evening check waits for it (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      const outcome = await publishWhile(owner, () => runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {})));
      expect(outcome).toMatchObject({ waited: true, free: true, result: { ok: true } });
      expect(outcome.published).toBeTruthy();
      expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE, active: true } })).toBe(1);
    }
  });

  it("never deadlocks with a publication in the main chat: Run now of the evening check waits for it (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      expect(await runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}))).toEqual({ ok: true });
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Return the call", status: "open", notes: "", updatedAt: new Date(Date.now() - 5 * HOUR) } });
      const outcome = await publishWhile(owner, () =>
        runAsTenant(tenant(owner), () => queueManualOpenLoops(db.prisma, { scope: scopeOf(owner), threadId: owner.threadId, env: {} })));
      expect(outcome).toMatchObject({ waited: true, free: true, result: { ok: true, created: true } });
      expect(outcome.published).toBeTruthy();
    }
  });

  it("holds the per-Mico routine limit for every creator: an ordinary schedule_create racing the evening check's setup (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      await fill(owner, MAX_ACTIVE_ROUTINES_PER_BOT - 1);
      let evening: Promise<unknown> | undefined;
      let ordinary: { ok?: true; error?: string } | undefined;
      // The main chat is busy (a publication, say): the evening check's setup waits for it.
      await system.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${owner.threadId} FOR UPDATE`;
        evening = runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}));
        expect(await someoneWaits()).toBe(true);
        // Meanwhile an ordinary routine (its own conversation, no chat to wait for) is created.
        ordinary = await runAsTenant(tenant(owner), () => createScheduleFromTool(deps() as never, {
          ...scopeOf(owner), threadId: owner.threadId, name: "New schedule", prompt: "Check the work", schedule: { cron: "0 7 * * *" },
        })) as typeof ordinary;
      }, { timeout: 20_000 });
      expect(ordinary).toMatchObject({ ok: true });
      // The evening check counted after it, under the same Mico lock, and was refused.
      expect(await evening).toMatchObject({ ok: false, code: "failed" });
      expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    }
  });

  it("holds the per-Mico routine limit when every kind of creator races for the last slot (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      await fill(owner, MAX_ACTIVE_ROUTINES_PER_BOT - 1);
      const settle = (work: Promise<unknown>) => work.catch((error: unknown) => ({ failed: (error as { code?: string })?.code ?? String(error) }));
      const results = await Promise.all([
        settle(runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}))),
        settle(runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: owner.threadId }, {}))),
        settle(runAsTenant(tenant(owner), () => createScheduleFromTool(deps() as never, {
          ...scopeOf(owner), threadId: owner.threadId, name: "Own conversation", prompt: "Check the work", schedule: { cron: "0 7 * * *" },
        }))),
        settle(runAsTenant(tenant(owner), () => createScheduleFromTool(deps() as never, {
          ...scopeOf(owner), threadId: owner.threadId, runIn: "chat", name: "In the main chat", prompt: "Check the work", schedule: { cron: "0 8 * * *" },
        }))),
      ]);
      expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
      expect(await system.routine.count({ where: { botId: owner.botId } })).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
      // Every refusal is an answer, never a database error.
      expect(results.filter((result) => typeof result === "object" && result !== null && "failed" in result)).toEqual([]);
    }
  });

  it("says the evening check cannot be made while another routine has its name, as creation does", async () => {
    const owner = await provision();
    const own = await system.routine.create({ data: {
      ...scopeOf(owner), threadId: null, name: "open loops", prompt: "the person's own routine", crons: ["0 9 * * *"], timezone: "Europe/Madrid", active: true,
    } });
    expect(await runAsTenant(tenant(owner), () => openLoopsStatus(db.prisma, scopeOf(owner), {}))).toMatchObject({ enabled: true, pausedReason: "name_taken", routineId: null });
    expect(await runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}))).toMatchObject({ ok: false, code: "failed" });
    // Paused (or renamed), the name is free again and the check is made.
    await system.routine.update({ where: { id: own.id }, data: { active: false } });
    expect(await runAsTenant(tenant(owner), () => openLoopsStatus(db.prisma, scopeOf(owner), {}))).toMatchObject({ enabled: true, pausedReason: null });
    expect(await runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}))).toEqual({ ok: true });
  });

  it("gives back a scheduled pending review's claim when its run ends quiet before the model, keeping the review before it", async () => {
    vi.stubEnv("MYCELLIOS_PENDING_REVIEW", "true");
    const owner = await provision();
    const jobs = deps().jobs;
    const worker = createRunExecutor({
      prisma: db.prisma, jobs, events: createThreadEvents(db.prisma), secrets: [], sandbox: {},
      runtime: { describe: () => ({ capabilities: { scripted: false } }), run() { throw new Error("No model call is expected"); } },
    } as never);
    expect(await runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: owner.threadId }, {}))).toBe("created");
    const routine = await system.routine.findFirstOrThrow({ where: { botId: owner.botId, createdByTokenName: PENDING_REVIEW_SOURCE } });
    const earlier = new Date(Date.now() - 2 * DAY).toISOString();
    const item = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Send the invoice", status: "open", notes: "", updatedAt: new Date(Date.now() - 5 * HOUR) } });
    const scheduledAt = new Date(Date.now() - 1_000);
    await system.routine.update({ where: { id: routine.id }, data: {
      nextRunAt: scheduledAt,
      watchState: { checkedAt: earlier, outcome: "unchanged", fingerprint: "pending:none", detail: null, entries: { lastReview: earlier } },
    } });
    await runAsTenant(tenant(owner), () => worker.wakeRoutine(routine.id, scheduledAt.toISOString()));
    const queued = await system.run.findFirstOrThrow({ where: { routineId: routine.id } });
    const claimed = await system.routine.findUniqueOrThrow({ where: { id: routine.id } });
    expect((claimed.watchState as { entries: Record<string, string> }).entries).toEqual({ lastReview: queued.createdAt.toISOString(), previousReview: earlier });
    // The last forgotten item is finished before the run starts: it ends quiet, no model call.
    await system.scratchpadItem.update({ where: { id: item.id }, data: { status: "done" } });
    await runAsTenant(tenant(owner), () => worker.continueRun(queued.id, "review-worker"));
    expect(await system.run.findUniqueOrThrow({ where: { id: queued.id }, select: { status: true, quiet: true } })).toEqual({ status: "completed", quiet: true });
    const after = await system.routine.findUniqueOrThrow({ where: { id: routine.id } });
    expect(after.active).toBe(true);
    expect(after.watchState).toMatchObject({ fingerprint: "pending:none", entries: { lastReview: earlier } });
    // Something is forgotten again: the next check runs the review instead of holding it off.
    await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Book the flight", status: "open", notes: "", updatedAt: new Date(Date.now() - 5 * HOUR) } });
    const next = after.nextRunAt!;
    expect(await runAsTenant(tenant(owner), () => readForgottenReviewItems(db.prisma, scopeOf(owner), next))).toHaveLength(1);
    expect((await runAsTenant(tenant(owner), () => checkRoutineWatch(deps() as never, after as never, next))).changed).toBe(true);
  });

  it.each(["lost", "error"] as const)("keeps a scheduled pending review's claim while its quiet end has not committed (%s), and gives it back once it has", async (failure) => {
    vi.stubEnv("MYCELLIOS_PENDING_REVIEW", "true");
    const owner = await provision();
    const events = createThreadEvents(db.prisma);
    let failNext = true;
    const worker = createRunExecutor({
      prisma: db.prisma, jobs: deps().jobs, secrets: [], sandbox: {},
      events: {
        ...events,
        // The first quiet end never commits: its lease was lost, or the worker stopped before commit.
        finalizeRun: (input: Parameters<typeof events.finalizeRun>[0]) => {
          if (!failNext) return events.finalizeRun(input);
          failNext = false;
          return failure === "lost" ? Promise.resolve(null) : Promise.reject(new Error("interrupted before commit"));
        },
      },
      runtime: { describe: () => ({ capabilities: { scripted: false } }), run() { throw new Error("No model call is expected"); } },
    } as never);
    expect(await runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: owner.threadId }, {}))).toBe("created");
    const routine = await system.routine.findFirstOrThrow({ where: { botId: owner.botId, createdByTokenName: PENDING_REVIEW_SOURCE } });
    const earlier = new Date(Date.now() - 2 * DAY).toISOString();
    const item = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Send the invoice", status: "open", notes: "", updatedAt: new Date(Date.now() - 5 * HOUR) } });
    const scheduledAt = new Date(Date.now() - 1_000);
    await system.routine.update({ where: { id: routine.id }, data: {
      nextRunAt: scheduledAt,
      watchState: { checkedAt: earlier, outcome: "unchanged", fingerprint: "pending:none", detail: null, entries: { lastReview: earlier } },
    } });
    await runAsTenant(tenant(owner), () => worker.wakeRoutine(routine.id, scheduledAt.toISOString()));
    const queued = await system.run.findFirstOrThrow({ where: { routineId: routine.id } });
    const claim = (await system.routine.findUniqueOrThrow({ where: { id: routine.id } })).watchState;
    expect(claim).toMatchObject({ entries: { lastReview: queued.createdAt.toISOString(), previousReview: earlier } });
    // Nothing is forgotten by the time it starts: it ends quiet, but that end does not commit.
    await system.scratchpadItem.update({ where: { id: item.id }, data: { status: "done" } });
    const attempt = runAsTenant(tenant(owner), () => worker.continueRun(queued.id, "review-worker"));
    if (failure === "error") await expect(attempt).rejects.toThrow("interrupted before commit");
    else await attempt;
    expect(await system.run.findUniqueOrThrow({ where: { id: queued.id }, select: { status: true } })).toEqual({ status: "running" });
    // The claim is still held: the run will be recovered, and the next scheduled review stays held off
    // (something forgotten again, 12 hours later, admits no second review).
    const held = await system.routine.findUniqueOrThrow({ where: { id: routine.id } });
    expect(held.watchState).toEqual(claim);
    await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Book the flight", status: "open", notes: "", updatedAt: new Date(Date.now() - 2 * DAY) } });
    const later = new Date(queued.createdAt.getTime() + 12 * HOUR);
    expect((await runAsTenant(tenant(owner), () => checkRoutineWatch(deps() as never, held as never, later))).changed).toBe(false);
    // Recovered with nothing forgotten (its lease expired and another attempt claims it): it ends quiet,
    // that end commits, and only then is the claim given back.
    await system.scratchpadItem.updateMany({ where: { botId: owner.botId }, data: { status: "done" } });
    await system.run.update({ where: { id: queued.id }, data: { leaseExpiresAt: new Date(Date.now() - 1_000) } });
    await runAsTenant(tenant(owner), () => worker.continueRun(queued.id, "review-worker"));
    expect(await system.run.findUniqueOrThrow({ where: { id: queued.id }, select: { status: true, quiet: true } })).toEqual({ status: "completed", quiet: true });
    expect((await system.routine.findUniqueOrThrow({ where: { id: routine.id } })).watchState).toMatchObject({ fingerprint: "pending:none", entries: { lastReview: earlier } });
  });

  it("counts only a pending review's own work as prior work: an owner message queued behind it never does", async () => {
    vi.stubEnv("MYCELLIOS_PENDING_REVIEW", "true");
    const owner = await provision();
    const events = createThreadEvents(db.prisma);
    const worker = createRunExecutor({
      prisma: db.prisma, jobs: deps().jobs, events, secrets: [], sandbox: {},
      runtime: { describe: () => ({ capabilities: { scripted: false } }), run() { throw new Error("No model call is expected"); } },
    } as never);
    expect(await runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: owner.threadId }, {}))).toBe("created");
    const routine = await system.routine.findFirstOrThrow({ where: { botId: owner.botId, createdByTokenName: PENDING_REVIEW_SOURCE } });
    /** A run of the review whose earlier attempt stamped its start and never reached its turn. */
    const startedReview = async () => {
      const task = await system.task.create({ data: { ...scopeOf(owner), threadId: owner.threadId, prompt: "fixture", status: "queued" } });
      return system.run.create({ data: {
        ...scopeOf(owner), threadId: owner.threadId, taskId: task.id, trigger: "routine", routineId: routine.id,
        status: "queued", startedAt: new Date(Date.now() - MINUTE), retryOfRunId: null,
      } });
    };
    const worked = (run: { id: string; startedAt: Date | null }) => runAsTenant(tenant(owner), () => reviewRunHasPriorWork(db.prisma, run, false));

    const run = await startedReview();
    // The person writes meanwhile: the message queues behind the busy review, recorded under its id.
    const reply = await runAsTenant(tenant(owner), () => sendUserMessage(db.prisma, {
      spaceId: owner.spaceId, threadId: owner.threadId, botId: owner.botId, userId: owner.userId,
      trigger: "follow_up", prompt: "another topic", blocks: [{ kind: "text", text: "another topic" }],
    }));
    expect(reply.runId).toBe(run.id);
    expect(await system.event.findMany({ where: { runId: run.id }, select: { type: true } })).toEqual([{ type: "thread.message.created" }]);
    expect(await worked(run)).toBe(false);
    // With nothing forgotten it ends quiet, with no model call, as if the person had not written.
    await runAsTenant(tenant(owner), () => worker.continueRun(run.id, "review-worker"));
    expect(await system.run.findUniqueOrThrow({ where: { id: run.id }, select: { status: true, quiet: true } })).toEqual({ status: "completed", quiet: true });

    // Its own turn counts: a tool call, a message of its own.
    for (const own of [
      { type: "agent.tool.called" as const, payload: { name: "scratchpad_list", executionId: "call-1", label: "Reading the list" } },
      { type: "thread.message.created" as const, payload: { messageId: randomUUID(), role: "bot", blocks: [{ kind: "text", text: "Done." }] } },
    ]) {
      const ownRun = await startedReview();
      await runAsTenant(tenant(owner), () => events.append({ spaceId: owner.spaceId, threadId: owner.threadId, botId: owner.botId, runId: ownRun.id, ...own } as never));
      expect(await worked(ownRun)).toBe(true);
      await system.run.update({ where: { id: ownRun.id }, data: { status: "cancelled" } });
    }
  });
});
