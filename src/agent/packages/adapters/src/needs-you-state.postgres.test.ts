import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, createDb, drainUnscopedDatabaseAccess, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NeedsYouItemNotFoundError, needsYouView, updateNeedsYouItem } from "./needs-you-state.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };

/**
 * What the person told the "Needs you" list, against real PostgreSQL and the table's tenant policy:
 * done hides only that occurrence, feedback never hides questions, two Not useful hold back a
 * Mico's forgotten items and raise anyway brings them back, another owner can neither change nor
 * read the rows, repeats change nothing and a deleted Mico takes its rows along.
 */
describePostgres("Needs you choices (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const HOUR = 60 * 60_000;

  async function provision(): Promise<Identity> {
    const address = `needs-you-state-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("needs-you-state fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    return identity;
  }

  const scopeOf = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId });
  const view = (who: Identity) => runAsTenant(scopeOf(who), () => needsYouView(db.prisma, scopeOf(who), now));
  const update = (who: Identity, key: string, since: string, action: "done" | "useful" | "not_useful" | "raise_anyway") =>
    runAsTenant(scopeOf(who), () => updateNeedsYouItem(db.prisma, scopeOf(who), { key, since, action }, now));
  /** True when this connection's role ignores row security (superuser, BYPASSRLS or table owner). */
  async function bypassesRowSecurity(): Promise<boolean> {
    const [row] = await system.$queryRaw<Array<{ bypass: boolean }>>`
      SELECT (r.rolsuper OR r.rolbypassrls OR c.relowner = r.oid) AS bypass
      FROM pg_roles r, pg_class c WHERE r.rolname = current_user AND c.relname = 'needs_you_item_states'`;
    return row?.bypass === true;
  }

  async function waiting(who: Identity, updatedAt: Date) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId: who.threadId, taskId: task.id,
      trigger: "user", status: "waiting_input", updatedAt } });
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

  it("hides a done item, keeps rated questions, holds back and raises anyway, and is idempotent", async () => {
    const owner = await provision();
    const first = await waiting(owner, ago(2 * HOUR));
    const second = await waiting(owner, ago(HOUR));
    const pad = await system.scratchpadItem.create({ data: { spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, title: "Call the bank",
      status: "open", updatedAt: ago(48 * HOUR) } });

    const initial = await view(owner);
    const key = (prefix: string) => initial.items.find((item) => item.key.startsWith(prefix))!;
    expect(initial.items.map((item) => item.kind).sort()).toEqual(["forgotten", "question", "question"]);

    // Feedback on questions never hides them, however often.
    for (const run of [first, second]) {
      const item = initial.items.find((entry) => entry.key === `run:${run.id}`)!;
      expect(await update(owner, item.key, item.since, "not_useful")).toEqual({ changed: true });
    }
    const rated = await view(owner);
    expect(rated.items.filter((item) => item.kind === "question").map((item) => item.feedback)).toEqual(["not_useful", "not_useful"]);
    expect(rated.held).toEqual([]);

    // Done hides that question; a repeat changes nothing and writes no second row.
    const done = rated.items.find((item) => item.key === `run:${first.id}`)!;
    expect(await update(owner, done.key, done.since, "done")).toEqual({ changed: true });
    expect(await update(owner, done.key, done.since, "done")).toEqual({ changed: false });
    expect(await system.needsYouItemState.count({ where: { userId: owner.userId, itemKey: done.key } })).toBe(1);
    expect((await view(owner)).items.map((item) => item.key)).not.toContain(done.key);

    // Two Not useful on two occurrences of the Mico's forgotten items hold that kind back.
    const forgotten = key("forgotten:");
    expect(await update(owner, forgotten.key, forgotten.since, "not_useful")).toEqual({ changed: true });
    expect((await view(owner)).held).toEqual([]);
    await system.scratchpadItem.update({ where: { id: pad.id }, data: { updatedAt: ago(36 * HOUR) } });
    const again = (await view(owner)).items.find((item) => item.kind === "forgotten")!;
    expect(again.since).not.toBe(forgotten.since);
    expect(await update(owner, again.key, again.since, "not_useful")).toEqual({ changed: true });
    const held = await view(owner);
    expect(held.held.map((item) => item.key)).toEqual([again.key]);
    expect(held.items.map((item) => item.kind)).toEqual(["question"]);

    // Raise anyway brings it back; it is refused for an item that is not held.
    expect(await update(owner, again.key, again.since, "raise_anyway")).toEqual({ changed: true });
    const raised = await view(owner);
    expect(raised.held).toEqual([]);
    expect(raised.items.map((item) => item.kind)).toEqual(["question", "forgotten"]);
    const question = raised.items.find((item) => item.kind === "question")!;
    await expect(update(owner, question.key, question.since, "raise_anyway")).rejects.toMatchObject({ name: "NeedsYouNotHeldError" });
  });

  it("never lets another owner change or read the rows, and the policy confines the application role", async () => {
    const owner = await provision();
    const other = await provision();
    await waiting(owner, ago(HOUR));
    const [item] = (await view(owner)).items;
    expect(await update(owner, item!.key, item!.since, "done")).toEqual({ changed: true });

    await expect(update(other, item!.key, item!.since, "done")).rejects.toBeInstanceOf(NeedsYouItemNotFoundError);
    expect(await system.needsYouItemState.count({ where: { userId: other.userId } })).toBe(0);

    if (await bypassesRowSecurity()) return;
    // As the application role, the policy alone keeps another owner's rows out of reach.
    const seen = await runAsTenant(scopeOf(other), () => db.prisma.needsYouItemState.findMany({ where: { userId: owner.userId } }));
    expect(seen).toEqual([]);
    const changed = await runAsTenant(scopeOf(other), () => db.prisma.needsYouItemState.updateMany({ where: { userId: owner.userId }, data: { state: null, stateAt: null } }));
    expect(changed.count).toBe(0);
    await expect(runAsTenant(scopeOf(other), () => db.prisma.needsYouItemState.create({ data: {
      spaceId: owner.spaceId, userId: owner.userId, botId: owner.botId, itemKey: "run:forged", itemSince: now, kind: "question", state: "done", stateAt: now,
    } }))).rejects.toThrow(/row-level security|violates/i);
    // Without any context nothing is visible (the call site report this leaves is expected here).
    expect(await db.prisma.needsYouItemState.findMany({ where: { userId: owner.userId } })).toEqual([]);
    drainUnscopedDatabaseAccess();
    expect(await system.needsYouItemState.findFirst({ where: { userId: owner.userId } })).toMatchObject({ state: "done" });
  });

  it("removes a Mico's rows with the Mico", async () => {
    const owner = await provision();
    const bot = await system.bot.create({ data: { userId: owner.userId, spaceId: owner.spaceId, name: "Temporary", color: "ink" } });
    await system.scratchpadItem.create({ data: { spaceId: owner.spaceId, botId: bot.id, userId: owner.userId, title: "Old", status: "open", updatedAt: ago(48 * HOUR) } });
    const item = (await view(owner)).items.find((entry) => entry.botId === bot.id)!;
    expect(await update(owner, item.key, item.since, "useful")).toEqual({ changed: true });
    expect(await system.needsYouItemState.count({ where: { botId: bot.id } })).toBe(1);
    await system.scratchpadItem.deleteMany({ where: { botId: bot.id } });
    await system.bot.delete({ where: { id: bot.id } });
    expect(await system.needsYouItemState.count({ where: { botId: bot.id } })).toBe(0);
  });
});
