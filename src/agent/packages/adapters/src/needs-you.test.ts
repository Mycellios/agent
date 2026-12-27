import { PROACTIVE_LOOK_SOURCE, ROUTINE_TEST_NONCE_PREFIX } from "@mycellios/core";
import { Prisma, type PrismaClient } from "@mycellios/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentDecryptionError } from "@mycellios/db";
import {
  classifyNeedsYouAsk,
  isUnreadableMessageError,
  collectNeedsYou as collect,
  NEEDS_YOU_FAILED_LIMIT,
  NEEDS_YOU_FORGOTTEN_LIMIT,
  NEEDS_YOU_LOOK_LIMIT,
  NEEDS_YOU_TAKEOVER_LIMIT,
  NEEDS_YOU_WAITING_LIMIT,
} from "./needs-you.js";

const scope = { spaceId: "s1", userId: "u1" };
const NOW = new Date("2026-12-15T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
/** A forgotten set's fingerprint as the query returns it. */
const FP = "0123456789abcdef";
const collectNeedsYou = async (...args: Parameters<typeof collect>) => (await collect(...args)).items;

type Raw = { id: string; botId: string; threadId: string; updatedAt: Date; createdAt?: Date; routineId?: string | null; trigger?: string;
  routineName?: string | null; threadBotId: string | null; threadTaskBotId: string | null; status?: string; checkpoint?: string | null; error?: string; failures?: number };

/** The SQL text and parameters of a $queryRaw call, as Prisma would send them. */
function sqlOf(args: unknown[]): { text: string; values: unknown[] } {
  const query = Prisma.sql(args[0] as TemplateStringsArray, ...(args.slice(1) as Prisma.Sql[]));
  return { text: query.sql.replace(/\s+/g, " "), values: query.values };
}

type BotRow = { id: string; name: string; color: string };

/**
 * Answers each read with the rows given for it. The in-memory rows stand for what PostgreSQL would
 * return once the query's own filters and order ran (the PostgreSQL test checks those); the fake
 * only applies the query's own LIMIT, so the bound and its "one more" are exercised here.
 */
function fake(data: {
  bots?: BotRow[];
  waiting?: Raw[];
  picked?: Array<{ id: string; runId: string }>;
  messages?: Array<{ runId: string; blocks: unknown }>;
  failed?: Raw[];
  looks?: Raw[];
  forgotten?: Array<{ botId: string; count: number; oldest: Date; title?: string; fingerprint?: string | null }>;
}) {
  const bots = data.bots ?? [{ id: "b1", name: "Ana", color: "green" }];
  const limited = <T,>(rows: T[], values: unknown[]) => rows.slice(0, Number(values.at(-1)));
  const prisma = {
    bot: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => bots.filter((bot) => where.id.in.includes(bot.id))) },
    run: { groupBy: vi.fn() },
    $queryRaw: vi.fn(async (...args: unknown[]) => {
      const { text, values } = sqlOf(args);
      if (text.includes("FROM messages")) return data.picked ?? (data.messages ?? []).map((message, index) => ({ id: `m${index}`, runId: message.runId }));
      if (text.includes("r.status = ?")) {
        const status = values.find((value) => value === "waiting_input" || value === "waiting_takeover");
        // As PostgreSQL would: ranked from both ends, the window's own WHERE (its two bounds are the last values).
        const runs = (data.waiting ?? []).filter((run) => (run.status ?? "waiting_input") === status)
          .sort((a, b) => (a.updatedAt as Date).getTime() - (b.updatedAt as Date).getTime() || String(a.id).localeCompare(String(b.id)));
        const [oldest, newest] = [Number(values.at(-2)), Number(values.at(-1))];
        return runs.map((run, index) => ({ ...run, oldestRank: index + 1, newestRank: runs.length - index }))
          .filter((run) => run.oldestRank <= oldest || run.newestRank <= newest);
      }
      if (text.includes("r.status = 'failed'")) return limited(data.failed ?? [], values);
      if (text.includes("r.status = 'completed'")) return limited(data.looks ?? [], values);
      if (text.includes("GROUP BY s.\"botId\"")) {
        return limited((data.forgotten ?? []).map((row) => ({ botId: row.botId, count: row.count, oldest: row.oldest, fingerprint: row.fingerprint === undefined ? FP : row.fingerprint })), values);
      }
      if (text.includes("SELECT DISTINCT ON (s.\"botId\")")) return (data.forgotten ?? []).flatMap((row) => (row.title ? [{ botId: row.botId, title: row.title }] : []));
      throw new Error(`unexpected query: ${text}`);
    }),
    message: { findMany: vi.fn(async () => data.messages ?? []) },
  };
  const raw = (needle: string) => prisma.$queryRaw.mock.calls.map((args) => sqlOf(args)).filter((query) => query.text.includes(needle));
  return { prisma, raw, client: prisma as unknown as PrismaClient };
}

