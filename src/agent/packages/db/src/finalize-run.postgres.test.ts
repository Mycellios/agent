import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "./client.js";
import { createDb } from "./client.js";
import { finalizeRun } from "./events.js";
import { createThreadMessage } from "./messages.js";
import { provisionMessagingIdentity } from "./messaging.js";
import { asSystem, runAsSystem, runAsTenant } from "./row-security.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe.sequential : describe.skip;

// Longer than Prisma's default five-second interactive transaction.
const THREAD_LOCK_HOLD_MS = 6_000;

describePostgres("finalizing a run (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let provisioned = false;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
  const address = `+1555${Math.floor(Math.random() * 9_000_000 + 1_000_000)}`;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    ({ userId, spaceId, botId, threadId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(
        prisma,
        { provider: "sendblue", address },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ),
    ));
    provisioned = true;
  });

  afterAll(async () => {
    try {
      if (prisma && provisioned) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await close?.();
    }
  });

  it(
    "completes a run that waited behind a long thread read, steering included",
    async () => {
      const task = await system.task.create({
        data: { spaceId, botId, threadId, userId, prompt: "update the routine", status: "running" },
      });
      const run = await system.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          taskId: task.id,
          userId,
          status: "running",
          trigger: "user",
          startedAt: new Date(),
          leaseOwner: "worker-1",
          leaseFence: 1,
        },
      });
      const attempt = await system.attempt.create({
        data: { runId: run.id, fence: 1, status: "running" },
      });
      const steering = await createThreadMessage(system, {
        threadId,
        role: "user",
        blocks: [{ kind: "text", text: `also this ${randomUUID()}` }],
      });
      await system.steeringMessage.create({
        data: { messageId: steering.id, botId, userId, runId: run.id },
      });

      // A thread snapshot reads under a share lock; finalizing waits for it.
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const reader = system.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR SHARE`;
          locked();
          await new Promise((resolve) => setTimeout(resolve, THREAD_LOCK_HOLD_MS));
        },
        { timeout: THREAD_LOCK_HOLD_MS * 3 },
      );
      await lockTaken;

      const finalized = runAsTenant({ spaceId, userId }, () =>
        finalizeRun(prisma, {
          spaceId,
          threadId,
          botId,
          runId: run.id,
          taskId: task.id,
          attemptId: attempt.id,
          leaseOwner: "worker-1",
          leaseFence: 1,
          outcome: "completed",
          blocks: [{ kind: "text", text: "Updated." }],
        }),
      );

      await expect(finalized).resolves.toEqual({ continuationRunId: expect.any(String) });
      await reader;
      expect(await system.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: "completed",
        error: null,
      });
    },
    THREAD_LOCK_HOLD_MS * 4,
  );

  /** A running run held by worker-1 under fence 1, with its attempt, and a lease expiring at `leaseExpiresAt`. */
  async function runningRun(leaseExpiresAt: Date) {
    const task = await system.task.create({ data: { spaceId, botId, threadId, userId, prompt: "evening check", status: "running" } });
    const run = await system.run.create({
      data: { spaceId, botId, threadId, taskId: task.id, userId, status: "running", trigger: "routine", startedAt: new Date(), leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt },
    });
    const attempt = await system.attempt.create({ data: { runId: run.id, fence: 1, status: "running" } });
    return { task, run, attempt };
  }
  /**
   * Holds the run's row for `ms` from another transaction, which also sets its lease to expire
   * `leaseMs` after the lock was taken (committed with it); resolves with that instant once held.
   */
  async function holdRunRow(runId: string, ms: number, leaseMs: number) {
    let locked!: (leaseAt: number) => void;
    const taken = new Promise<number>((resolve) => { locked = resolve; });
    const holder = system.$transaction(async (tx) => {
      const leaseAt = Date.now() + leaseMs;
      await tx.$executeRaw`UPDATE runs SET "leaseExpiresAt" = ${new Date(leaseAt)} WHERE id = ${runId}`;
      locked(leaseAt);
      await new Promise((resolve) => setTimeout(resolve, ms));
    }, { timeout: ms * 5 });
    return { holder, leaseAt: await taken };
  }
  const replies = (runId: string, _text: string) => system.message.count({ where: { threadId, role: "bot", runId } });

  it("never finalizes a private run whose lease expired while it waited for the run's row, and leaves other runs as before", async () => {
    for (let round = 0; round < 3; round += 1) {
      const { task, run, attempt } = await runningRun(new Date(Date.now() + 60_000));
      const { holder, leaseAt } = await holdRunRow(run.id, 950, 650);
      let called = 0;
      const text = `Private ${randomUUID()}`;
      const result = await runAsTenant({ spaceId, userId }, () => finalizeRun(prisma, {
        spaceId, threadId, botId, runId: run.id, taskId: task.id, attemptId: attempt.id, leaseOwner: "worker-1", leaseFence: 1,
        outcome: "completed", blocks: [{ kind: "text", text }],
        privateRun: { requireLiveLease: true, stillCurrent: async () => true, afterPublish: async () => { called += 1; return true; } },
      }));
      await holder;
      expect(Date.now()).toBeGreaterThan(leaseAt);
      expect(result).toBe(false);
      expect(called).toBe(0);
      expect(await replies(run.id, text)).toBe(0);
      expect((await system.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("running");
    }
    // A run without the private contract finalizes after the same wait, as before.
    const { task, run, attempt } = await runningRun(new Date(Date.now() + 60_000));
    const { holder } = await holdRunRow(run.id, 950, 650);
    const text = `Ordinary ${randomUUID()}`;
    const result = await runAsTenant({ spaceId, userId }, () => finalizeRun(prisma, {
      spaceId, threadId, botId, runId: run.id, taskId: task.id, attemptId: attempt.id, leaseOwner: "worker-1", leaseFence: 1,
      outcome: "completed", blocks: [{ kind: "text", text }],
    }));
    await holder;
    expect(result).not.toBe(false);
    expect(await replies(run.id, text)).toBe(1);
  });

  it("gives the private publication the terminal write's instant, and withholds everything when it cannot write all it must", async () => {
    const live = await runningRun(new Date(Date.now() + 60_000));
    let instant: Date | undefined;
    const text = `Delivered ${randomUUID()}`;
    expect(await runAsTenant({ spaceId, userId }, () => finalizeRun(prisma, {
      spaceId, threadId, botId, runId: live.run.id, taskId: live.task.id, attemptId: live.attempt.id, leaseOwner: "worker-1", leaseFence: 1,
      outcome: "completed", blocks: [{ kind: "text", text }],
      privateRun: { requireLiveLease: true, afterPublish: async (_tx, now) => { instant = now; return true; } },
    }))).not.toBe(false);
    expect(await replies(live.run.id, text)).toBe(1);
    expect((await system.run.findUniqueOrThrow({ where: { id: live.run.id } })).completedAt).toEqual(instant);

    const refused = await runningRun(new Date(Date.now() + 60_000));
    const withheldText = `Withheld ${randomUUID()}`;
    expect(await runAsTenant({ spaceId, userId }, () => finalizeRun(prisma, {
      spaceId, threadId, botId, runId: refused.run.id, taskId: refused.task.id, attemptId: refused.attempt.id, leaseOwner: "worker-1", leaseFence: 1,
      outcome: "completed", blocks: [{ kind: "text", text: withheldText }],
      privateRun: { requireLiveLease: true, afterPublish: async () => false },
    }))).toMatchObject({ withheld: true });
    expect(await replies(refused.run.id, withheldText)).toBe(0);
    expect(await system.run.findUniqueOrThrow({ where: { id: refused.run.id } })).toMatchObject({ status: "completed", quiet: true });
  });
});
