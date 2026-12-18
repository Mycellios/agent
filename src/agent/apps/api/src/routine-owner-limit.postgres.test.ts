import { randomUUID } from "node:crypto";
import { ensureOpenLoopsRoutine, MAX_ACTIVE_ROUTINES_PER_BOT, OWNER_ROUTINE_LIMIT_MESSAGE } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { OPEN_LOOPS_SOURCE } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };

/**
 * The owner's Create in the app takes the same routine-writer locks and limit as every other creator
 * (the chat the row points at, then the Mico's row, then its routine rows): against real PostgreSQL,
 * as the API runs it (also as a role without superuser or BYPASSRLS), it never makes a Mico's 51st
 * active routine after the automatic evening check took the last slot, alone or at the same moment.
 */
describePostgres("Owner routine creation within the limit (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];

  async function provision(): Promise<Identity> {
    const address = `routine-owner-limit-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("routine owner limit fixture", () =>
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
  const client = (who: Identity) => createRouterClient(
    createRouter({ ...deps(), env: { sandboxProvider: "fake" }, dataDir: "/tmp/mycellios-routine-owner-limit-test" } as unknown as RouterDeps),
    { context: { actor: { spaceId: who.spaceId, userId: who.userId, email: "owner@mycellios.test" } as Actor } as never },
  );
  const fill = (who: Identity, count: number) => system.routine.createMany({ data: Array.from({ length: count }, (_, index) => ({
    spaceId: who.spaceId, botId: who.botId, userId: who.userId, threadId: who.threadId,
    name: `Routine ${index}`, prompt: "fixture", crons: ["0 9 * * *"], timezone: "Europe/Madrid", active: true,
  })) });
  const active = (who: Identity) => system.routine.count({ where: { botId: who.botId, active: true } });
  const create = (who: Identity, extra: { active: boolean; runIn?: "chat" | "thread" }) => runAsTenant(tenant(who), () =>
    client(who).routines.create({ botId: who.botId, name: `Owner routine ${randomUUID()}`, prompt: "Check the work", crons: ["0 7 * * *"], timezone: "Europe/Madrid", ...extra }));
  const evening = (who: Identity) => runAsTenant(tenant(who), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(who), {}));
  const settle = (work: Promise<unknown>) => work.catch((error: unknown) => ({ failed: (error as { code?: string })?.code ?? String(error), message: (error as Error).message }));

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

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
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

  it("refuses the owner's active routine once the automatic evening check took the last slot, and still makes a paused one", async () => {
    const owner = await provision();
    await fill(owner, MAX_ACTIVE_ROUTINES_PER_BOT - 1);
    expect(await evening(owner)).toEqual({ ok: true });
    expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    for (const runIn of ["thread", "chat"] as const) {
      await expect(create(owner, { active: true, runIn })).rejects.toMatchObject({ code: "BAD_REQUEST", message: OWNER_ROUTINE_LIMIT_MESSAGE });
    }
    expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    // A paused routine takes no slot.
    await expect(create(owner, { active: false })).resolves.toMatchObject({ active: false });
    expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    // Below the limit the owner creates as before.
    const other = await provision();
    await expect(create(other, { active: true })).resolves.toMatchObject({ active: true });
    expect(await active(other)).toBe(1);
  });

  it("holds the limit when the owner's Create and the evening check's setup race for the last slot (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      await fill(owner, MAX_ACTIVE_ROUTINES_PER_BOT - 1);
      const results = await Promise.all([settle(evening(owner)), settle(create(owner, { active: true, runIn: round % 2 ? "chat" : "thread" }))]);
      expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
      // Exactly one took the slot; the other got an answer, never a database error.
      const refusals = results.filter((result) =>
        (typeof result === "object" && result !== null && "failed" in result && (result as { failed: string }).failed === "BAD_REQUEST") ||
        (typeof result === "object" && result !== null && "ok" in result && (result as { ok: boolean }).ok === false));
      expect(refusals).toHaveLength(1);
    }
  });

  it("takes the routine-writer locks in order: while the main chat is held, the owner's Create there waits, and the one that counts last is refused", async () => {
    const owner = await provision();
    await fill(owner, MAX_ACTIVE_ROUTINES_PER_BOT - 1);
    let waiting: Promise<unknown> | undefined;
    let evenings: unknown;
    await system.$transaction(async (tx) => {
      // A publication in the main chat holds it: the owner's Create in the main chat waits for it.
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${owner.threadId} FOR UPDATE`;
      waiting = settle(create(owner, { active: true, runIn: "chat" }));
      expect(await someoneWaits()).toBe(true);
      // Meanwhile nothing else is held by it: the Mico's row is free, so the evening check's setup
      // (which also points at the main chat) queues behind the same chat lock rather than deadlocking.
      expect(await system.$transaction(async (check) => {
        await check.$queryRaw`SELECT id FROM bots WHERE id = ${owner.botId} FOR UPDATE NOWAIT`;
        return true;
      }).catch(() => false)).toBe(true);
    }, { timeout: 20_000 });
    evenings = await evening(owner);
    expect(await waiting).toMatchObject({ active: true });
    expect(evenings).toMatchObject({ ok: false, code: "failed" });
    expect(await active(owner)).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } })).toBe(0);
  });
});