const waiting = (id: string, patch: Partial<Raw> = {}): Raw =>
  ({ id, botId: "b1", threadId: "main1", status: "waiting_input", updatedAt: ago(HOUR), threadBotId: "b1", threadTaskBotId: null, checkpoint: null, ...patch });
const sideThread = { threadBotId: null, threadTaskBotId: "b1" };
const row = (id: string, patch: Partial<Raw> = {}): Raw =>
  ({ id, botId: "b1", threadId: "main1", updatedAt: ago(HOUR), createdAt: ago(HOUR), routineId: null, trigger: "user",
    routineName: null, threadBotId: "b1", threadTaskBotId: null, ...patch });

describe("merged Needs you list", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("merges every source into one ranked list that names the Mico and the chat", async () => {
    const f = fake({
      waiting: [
        waiting("q1", { threadId: "side1", ...sideThread, updatedAt: ago(2 * HOUR) }),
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
      ["today", "forgotten", `forgotten:b1.${FP}`, null, "Send the invoice"],
    ]);
    expect(items[0]).toMatchObject({ botId: "b1", botName: "Ana", botColor: "green", count: 1 });
    expect(items.at(-1)).toMatchObject({ count: 2, since: ago(72 * HOUR).toISOString() });
  });

  it("says why a Mico stopped when the person can act on it, and how many incoming tasks failed", async () => {
    const f = fake({ failed: [
      row("limit", { trigger: "webhook", failures: 5, error: "The native agent account has reached its usage limit. Check its plan or wait for the allowance to reset." }),
      row("sign", { threadId: "s2", ...sideThread, error: "The native agent needs you to sign in again. Check its account connection." }),
      row("other", { threadId: "s3", ...sideThread, error: "Something broke" }),
    ] });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(Object.fromEntries(items.map((item) => [item.key, [item.cause, item.count]]))).toEqual({
      "failed:limit": ["usage_limit", 5], "failed:sign": ["sign_in", 1], "failed:other": [undefined, 1],
    });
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

  it("scopes every read to the owner, the Space, the owner's own Micos and chats, and the owner's turns", async () => {
    const f = fake({ waiting: [waiting("q1"), waiting("t1", { status: "waiting_takeover" })], failed: [row("f1")], looks: [row("l1")],
      forgotten: [{ botId: "b1", count: 1, oldest: ago(30 * HOUR) }] });
    await collectNeedsYou(f.client, scope, NOW);
    // The Micos named in the list are read afterwards, only the caller's own, here and not archived.
    expect(f.prisma.bot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["b1"] }, spaceId: "s1", userId: "u1", archivedAt: null } }));
    const ownBot = `JOIN bots b ON b.id = r."botId" AND b."spaceId" = ? AND b."userId" = ? AND b."archivedAt" IS NULL`;
    const runReads = [...f.raw("r.status = ?"), ...f.raw("r.status = 'failed'"), ...f.raw("r.status = 'completed'")];
    expect(runReads).toHaveLength(4);
    for (const query of runReads) {
      for (const clause of [
        ownBot,
        `r."spaceId" = ? AND r."userId" = ?`,
        `(r."requestedByUserId" IS NULL OR r."requestedByUserId" = ?)`,
        `t."userId" = ? AND t."externalConversationId" IS NULL`,
        `t."externalConversationId" IS NULL AND t."memberUserId" IS NULL`,
        `t."archivedAt" IS NULL AND t."deleteAfter" IS NULL AND t."groupId" IS NULL`,
        `(t."botId" = r."botId" OR t."taskBotId" = r."botId")`,
      ]) expect(query.text, clause).toContain(clause);
      expect(query.values.slice(0, 2)).toEqual(["s1", "u1"]);
      // The Mico's owner, the run's owner, the turn's requester and the thread's owner are all the caller.
      expect(query.values.filter((value) => value === "u1").length).toBeGreaterThanOrEqual(4);
    }
    const [look] = f.raw("r.status = 'completed'");
    expect(look!.text).toContain(`ro."createdByTokenName" = `);
    expect(look!.values).toContain(PROACTIVE_LOOK_SOURCE);
    const [forgotten] = f.raw("FROM scratchpad_items");
    expect(forgotten!.text).toContain(`JOIN bots b ON b.id = s."botId" AND b."spaceId" = ? AND b."userId" = ? AND b."archivedAt" IS NULL`);
    expect(forgotten!.text).toContain(`s."spaceId" = ? AND s."userId" = ?`);
    // Answered looks are left out by the same query, counting only the caller's own turns.
    expect(look!.text).toContain(`p."userId" = ? AND p."createdAt" > l."createdAt"`);
    expect(look!.text).toContain(`(p."requestedByUserId" IS NULL OR p."requestedByUserId" = ?)`);
    expect(f.prisma.run.groupBy).not.toHaveBeenCalled();
  });

  describe("open loops (phase 5)", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });
    const forgottenQuery = async () => {
      const f = fake({ forgotten: [{ botId: "b1", count: 1, oldest: ago(4 * HOUR) }] });
      await collectNeedsYou(f.client, scope, NOW);
      const [query] = f.raw("FROM scratchpad_items");
      return query!;
    };

    it("leaves the forgotten read exactly as before with the switch off", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
      const query = await forgottenQuery();
      expect(query.text).not.toContain("ltrim");
      expect(query.text).toContain(`s.status IN ('open', 'parked') AND s."updatedAt" <= ?`);
    });

    it("counts a marked open loop as forgotten after three hours by default, with the switch unset", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", undefined);
      const query = await forgottenQuery();
      expect(query.text).toContain(`(s."updatedAt" <= ? OR (ltrim(s.title) LIKE ? AND s."updatedAt" <= ?))`);
    });

    it("counts a marked open loop as forgotten after three hours with the switch on, still the caller's own", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const query = await forgottenQuery();
      expect(query.text).toContain(`(s."updatedAt" <= ? OR (ltrim(s.title) LIKE ? AND s."updatedAt" <= ?))`);
      expect(query.values).toContain("\u21BA%");
      expect(query.values).toContainEqual(new Date(NOW.getTime() - 3 * HOUR));
      expect(query.text).toContain(`s."spaceId" = ? AND s."userId" = ?`);
    });

    it("counts a topic left open after 12 hours and ignores it after 7 days with the switch on", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const query = await forgottenQuery();
      expect(query.values).toContain("\u21BA~%");
      expect(query.values).toContainEqual(new Date(NOW.getTime() - 12 * HOUR));
      expect(query.values).toContainEqual(new Date(NOW.getTime() - 7 * 24 * HOUR));
    });
  });

  it("never lists a group chat, nor a thread that is not the Mico's main chat or one of its conversations", async () => {
    const f = fake({
      waiting: [waiting("own"), waiting("other-mico", { threadId: "x", threadBotId: "b9" })],
      failed: [row("in-group", { threadId: "g1", threadBotId: null, threadTaskBotId: null })],
      looks: [row("other-main", { threadId: "main9", threadBotId: "b9" })],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => item.key)).toEqual(["run:own"]);
  });

  it("excludes and orders before bounding: resolved failures, manual runs and newer waits cannot hide what stands", async () => {
    const f = fake({ waiting: [waiting("q1")], failed: [row("f1")], looks: [row("l1")] });
    await collectNeedsYou(f.client, scope, NOW);
    const waits = f.raw("r.status = ?");
    // A mixed window: half the longest waiting, half (and one extra) the newest.
    expect(waits.map((query) => [query.values[4], query.values.at(-2), query.values.at(-1)])).toEqual([
      ["waiting_input", NEEDS_YOU_WAITING_LIMIT / 2, NEEDS_YOU_WAITING_LIMIT / 2 + 1],
      ["waiting_takeover", NEEDS_YOU_TAKEOVER_LIMIT / 2, NEEDS_YOU_TAKEOVER_LIMIT / 2 + 1],
    ]);
    for (const query of waits) {
      expect(query.text).toContain(`ROW_NUMBER() OVER (ORDER BY r."updatedAt" ASC, r.id ASC)`);
      expect(query.text).toContain(`ROW_NUMBER() OVER (ORDER BY r."updatedAt" DESC, r.id DESC)`);
      expect(query.text).toContain(`WHERE w."oldestRank" <= ? OR w."newestRank" <= ? ORDER BY w."updatedAt" ASC, w.id ASC`);
    }
    const failed = f.raw("r.status = 'failed'")[0]!.text;
    const bound = failed.indexOf("LIMIT");
    for (const clause of [
      // A morning brief run in the same chat never counts as replacing the failure.
      `NOT EXISTS (SELECT 1 FROM runs n WHERE n."threadId" = r."threadId" AND (n."createdAt" > r."createdAt" OR (n."createdAt" = r."createdAt" AND n.id > r.id)) AND NOT (n.trigger = 'routine' AND (COALESCE(n."clientNonce", '') LIKE ? OR COALESCE(n."clientNonce", '') LIKE ?)))`,
      `NOT EXISTS (SELECT 1 FROM runs n WHERE n."retryOfRunId" = r.id)`,
      `n.status = 'completed' AND n."createdAt" > r."createdAt"`,
      `ORDER BY (f."routineId" IS NOT NULL OR f.trigger = 'routine') ASC, f."updatedAt" ASC, f.id ASC`,
    ]) {
      expect(failed).toContain(clause);
      expect(failed.indexOf(clause)).toBeLessThan(bound);
    }
    expect(f.raw("r.status = 'failed'")[0]!.values.at(-1)).toBe(NEEDS_YOU_FAILED_LIMIT + 1);
    const look = f.raw("r.status = 'completed'")[0]!;
    expect(look.text).toContain(`SELECT DISTINCT ON (r."botId", CASE WHEN e.notice IS NOT NULL THEN r.id END)`);
    expect(look.text).toContain(`(r."clientNonce" IS NULL OR r."clientNonce" NOT LIKE `);
    expect(look.values).toContain(`${ROUTINE_TEST_NONCE_PREFIX}%`);
    expect(look.text).toContain(`ORDER BY r."botId", CASE WHEN e.notice IS NOT NULL THEN r.id END, r."createdAt" DESC, r.id DESC ) l WHERE NOT EXISTS`);
    expect(look.text).toContain(`ORDER BY COALESCE(l.notice LIKE 'look:now:%', false) DESC, l."updatedAt" ASC, l.id ASC LIMIT ?`);
    expect(look.values.at(-1)).toBe(NEEDS_YOU_LOOK_LIMIT + 1);
  });

  it("opens and classifies every waiting ask before any cut: old questions never hide a newer approval", async () => {
    const questions = Array.from({ length: 50 }, (_, index) => waiting(`q${index}`, { updatedAt: ago((100 - index) * HOUR) }));
    const f = fake({
      waiting: [...questions, waiting("approval", { updatedAt: ago(1000) })],
      messages: [
        ...questions.map((run) => ({ runId: run.id, blocks: [{ kind: "ask", text: "Which date?", status: "pending" }] })),
        { runId: "approval", blocks: [{ kind: "ask", text: "Pay 30 €?", status: "pending", approvalEffectId: "e1" }] },
      ],
    });
    const { items, truncated } = await collect(f.client, scope, NOW);
    expect(items).toHaveLength(51);
    expect(items[0]).toMatchObject({ key: "run:approval", kind: "approval" });
    expect(truncated).toBe(false);
  });

  it("keeps both ends of a long wait: 300 old questions never hide a recent approval, nor 300 new ones an old approval", async () => {
    const ask = (runId: string, extra: Record<string, unknown> = {}) => ({ runId, blocks: [{ kind: "ask", text: "Which date?", status: "pending", ...extra }] });
    const old = Array.from({ length: 300 }, (_, index) => waiting(`old${index}`, { updatedAt: ago((1000 - index) * HOUR) }));
    const recent = [waiting("recent1", { updatedAt: ago(2 * 60_000) }), waiting("recent2", { updatedAt: ago(60_000) })];
    const f = fake({
      waiting: [...old, waiting("approval", { updatedAt: ago(5 * 60_000) }), ...recent],
      messages: [...[...old, ...recent].map((run) => ask(run.id)), ask("approval", { actions: [{ id: "allow-backup", label: "Pay" }] })],
    });
    const first = await collect(f.client, scope, NOW);
    expect(first.truncated).toBe(true);
    expect(first.items[0]).toMatchObject({ key: "run:approval", kind: "approval" });
    expect(first.items.map((item) => item.key)).toEqual(expect.arrayContaining(["run:recent1", "run:recent2", "run:old0"]));
    expect(first.items).toHaveLength(NEEDS_YOU_WAITING_LIMIT);

    const fresh = Array.from({ length: 300 }, (_, index) => waiting(`new${index}`, { updatedAt: ago((300 - index) * 60_000) }));
    const g = fake({
      waiting: [waiting("approval", { updatedAt: ago(900 * HOUR) }), ...fresh],
      messages: [...fresh.map((run) => ask(run.id)), ask("approval", { approvalEffectId: "e1" })],
    });
    const second = await collect(g.client, scope, NOW);
    expect(second.truncated).toBe(true);
    expect(second.items[0]).toMatchObject({ key: "run:approval", kind: "approval" });
    expect(second.items.map((item) => item.key)).toContain("run:new299");
  });

  it("says the list is incomplete when any source had more than its bound", async () => {
    const many = (count: number, make: (index: number) => Raw) => Array.from({ length: count }, (_, index) => make(index));
    const cases: Array<[string, Parameters<typeof fake>[0]]> = [
      ["answers", { waiting: many(NEEDS_YOU_WAITING_LIMIT + 1, (index) => waiting(`q${index}`)) }],
      ["takeovers", { waiting: many(NEEDS_YOU_TAKEOVER_LIMIT + 1, (index) => waiting(`t${index}`, { status: "waiting_takeover" })) }],
      ["failures", { failed: many(NEEDS_YOU_FAILED_LIMIT + 1, (index) => row(`f${index}`)) }],
      ["looks", { looks: many(NEEDS_YOU_LOOK_LIMIT + 1, (index) => row(`l${index}`)) }],
      ["forgotten", { forgotten: Array.from({ length: NEEDS_YOU_FORGOTTEN_LIMIT + 1 }, (_, index) => ({ botId: "b1", count: 1, oldest: ago((30 + index) * HOUR) })) }],
    ];
    for (const [name, data] of cases) {
      const result = await collect(fake(data).client, scope, NOW);
      expect(result.truncated, name).toBe(true);
    }
    const exact = await collect(fake({ failed: many(NEEDS_YOU_FAILED_LIMIT, (index) => row(`f${index}`)) }).client, scope, NOW);
    expect(exact).toMatchObject({ truncated: false });
    expect(exact.items).toHaveLength(NEEDS_YOU_FAILED_LIMIT);
    const full = await collect(fake({ waiting: many(NEEDS_YOU_WAITING_LIMIT, (index) => waiting(`q${index}`, { updatedAt: ago((index + 1) * HOUR) })) }).client, scope, NOW);
    expect(full).toMatchObject({ truncated: false });
    expect(full.items).toHaveLength(NEEDS_YOU_WAITING_LIMIT);
  });

  it("starts from what needs the person, so the 201st Mico is never hidden by a list of Micos", async () => {
    const bots = Array.from({ length: 300 }, (_, index) => ({ id: `b${index}`, name: `Mico ${index}`, color: "green" }));
    const f = fake({ bots, failed: [row("late", { botId: "b250", threadBotId: "b250" })] });
    const { items, truncated } = await collect(f.client, scope, NOW);
    expect(items.map((item) => [item.key, item.botName])).toEqual([["failed:late", "Mico 250"]]);
    expect(truncated).toBe(false);
    expect(f.prisma.bot.findMany).toHaveBeenCalledTimes(1);
    expect(f.prisma.bot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ["b250"] } }), take: 1 }));
  });

  it("drops an item whose Mico is no longer the caller's own when the names are read", async () => {
    const f = fake({ bots: [], failed: [row("gone")] });
    expect(await collect(f.client, scope, NOW)).toEqual({ items: [], truncated: false });
  });

  it("keeps the private Leadflow decision card in the chat: a question without text, its message not even opened", async () => {
    const f = fake({
      waiting: [waiting("lead", { checkpoint: "leadflow-wait:m1" })],
      messages: [{ runId: "lead", blocks: [{ kind: "ask", status: "pending", text: "Leadflow · LinkedIn\nHola Ana, ¿hablamos?",
        actions: [{ id: "auto", label: "Continuar con Ana" }, { id: "manual", label: "Responder yo" }, { id: "paused", label: "Pausar automatización" }] }] }],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items).toEqual([expect.objectContaining({ key: "run:lead", kind: "question", detail: null })]);
    expect(JSON.stringify(items)).not.toMatch(/LinkedIn|Hola/);
    expect(f.raw("FROM messages")).toHaveLength(0);
  });

  it("counts forgotten items per Mico in the query and titles each Mico by one row of its own", async () => {
    // The plain forgotten read (open loops turned off); the open-loop read has its own tests above.
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
    const f = fake({
      bots: [
        { id: "b1", name: "Ana", color: "green" },
        { id: "b2", name: "Leo", color: "blue" },
      ],
      forgotten: [
        { botId: "b1", count: 500, oldest: ago(90 * HOUR), title: "Old one" },
        { botId: "b2", count: 1, oldest: ago(50 * HOUR), title: "Renew domain" },
      ],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => [item.key, item.count, item.detail])).toEqual([
      [`forgotten:b1.${FP}`, 500, "Old one"],
      [`forgotten:b2.${FP}`, 1, "Renew domain"],
    ]);
    const [groups] = f.raw("GROUP BY s.\"botId\"");
    expect(groups!.text).toContain(`s.status IN ('open', 'parked') AND s."updatedAt" <= ?`);
    expect(groups!.values).toContainEqual(ago(24 * HOUR));
    expect(groups!.text).toContain(`ORDER BY MIN(s."updatedAt") ASC, s."botId" ASC LIMIT ?`);
    const [titles] = f.raw("SELECT DISTINCT ON (s.\"botId\")");
    expect(titles!.text).toContain(`ORDER BY s."botId", s."updatedAt" ASC, s.id ASC LIMIT ?`);
    expect(titles!.values.at(-1)).toBe(2);
  });

  // Review round 2, finding 1: the key names the exact set of forgotten items.
  it("keys a forgotten item by a fingerprint of its set computed in the query, and leaves out a row without one", async () => {
    const f = fake({
      bots: [{ id: "b1", name: "Ana", color: "green" }, { id: "b2", name: "Leo", color: "blue" }, { id: "b3", name: "Eva", color: "red" }],
      forgotten: [
        { botId: "b1", count: 2, oldest: ago(90 * HOUR), title: "Old one", fingerprint: "fedcba9876543210" },
        { botId: "b2", count: 2, oldest: ago(80 * HOUR), title: "No print", fingerprint: null },
        { botId: "b3", count: 2, oldest: ago(70 * HOUR), title: "Bad print", fingerprint: "NOT-HEX-AT-ALL!!" },
      ],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => item.key)).toEqual(["forgotten:b1.fedcba9876543210"]);
    const [groups] = f.raw("GROUP BY s.\"botId\"");
    expect(groups!.text).toContain(`left(md5(string_agg(s.id, ',' ORDER BY s.id)), 16) AS fingerprint`);
  });

  it("reads one ask per waiting run, in that run's own thread, with a stable tie-break", async () => {
    const f = fake({
      waiting: [waiting("a1"), waiting("q2", { threadId: "side1", ...sideThread })],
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

  it("reads no Mico when nothing needs the person", async () => {
    const f = fake({});
    expect(await collect(f.client, scope, NOW)).toEqual({ items: [], truncated: false });
    expect(f.prisma.bot.findMany).not.toHaveBeenCalled();
    expect(f.prisma.message.findMany).not.toHaveBeenCalled();
  });

  it("leaves answered looks out in the query, before its bound, so 200 answered looks never hide one that waits", async () => {
    const f = fake({ looks: [row("raised", { createdAt: ago(3 * HOUR), updatedAt: ago(3 * HOUR) })] });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => item.key)).toEqual(["look:raised"]);
    const look = f.raw("r.status = 'completed'")[0]!.text;
    const answered = `WHERE NOT EXISTS (SELECT 1 FROM runs p LEFT JOIN messages sm ON sm.id = p."sourceMessageId" WHERE p."threadId" = l."threadId"`;
    expect(look).toContain(answered);
    expect(look).toContain(`(p.trigger IN ('user', 'call_end') OR (p.trigger = 'follow_up' AND sm.role = 'user'))`);
    // Outside the one-look-per-Mico pick, so a Mico's newest look is still the one that counts.
    expect(look.indexOf(") l")).toBeLessThan(look.indexOf(answered));
    expect(look.indexOf(answered)).toBeLessThan(look.lastIndexOf("LIMIT"));
  });

  it("shows a waiting run whose message cannot be opened as a question without text, never as an approval", async () => {
    const f = fake({ waiting: [waiting("sealed"), waiting("ok", { updatedAt: ago(2 * HOUR) })],
      picked: [{ id: "m-sealed", runId: "sealed" }, { id: "m-ok", runId: "ok" }],
      // The unreadable message is left out by the read; the other is opened as usual.
      messages: [{ runId: "ok", blocks: [{ kind: "ask", text: "Which date?", status: "pending" }] }] });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => [item.key, item.kind, item.detail])).toEqual([
      ["run:ok", "question", "Which date?"],
      ["run:sealed", "question", null],
    ]);
    // Only a message that cannot be opened is left out; a database failure still fails the read.
    expect(isUnreadableMessageError(new ContentDecryptionError())).toBe(true);
    expect(isUnreadableMessageError(new SyntaxError("bad json"))).toBe(true);
    expect(isUnreadableMessageError(Object.assign(new Error("connection lost"), { code: "P1001" }))).toBe(false);
  });
});
