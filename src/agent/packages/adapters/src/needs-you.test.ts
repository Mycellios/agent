import { PROACTIVE_LOOK_SOURCE, ROUTINE_TEST_NONCE_PREFIX } from "@mycellios/core";
import { Prisma, type PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { classifyNeedsYouAsk, collectNeedsYou, NEEDS_YOU_FAILED_LIMIT, NEEDS_YOU_WAITING_LIMIT } from "./needs-you.js";

const scope = { spaceId: "s1", userId: "u1" };
const NOW = new Date("2026-12-15T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

type Waiting = { id: string; botId: string; threadId: string; status: string; updatedAt: Date; thread: { botId: string | null; taskBotId: string | null } };
type Raw = { id: string; botId: string; threadId: string; updatedAt: Date; createdAt?: Date; routineId?: string | null; trigger?: string;
  routineName?: string | null; threadBotId: string | null; threadTaskBotId: string | null };

/** The SQL text and parameters of a $queryRaw call, as Prisma would send them. */
function sqlOf(args: unknown[]): { text: string; values: unknown[] } {
  const query = Prisma.sql(args[0] as TemplateStringsArray, ...(args.slice(1) as Prisma.Sql[]));
  return { text: query.sql.replace(/\s+/g, " "), values: query.values };
}

/**
 * Answers each read with the rows given for it. The in-memory rows stand for what PostgreSQL would
 * return once the query's own filters ran; the tests check those filters on the recorded calls.
 */
function fake(data: {
  bots?: Array<{ id: string; name: string; color: string; thread: { id: string } | null }>;
  waiting?: Waiting[];
  picked?: Array<{ id: string; runId: string }>;
  messages?: Array<{ runId: string; blocks: unknown }>;
  failed?: Raw[];
  looks?: Raw[];
  replies?: Array<{ threadId: string; at: Date }>;
  forgotten?: Array<{ botId: string; count: number; oldest: Date; title?: string }>;
}) {
  const bots = data.bots ?? [{ id: "b1", name: "Ana", color: "green", thread: { id: "main1" } }];
  const prisma = {
    bot: { findMany: vi.fn(async () => bots) },
    run: {
      findMany: vi.fn(async () => data.waiting ?? []),
      groupBy: vi.fn(async () => (data.replies ?? []).map((row) => ({ threadId: row.threadId, _max: { createdAt: row.at } }))),
    },
    $queryRaw: vi.fn(async (...args: unknown[]) => {
      const { text } = sqlOf(args);
      if (text.includes("FROM messages")) return data.picked ?? (data.messages ?? []).map((message, index) => ({ id: `m${index}`, runId: message.runId }));
      if (text.includes("r.status = 'failed'")) return data.failed ?? [];
      if (text.includes("r.status = 'completed'")) return data.looks ?? [];
      throw new Error(`unexpected query: ${text}`);
    }),
    message: { findMany: vi.fn(async () => data.messages ?? []) },
    scratchpadItem: {
      groupBy: vi.fn(async () => (data.forgotten ?? []).map((row) => ({ botId: row.botId, _count: { _all: row.count }, _min: { updatedAt: row.oldest } }))),
      findMany: vi.fn(async () => (data.forgotten ?? []).flatMap((row) => (row.title ? [{ botId: row.botId, title: row.title }] : []))),
    },
  };
  const raw = (needle: string) => prisma.$queryRaw.mock.calls.map((args) => sqlOf(args)).filter((query) => query.text.includes(needle));
  return { prisma, raw, client: prisma as unknown as PrismaClient };
}

const main = { botId: "b1", taskBotId: null };
const side = { botId: null, taskBotId: "b1" };
const waiting = (id: string, patch: Partial<Waiting> = {}): Waiting =>
  ({ id, botId: "b1", threadId: "main1", status: "waiting_input", updatedAt: ago(HOUR), thread: main, ...patch });
const row = (id: string, patch: Partial<Raw> = {}): Raw =>
  ({ id, botId: "b1", threadId: "main1", updatedAt: ago(HOUR), createdAt: ago(HOUR), routineId: null, trigger: "user",
    routineName: null, threadBotId: "b1", threadTaskBotId: null, ...patch });

describe("merged Needs you list", () => {
  it("merges every source into one ranked list that names the Mico and the chat", async () => {
    const f = fake({
      waiting: [
        waiting("q1", { threadId: "side1", thread: side, updatedAt: ago(2 * HOUR) }),
        waiting("a1", { updatedAt: ago(HOUR) }),
        waiting("t1", { status: "waiting_takeover", updatedAt: ago(3 * HOUR) }),
      ],
      messages: [
        { runId: "q1", blocks: [{ kind: "text", text: "context" }, { kind: "ask", text: "Which **date** works?", status: "pending" }] },
        { runId: "a1", blocks: [{ kind: "ask", text: "Send 300 € to Bob?", status: "pending", approvalEffectId: "eff1" }] },
      ],
      failed: [
        row("f1", { threadId: "side2", threadBotId: null, threadTaskBotId: "b1", updatedAt: ago(4 * HOUR) }),
        row("f2", { threadId: "routine-thread", threadBotId: null, threadTaskBotId: "b1", routineId: "r1", trigger: "routine",
          routineName: "Morning digest", updatedAt: ago(5 * HOUR) }),
      ],
      looks: [row("l1", { updatedAt: ago(6 * HOUR), createdAt: ago(6 * HOUR) })],
      forgotten: [{ botId: "b1", count: 2, oldest: ago(72 * HOUR), title: "Send the invoice" }],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => [item.level, item.kind, item.key, item.threadId, item.detail])).toEqual([
      ["now", "approval", "run:a1", null, null],
      ["now", "question", "run:q1", "side1", "Which date works?"],
      ["now", "takeover", "run:t1", null, null],
      ["now", "failed_work", "failed:f1", "side2", null],
      ["today", "failed_routine", "failed:f2", "routine-thread", "Morning digest"],
      ["today", "raised_look", "look:l1", null, null],
      ["today", "forgotten", "forgotten:b1", null, "Send the invoice"],
    ]);
    expect(items[0]).toMatchObject({ botId: "b1", botName: "Ana", botColor: "green", count: 1 });
    expect(items.at(-1)).toMatchObject({ count: 2, since: ago(72 * HOUR).toISOString() });
  });

  it("keeps the text of secrets, plans and media out of the list, and treats them as what they ask for", async () => {
    const f = fake({
      waiting: [waiting("secret"), waiting("plan"), waiting("nothing")],
      messages: [
        { runId: "secret", blocks: [{ kind: "ask", text: "Paste your API key for acme", input: "secret", status: "pending" }] },
        { runId: "plan", blocks: [{ kind: "ask", text: "Approve this plan?", status: "pending", plan: { steps: [{ label: "1", text: "Draft" }] } }] },
      ],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]));
    expect(byKey["run:secret"]).toMatchObject({ kind: "question", detail: null });
    expect(byKey["run:plan"]).toMatchObject({ kind: "approval", detail: null });
    expect(byKey["run:nothing"]).toMatchObject({ kind: "question", detail: null });
    expect(items.every((item) => !item.detail?.includes("API key") && !item.detail?.includes("plan"))).toBe(true);
  });

  it("lists a paid backup card as an approval and never shows its provider, model or price", async () => {
    const card = [{ kind: "ask", status: "pending",
      text: "Acme Cloud is out of credit. Continue with **Big Model 2** on OpenRouter for $3.00 per million tokens?",
      actions: [{ id: "allow-backup", label: "Continue and pay per use" }] }];
    expect(classifyNeedsYouAsk(card)).toEqual({ kind: "approval", detail: null });
    const f = fake({ waiting: [waiting("backup")], messages: [{ runId: "backup", blocks: card }] });
    const [item] = await collectNeedsYou(f.client, scope, NOW);
    expect(item).toMatchObject({ key: "run:backup", kind: "approval", level: "now", detail: null });
    expect(JSON.stringify(item)).not.toMatch(/OpenRouter|Big Model|\$3/);
  });

  it("scopes every read to the owner, the Space, the owner's own chats and the owner's turns", async () => {
    const f = fake({ waiting: [waiting("q1")], failed: [row("f1")], looks: [row("l1")], forgotten: [{ botId: "b1", count: 1, oldest: ago(30 * HOUR) }] });
    await collectNeedsYou(f.client, scope, NOW);
    expect(f.prisma.bot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: "s1", userId: "u1", archivedAt: null } }));
    const [waitingRead] = f.prisma.run.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }];
    expect(waitingRead.where).toMatchObject({
      spaceId: "s1", userId: "u1", botId: { in: ["b1"] },
      OR: [{ requestedByUserId: null }, { requestedByUserId: "u1" }],
      thread: { userId: "u1", externalConversationId: null, memberUserId: null, archivedAt: null, deleteAfter: null, groupId: null,
        OR: [{ botId: { in: ["b1"] } }, { taskBotId: { in: ["b1"] } }] },
    });
    for (const needle of ["r.status = 'failed'", "r.status = 'completed'"]) {
      const [query] = f.raw(needle);
      expect(query, needle).toBeDefined();
      for (const clause of [
        `r."spaceId" = ? AND r."userId" = ? AND r."botId" IN (?)`,
        `(r."requestedByUserId" IS NULL OR r."requestedByUserId" = ?)`,
        `t."userId" = ? AND t."externalConversationId" IS NULL`,
        `t."externalConversationId" IS NULL AND t."memberUserId" IS NULL`,
        `t."archivedAt" IS NULL AND t."deleteAfter" IS NULL AND t."groupId" IS NULL`,
        `(t."botId" = r."botId" OR t."taskBotId" = r."botId")`,
      ]) expect(query!.text, `${needle}: ${clause}`).toContain(clause);
      expect(query!.values.slice(0, 3)).toEqual(["s1", "u1", "b1"]);
      // The run's owner, the turn's requester and the thread's owner are all the caller.
      expect(query!.values.filter((value) => value === "u1").length).toBeGreaterThanOrEqual(3);
    }
    const [look] = f.raw("r.status = 'completed'");
    expect(look!.text).toContain(`ro."createdByTokenName" = `);
    expect(look!.values).toContain(PROACTIVE_LOOK_SOURCE);
    expect(f.prisma.scratchpadItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ spaceId: "s1", userId: "u1", botId: { in: ["b1"] } }) }));
    expect(f.prisma.run.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "u1" }) }));
  });

  it("never lists a group chat, nor a thread that is not the Mico's main chat or one of its conversations", async () => {
    const f = fake({
      waiting: [waiting("own"), waiting("other-mico", { threadId: "x", thread: { botId: "b9", taskBotId: null } })],
      failed: [row("in-group", { threadId: "g1", threadBotId: null, threadTaskBotId: null })],
      looks: [row("other-main", { threadId: "main9", threadBotId: "b9" })],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => item.key)).toEqual(["run:own"]);
  });

  it("excludes and orders before bounding: resolved failures, manual runs and newer waits cannot hide what stands", async () => {
    const f = fake({ failed: [row("f1")], looks: [row("l1")] });
    await collectNeedsYou(f.client, scope, NOW);
    const [waitingRead] = f.prisma.run.findMany.mock.calls[0] as unknown as [{ orderBy: unknown; take: number }];
    // The longest waiting answer box first; takeovers ("waiting_takeover") sort after it.
    expect(waitingRead).toMatchObject({ orderBy: [{ status: "asc" }, { updatedAt: "asc" }, { id: "asc" }], take: NEEDS_YOU_WAITING_LIMIT });
    const failed = f.raw("r.status = 'failed'")[0]!.text;
    const bound = failed.indexOf("LIMIT");
    for (const clause of [
      `NOT EXISTS (SELECT 1 FROM runs n WHERE n."threadId" = r."threadId" AND (n."createdAt" > r."createdAt" OR (n."createdAt" = r."createdAt" AND n.id > r.id)))`,
      `NOT EXISTS (SELECT 1 FROM runs n WHERE n."retryOfRunId" = r.id)`,
      `n.status = 'completed' AND n."createdAt" > r."createdAt"`,
      `ORDER BY (r."routineId" IS NOT NULL OR r.trigger = 'routine') ASC, r."updatedAt" ASC, r.id ASC`,
    ]) {
      expect(failed).toContain(clause);
      expect(failed.indexOf(clause)).toBeLessThan(bound);
    }
    expect(f.raw("r.status = 'failed'")[0]!.values.at(-1)).toBe(NEEDS_YOU_FAILED_LIMIT);
    const look = f.raw("r.status = 'completed'")[0]!;
    expect(look.text).toContain(`SELECT DISTINCT ON (r."botId")`);
    expect(look.text).toContain(`(r."clientNonce" IS NULL OR r."clientNonce" NOT LIKE `);
    expect(look.values).toContain(`${ROUTINE_TEST_NONCE_PREFIX}%`);
    expect(look.text).toContain(`ORDER BY r."botId", r."createdAt" DESC, r.id DESC`);
  });

  it("counts forgotten items per Mico in the query, so one long list hides nobody else's", async () => {
    const f = fake({
      bots: [
        { id: "b1", name: "Ana", color: "green", thread: { id: "main1" } },
        { id: "b2", name: "Leo", color: "blue", thread: { id: "main2" } },
      ],
      forgotten: [
        { botId: "b1", count: 500, oldest: ago(90 * HOUR), title: "Old one" },
        { botId: "b2", count: 1, oldest: ago(50 * HOUR), title: "Renew domain" },
      ],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => [item.key, item.count, item.detail])).toEqual([
      ["forgotten:b1", 500, "Old one"],
      ["forgotten:b2", 1, "Renew domain"],
    ]);
    expect(f.prisma.scratchpadItem.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ["botId"], where: expect.objectContaining({ updatedAt: { lte: ago(24 * HOUR) } }),
    }));
  });

  it("reads one ask per waiting run, in that run's own thread, with a stable tie-break", async () => {
    const f = fake({
      waiting: [waiting("a1"), waiting("q2", { threadId: "side1", thread: side })],
      picked: [{ id: "m-a1", runId: "a1" }],
      messages: [{ runId: "a1", blocks: [{ kind: "ask", text: "Allow?", status: "pending", approvalEffectId: "e1" }] }],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    const [query] = f.raw("FROM messages");
    expect(query!.text).toContain(`SELECT DISTINCT ON (m."runId") m.id, m."runId"`);
    expect(query!.text).toContain(`JOIN runs r ON r.id = m."runId" AND r."threadId" = m."threadId"`);
    expect(query!.text).toContain(`ORDER BY m."runId", m.seq DESC, m.id DESC`);
    expect(query!.values).toEqual(["a1", "q2", 2]);
    expect(f.prisma.message.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["m-a1"] }, runId: { in: ["a1", "q2"] }, role: "bot" }, take: 1 }));
    // Another run's message never decides this run's kind.
    expect(Object.fromEntries(items.map((item) => [item.key, item.kind]))).toEqual({ "run:a1": "approval", "run:q2": "question" });
  });

  it("keeps a failed run of a deleted routine a routine failure (Today), not the person's own work", async () => {
    const f = fake({ failed: [row("orphan", { routineId: null, trigger: "routine", threadBotId: null, threadTaskBotId: "b1", threadId: "rt" })] });
    const [item] = await collectNeedsYou(f.client, scope, NOW);
    expect(item).toMatchObject({ key: "failed:orphan", kind: "failed_routine", level: "today", detail: null });
  });

  it("reads nothing else when the person has no Micos here", async () => {
    const f = fake({ bots: [] });
    expect(await collectNeedsYou(f.client, scope, NOW)).toEqual([]);
    expect(f.prisma.run.findMany).not.toHaveBeenCalled();
    expect(f.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(f.prisma.scratchpadItem.groupBy).not.toHaveBeenCalled();
  });

  it("lists a raised look until the person starts a turn in that chat", async () => {
    const looks = [row("raised", { createdAt: ago(3 * HOUR), updatedAt: ago(3 * HOUR) })];
    const unanswered = await collectNeedsYou(fake({ looks, replies: [{ threadId: "main1", at: ago(5 * HOUR) }] }).client, scope, NOW);
    expect(unanswered.map((item) => item.key)).toEqual(["look:raised"]);
    const answered = await collectNeedsYou(fake({ looks, replies: [{ threadId: "main1", at: ago(2 * HOUR) }] }).client, scope, NOW);
    expect(answered).toEqual([]);
  });
});
