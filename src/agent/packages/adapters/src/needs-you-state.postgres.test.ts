import { randomBytes, randomUUID } from "node:crypto";
import type { NeedsYouAction, NeedsYouItem } from "@mycellios/contracts";
import { NEEDS_YOU_STATE_MAX, NEEDS_YOU_STATE_RETENTION_MS, needsYouItemFamily } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import {
  asSystem, createDb, drainUnscopedDatabaseAccess, LocalKeyProvider, masterKeysFromEnv, provisionMessagingIdentity, runAsSystem, runAsTenant,
} from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectNeedsYou } from "./needs-you.js";
import { NeedsYouItemNotFoundError, NeedsYouStateLimitError, needsYouView, updateNeedsYouItem } from "./needs-you-state.js";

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
  const DAY = 24 * HOUR;

  async function provision(): Promise<Identity> {
    const address = `needs-you-state-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("needs-you-state fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    return identity;
  }

  const scopeOf = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId });
  const view = (who: Identity, prisma: PrismaClient = db.prisma) => runAsTenant(scopeOf(who), () => needsYouView(prisma, scopeOf(who), now));
  /** The person's action on an item as the list showed it (its kind and count included). */
  const act = (who: Identity, item: Pick<NeedsYouItem, "key" | "since" | "kind" | "count">, action: NeedsYouAction, prisma: PrismaClient = db.prisma) =>
    runAsTenant(scopeOf(who), () => updateNeedsYouItem(prisma, scopeOf(who), { key: item.key, since: item.since, kind: item.kind, count: item.count, action }, now));
  /** The same, by key and time, for an item whose kind and count the caller reads from the list now. */
  const update = async (who: Identity, key: string, since: string, action: NeedsYouAction) => {
    const { items, held } = await view(who);
    const shown = [...items, ...held].find((entry) => entry.key === key && entry.since === since);
    return act(who, shown ?? { key, since, kind: "question", count: 1 }, action);
  };
  const keysOf = (list: readonly NeedsYouItem[]) => list.map((entry) => entry.key);
  /** True when this connection's role ignores row security (superuser, BYPASSRLS or table owner). */
  async function bypassesRowSecurity(): Promise<boolean> {
    const [row] = await system.$queryRaw<Array<{ bypass: boolean }>>`
      SELECT (r.rolsuper OR r.rolbypassrls OR c.relowner = r.oid) AS bypass
      FROM pg_roles r, pg_class c WHERE r.rolname = current_user AND c.relname = 'needs_you_item_states'`;
    return row?.bypass === true;
  }

  async function pad(who: Identity, updatedAt: Date, title = "Call the bank") {
    return system.scratchpadItem.create({ data: { spaceId: who.spaceId, botId: who.botId, userId: who.userId, title, status: "open", updatedAt } });
  }

  /** Rows of absent items that still count towards a hold, so the write's cleanup keeps them. */
  async function savedChoices(who: Identity, count: number, updatedAt: Date, feedbackAt: Date | null = updatedAt) {
    await system.needsYouItemState.createMany({ data: Array.from({ length: count }, (_, index) => ({
      id: randomUUID(), spaceId: who.spaceId, userId: who.userId, botId: who.botId, itemKey: `run:saved-${index}`, itemSince: ago(DAY),
      kind: "question", feedback: feedbackAt ? "useful" : null, feedbackAt, state: feedbackAt ? null : "done", stateAt: feedbackAt ? null : updatedAt,
      createdAt: updatedAt, updatedAt,
    })) });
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
  // Review finding 1: an approval that cannot be opened for a while lists as a question.
  it("never lets a done on the unreadable question hide the approval once it can be opened again", async () => {
    const owner = await provision();
    const sealed = createDb(url!, { encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: `needs-you-state-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]) });
    try {
      const writer = asSystem(sealed.prisma);
      const backup = await waiting(owner, ago(HOUR));
      const card = await writer.message.create({ data: { threadId: owner.threadId, runId: backup.id, seq: 1, role: "bot", blocks: [{
        kind: "ask", status: "pending", text: "Continue with Big Model on OpenRouter for $3?", actions: [{ id: "allow-backup", label: "Continue" }],
      }] as never } });
      expect((await view(owner, sealed.prisma)).items.map((item) => item.kind)).toEqual(["approval"]);
      const [stored] = await writer.$queryRaw<Array<{ sealed: string }>>`SELECT blocks->0->>'$sealed' AS sealed FROM messages WHERE id = ${card.id}`;
      const tampered = `${stored!.sealed.slice(0, -4)}${stored!.sealed.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${tampered}::text)) WHERE id = ${card.id}`;

      // While it cannot be opened it is a question; the person marks that question done.
      const [question] = (await view(owner, sealed.prisma)).items;
      expect(question).toMatchObject({ key: `run:${backup.id}`, kind: "question" });
      expect(await act(owner, question!, "done", sealed.prisma)).toEqual({ changed: true });
      expect((await view(owner, sealed.prisma)).items).toEqual([]);

      // Readable again: the approval is back, and a click from the old question screen is refused.
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${stored!.sealed}::text)) WHERE id = ${card.id}`;
      const [approval] = (await view(owner, sealed.prisma)).items;
      expect(approval).toMatchObject({ key: `run:${backup.id}`, kind: "approval", since: question!.since });
      await expect(act(owner, question!, "done", sealed.prisma)).rejects.toMatchObject({ name: "NeedsYouItemChangedError" });
      expect(keysOf((await view(owner, sealed.prisma)).items)).toEqual([approval!.key]);
      // Marking the approval itself done takes the same row over for the approval.
      expect(await act(owner, approval!, "done", sealed.prisma)).toEqual({ changed: true });
      expect((await view(owner, sealed.prisma)).items).toEqual([]);
      expect(await system.needsYouItemState.findMany({ where: { userId: owner.userId }, select: { kind: true, state: true } }))
        .toEqual([{ kind: "approval", state: "done" }]);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });

  // Review finding 2: two writes at once, and rows past the cap after 60 days.
  it("never passes the cap with writes at once on separate connections", async () => {
    const owner = await provision();
    const WRITERS = 6;
    const ROOM = 2;
    await savedChoices(owner, NEEDS_YOU_STATE_MAX - ROOM, ago(HOUR));
    for (let index = 0; index < WRITERS; index += 1) await waiting(owner, ago((index + 1) * HOUR));
    const clients = Array.from({ length: WRITERS }, () => createDb(url!));
    try {
      // Every client has its own connection, opened before the writes start.
      const items = (await Promise.all(clients.map((client) => view(owner, client.prisma))))[0]!.items;
      expect(items).toHaveLength(WRITERS);
      const outcomes = await Promise.allSettled(items.map((item, index) => act(owner, item, "useful", clients[index]!.prisma)));
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(ROOM);
      for (const outcome of outcomes) {
        if (outcome.status === "rejected") expect(outcome.reason).toBeInstanceOf(NeedsYouStateLimitError);
      }
    } finally {
      await Promise.all(clients.map(async (client) => {
        await client.prisma.$disconnect();
        await client.pool.end();
      }));
    }
    expect(await system.needsYouItemState.count({ where: { userId: owner.userId } })).toBe(NEEDS_YOU_STATE_MAX);
  });

  it("cleans rows untouched for 60 days before counting the cap, even past it", async () => {
    const owner = await provision();
    const old = ago(NEEDS_YOU_STATE_RETENTION_MS + DAY);
    await savedChoices(owner, NEEDS_YOU_STATE_MAX + 1, old, old);
    await waiting(owner, ago(HOUR));
    const [item] = (await view(owner)).items;
    expect(await act(owner, item!, "done")).toEqual({ changed: true });
    expect(await system.needsYouItemState.count({ where: { userId: owner.userId } })).toBe(1);
  });

  // Review finding 3: raised anyway, marked done, then more things.
  it("lets a held-back item be raised anyway again once it stands for more than when it was marked done", async () => {
    const owner = await provision();
    const oldest = await pad(owner, ago(48 * HOUR));
    const first = (await view(owner)).items[0]!;
    expect(await act(owner, first, "not_useful")).toEqual({ changed: true });
    await system.scratchpadItem.update({ where: { id: oldest.id }, data: { updatedAt: ago(36 * HOUR) } });
    const again = (await view(owner)).items[0]!;
    expect(await act(owner, again, "not_useful")).toEqual({ changed: true });
    const held = (await view(owner)).held[0]!;
    expect(held.key).toMatch(new RegExp(`^forgotten:${owner.botId}\\.[0-9a-f]{16}$`));
    expect(await act(owner, held, "raise_anyway")).toEqual({ changed: true });
    const raised = (await view(owner)).items[0]!;
    expect(await act(owner, raised, "done")).toEqual({ changed: true });
    expect(await view(owner)).toMatchObject({ items: [], held: [] });

    // One more forgotten thing (newer than the oldest): another set, so held again, and raisable.
    await pad(owner, ago(30 * HOUR), "Pay the rent");
    const grown = await view(owner);
    expect(grown.items).toEqual([]);
    const family = needsYouItemFamily(held.key);
    expect(grown.held.map((item) => [needsYouItemFamily(item.key), item.count, item.since])).toEqual([[family, 2, held.since]]);
    expect(await act(owner, grown.held[0]!, "raise_anyway")).toEqual({ changed: true });
    expect((await view(owner)).items.map((item) => [item.key, item.count])).toEqual([[grown.held[0]!.key, 2]]);
  });

  // Review finding 4: done stores the exact count; a stale count is refused.
  it("marks done with the exact count now and refuses a click that would dismiss things that arrived after", async () => {
    const owner = await provision();
    await pad(owner, ago(48 * HOUR), "Oldest");
    const newer = await pad(owner, ago(40 * HOUR), "Newer");
    const two = (await view(owner)).items[0]!;
    expect(two.count).toBe(2);
    expect(await act(owner, two, "useful")).toEqual({ changed: true });
    await system.scratchpadItem.delete({ where: { id: newer.id } });
    const one = (await view(owner)).items[0]!;
    expect([one.count, one.since]).toEqual([1, two.since]);
    expect(await act(owner, one, "done")).toEqual({ changed: true });
    expect((await view(owner)).items).toEqual([]);

    // A new forgotten thing shows the item again, with two.
    await pad(owner, ago(30 * HOUR), "Another");
    const back = (await view(owner)).items[0]!;
    expect(back.count).toBe(2);
    // A third arrives before the click: "done" from the screen that showed two is refused.
    await pad(owner, ago(26 * HOUR), "Third");
    await expect(act(owner, back, "done")).rejects.toMatchObject({ name: "NeedsYouItemChangedError" });
    expect((await view(owner)).items.map((item) => item.count)).toEqual([3]);
  });

  // Review finding 5: an item hidden by done takes no new choice; a repeat is no error.
  it("refuses a new choice on an item hidden by done and accepts a repeat of the same action", async () => {
    const owner = await provision();
    await waiting(owner, ago(HOUR));
    const [question] = (await view(owner)).items;
    expect(await act(owner, question!, "useful")).toEqual({ changed: true });
    expect(await act(owner, question!, "done")).toEqual({ changed: true });
    await expect(act(owner, question!, "not_useful")).rejects.toMatchObject({ name: "NeedsYouItemChangedError" });
    expect(await act(owner, question!, "done")).toEqual({ changed: false });
    expect(await act(owner, question!, "useful")).toEqual({ changed: false });
    expect(await system.needsYouItemState.findFirst({ where: { userId: owner.userId }, select: { state: true, feedback: true } }))
      .toEqual({ state: "done", feedback: "useful" });
  });
  // Review round 2, finding 1: the set changes at the same count and oldest time ({A, B} to {A, C}).
  it("never lets a done on a forgotten set hide another set of the same size, nor a click from a screen that showed the old set", async () => {
    const owner = await provision();
    await pad(owner, ago(48 * HOUR), "A");
    const b = await pad(owner, ago(40 * HOUR), "B");
    const shown = (await view(owner)).items[0]!;
    expect(shown.count).toBe(2);
    // Reading again with nothing changed gives the same key.
    expect((await view(owner)).items[0]!.key).toBe(shown.key);

    // B is closed and C arrives before the click: "done" from the screen that showed {A, B} is refused.
    await system.scratchpadItem.delete({ where: { id: b.id } });
    const c = await pad(owner, ago(36 * HOUR), "C");
    const swapped = (await view(owner)).items[0]!;
    expect([swapped.count, swapped.since, swapped.detail]).toEqual([2, shown.since, "A"]);
    expect(swapped.key).not.toBe(shown.key);
    expect(needsYouItemFamily(swapped.key)).toBe(needsYouItemFamily(shown.key));
    await expect(act(owner, shown, "done")).rejects.toMatchObject({ name: "NeedsYouItemChangedError" });
    expect(await system.needsYouItemState.count({ where: { userId: owner.userId } })).toBe(0);

    // Done on {A, C}; then C is closed and D arrives: the new set shows again.
    expect(await act(owner, swapped, "done")).toEqual({ changed: true });
    expect((await view(owner)).items).toEqual([]);
    await system.scratchpadItem.delete({ where: { id: c.id } });
    await pad(owner, ago(30 * HOUR), "D");
    const again = (await view(owner)).items;
    expect(again.map((item) => [item.count, item.since])).toEqual([[2, shown.since]]);
  });

  // Review round 2, finding 2: a slow write must not delete a "done" another write made meanwhile.
  it("keeps a done another write saved while a slower write was reading its list (separate connections)", async () => {
    const owner = await provision();
    await waiting(owner, ago(2 * HOUR));
    const slowClient = createDb(url!);
    const fastClient = createDb(url!);
    try {
      const [question] = (await view(owner)).items;
      let listed!: () => void;
      let release!: () => void;
      const collectedOnce = new Promise<void>((resolve) => { listed = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      // The slow write reads its list, then waits: everything below happens after its list was read.
      const slowCollect: typeof collectNeedsYou = async (prisma, scope, at) => {
        const collected = await collectNeedsYou(prisma, scope, at);
        listed();
        await gate;
        return collected;
      };
      const slow = runAsTenant(scopeOf(owner), () => updateNeedsYouItem(slowClient.prisma, scopeOf(owner),
        { key: question!.key, since: question!.since, kind: question!.kind, count: question!.count, action: "useful" }, now, slowCollect));
      await collectedOnce;

      // A new item arrives and the person marks it done from another connection; that write commits first.
      const arrived = await waiting(owner, ago(HOUR));
      const fresh = (await view(owner, fastClient.prisma)).items.find((item) => item.key === `run:${arrived.id}`)!;
      expect(await act(owner, fresh, "done", fastClient.prisma)).toEqual({ changed: true });

      release();
      expect(await slow).toEqual({ changed: true });
      // The slow write's list lacked the new item, yet the done it never read is still there and holds.
      expect(await system.needsYouItemState.findFirst({ where: { userId: owner.userId, itemKey: fresh.key }, select: { state: true } }))
        .toEqual({ state: "done" });
      expect(keysOf((await view(owner)).items)).toEqual([question!.key]);
    } finally {
      await Promise.all([slowClient, fastClient].map(async (client) => {
        await client.prisma.$disconnect();
        await client.pool.end();
      }));
    }
  });

  // Review round 2, finding 3: a row untouched for 60 days decides nothing, before any cleanup.
  it("never hides an item by a done untouched for 60 days, nor carries that done into a new choice", async () => {
    const owner = await provision();
    await waiting(owner, ago(HOUR));
    const [question] = (await view(owner)).items;
    const old = ago(NEEDS_YOU_STATE_RETENTION_MS + DAY);
    await system.needsYouItemState.create({ data: {
      spaceId: owner.spaceId, userId: owner.userId, botId: owner.botId, itemKey: question!.key, itemSince: new Date(question!.since),
      itemCount: 1, kind: question!.kind, state: "done", stateAt: old, createdAt: old, updatedAt: old,
    } });
    // Still listed while the expired row waits for the next write to delete it.
    expect(keysOf((await view(owner)).items)).toEqual([question!.key]);
    // Rating it stores only the rating: the old done does not come back with a fresh time.
    expect(await act(owner, question!, "useful")).toEqual({ changed: true });
    expect(await system.needsYouItemState.findMany({ where: { userId: owner.userId }, select: { state: true, stateAt: true, feedback: true } }))
      .toEqual([{ state: null, stateAt: null, feedback: "useful" }]);
    expect((await view(owner)).items.map((item) => [item.key, item.feedback])).toEqual([[question!.key, "useful"]]);
  });

  // Review round 3, finding 1: a slow rating of the unreadable question must not overwrite the done the
  // person put on the approval once it could be opened again (separate connections).
  it("refuses a slow write on the unreadable question once the approval's done was saved meanwhile", async () => {
    const owner = await provision();
    const keys = new LocalKeyProvider([{ id: `needs-you-state-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]);
    const slowClient = createDb(url!, { encryptContent: true, keyProvider: keys });
    const fastClient = createDb(url!, { encryptContent: true, keyProvider: keys });
    try {
      const writer = asSystem(fastClient.prisma);
      const backup = await waiting(owner, ago(HOUR));
      const card = await writer.message.create({ data: { threadId: owner.threadId, runId: backup.id, seq: 1, role: "bot", blocks: [{
        kind: "ask", status: "pending", text: "Continue with Big Model on OpenRouter for $3?", actions: [{ id: "allow-backup", label: "Continue" }],
      }] as never } });
      const [stored] = await writer.$queryRaw<Array<{ sealed: string }>>`SELECT blocks->0->>'$sealed' AS sealed FROM messages WHERE id = ${card.id}`;
      const tampered = `${stored!.sealed.slice(0, -4)}${stored!.sealed.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${tampered}::text)) WHERE id = ${card.id}`;
      const [question] = (await view(owner, slowClient.prisma)).items;
      expect(question).toMatchObject({ key: `run:${backup.id}`, kind: "question" });

      let listed!: () => void;
      let release!: () => void;
      const collectedOnce = new Promise<void>((resolve) => { listed = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const slowCollect: typeof collectNeedsYou = async (prisma, scope, at) => {
        const collected = await collectNeedsYou(prisma, scope, at);
        listed();
        await gate;
        return collected;
      };
      // The slow write rates the question it saw, and waits after reading its list.
      const slow = runAsTenant(scopeOf(owner), () => updateNeedsYouItem(slowClient.prisma, scopeOf(owner),
        { key: question!.key, since: question!.since, kind: question!.kind, count: question!.count, action: "not_useful" }, now, slowCollect));
      await collectedOnce;

      // Readable again: the person marks the approval done from another connection; that write commits first.
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${stored!.sealed}::text)) WHERE id = ${card.id}`;
      const [approval] = (await view(owner, fastClient.prisma)).items;
      expect(approval).toMatchObject({ key: question!.key, kind: "approval", since: question!.since });
      expect(await act(owner, approval!, "done", fastClient.prisma)).toEqual({ changed: true });

      release();
      await expect(slow).rejects.toMatchObject({ name: "NeedsYouItemChangedError" });
      expect(await system.needsYouItemState.findMany({ where: { userId: owner.userId }, select: { kind: true, state: true, feedback: true } }))
        .toEqual([{ kind: "approval", state: "done", feedback: null }]);
      expect((await view(owner, fastClient.prisma)).items).toEqual([]);
    } finally {
      await Promise.all([slowClient, fastClient].map(async (client) => {
        await client.prisma.$disconnect();
        await client.pool.end();
      }));
    }
  });

  // Review round 3, finding 2: a write whose instant is one second earlier must not delete a done saved
  // on a forgotten item that crossed 24 hours in that second.
  it("keeps a done saved a second after the instant a write read its list, when its item crossed 24 hours in between", async () => {
    const owner = await provision();
    await waiting(owner, ago(HOUR));
    // Forgotten from one second later on, not yet at `now`.
    await pad(owner, new Date(now.getTime() - DAY + 500), "Crosses 24 hours");
    const later = new Date(now.getTime() + 1000);
    const scope = scopeOf(owner);
    const atNow = await view(owner);
    expect(atNow.items.map((item) => item.kind)).toEqual(["question"]);
    const forgotten = (await runAsTenant(scope, () => needsYouView(db.prisma, scope, later))).items.find((item) => item.kind === "forgotten")!;
    expect(forgotten).toBeDefined();
    expect(await runAsTenant(scope, () => updateNeedsYouItem(db.prisma, scope,
      { key: forgotten.key, since: forgotten.since, kind: forgotten.kind, count: forgotten.count, action: "done" }, later))).toEqual({ changed: true });

    // A write whose instant is `now` (its list lacks the forgotten item) keeps that done.
    expect(await act(owner, atNow.items[0]!, "useful")).toEqual({ changed: true });
    expect(await system.needsYouItemState.findFirst({ where: { userId: owner.userId, itemKey: forgotten.key }, select: { state: true } }))
      .toEqual({ state: "done" });
    expect((await runAsTenant(scope, () => needsYouView(db.prisma, scope, later))).items.map((item) => item.kind)).toEqual(["question"]);
  });
});
