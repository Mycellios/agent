import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { createDb, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pollT3CodeWatch, T3_CODE_WATCH_INTERVAL_MS, watchT3CodeThread } from "./t3-code-watch.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe.sequential : describe.skip;

describePostgres("T3 Code finish notices (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let db: ReturnType<typeof createDb>;
  const users: string[] = [];
  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
  });
  afterAll(async () => {
    if (!db) return;
    await runAsSystem("test cleanup", async () => {
      await prisma.t3CodeWatch.deleteMany({ where: { userId: { in: users } } });
      await prisma.organization.deleteMany({ where: { id: { in: users } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  async function owner() {
    const id = randomUUID();
    users.push(id);
    const { bot, thread } = await runAsSystem("test fixture", async () => {
      await prisma.user.create({
        data: { id, name: "T3 test", email: `${id}@example.test`, emailVerified: true },
      });
      await prisma.organization.create({
        data: { id, name: "T3 test", slug: id, createdAt: new Date() },
      });
      await prisma.space.create({
        data: { id, organizationId: id, name: "T3 test", isDefault: true },
      });
      await prisma.member.create({
        data: { id, organizationId: id, userId: id, role: "owner", createdAt: new Date() },
      });
      const computer = await prisma.computer.create({
        data: { id, spaceId: id, userId: id, scopeKey: id, homeKey: id, kind: "desktop" },
      });
      const bot = await prisma.bot.create({
        data: {
          spaceId: id,
          userId: id,
          name: "T3 test",
          color: "test-color",
          computerId: computer.id,
        },
      });
      const thread = await prisma.thread.create({
        data: { spaceId: id, userId: id, botId: bot.id },
      });
      return { bot, thread };
    });
    return { id, bot, thread, tenant: { spaceId: id, userId: id } };
  }

  it("keeps one watch per conversation and thread, private to its owner, and wakes the Mico once", async () => {
    const a = await owner();
    const b = await owner();
    const jobs = { enqueue: vi.fn(async () => undefined) } as unknown as JobPublisher;
    const t3Code = vi.fn(async () => ({
      ok: true,
      thread: { status: "completed", runId: "run:2" },
    }));
    const deps = { prisma, jobs, sandbox: { t3Code } };
    const scope = {
      spaceId: a.id,
      userId: a.id,
      botId: a.bot.id,
      threadId: a.thread.id,
      t3ThreadId: "mcp:launch:abc",
    };
    const start = new Date();
    const first = await runAsTenant(a.tenant, () =>
      watchT3CodeThread(deps, { ...scope, t3RunId: "run:1" }, start),
    );
    const again = await runAsTenant(a.tenant, () =>
      watchT3CodeThread(deps, { ...scope, t3RunId: "run:2" }, start),
    );
    expect(again).toMatchObject({ id: first.id, t3RunId: "run:2", version: 1 });
    // Another account cannot see it.
    expect(
      await runAsTenant(b.tenant, () => prisma.t3CodeWatch.count({ where: { id: first.id } })),
    ).toBe(0);

    const later = new Date(start.getTime() + T3_CODE_WATCH_INTERVAL_MS);
    await runAsTenant(a.tenant, () => pollT3CodeWatch(deps, { watchId: first.id }, later));
    await runAsTenant(a.tenant, () => pollT3CodeWatch(deps, { watchId: first.id }, later));
    const [watch, runs] = await runAsTenant(a.tenant, () =>
      Promise.all([
        prisma.t3CodeWatch.findUniqueOrThrow({ where: { id: first.id } }),
        prisma.run.findMany({
          where: { threadId: a.thread.id, trigger: "t3_code" },
          include: { task: true },
        }),
      ]),
    );
    expect(watch).toMatchObject({ status: "settled", nextPollAt: null, leaseToken: null });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "queued", userId: a.id, botId: a.bot.id });
    expect(runs[0]?.task?.prompt).toContain("mcp:launch:abc finished");
    expect(t3Code).toHaveBeenCalledTimes(1);
  });
});
