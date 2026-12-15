import { PROACTIVE_LOOK_SOURCE, ROUTINE_TEST_NONCE_PREFIX } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { collectNeedsYou } from "./needs-you.js";

const scope = { spaceId: "s1", userId: "u1" };
const NOW = new Date("2026-12-15T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

type Run = { id: string; botId: string; threadId: string; status: string; updatedAt: Date; createdAt?: Date;
  routineId?: string | null; routine?: { name: string } | null; clientNonce?: string | null };

/**
 * Answers each read with the rows given for it. The where clauses are kept so the tests can check
 * that every read is scoped to the caller; the in-memory rows stand for what Postgres would return.
 */
function fake(data: {
  bots?: Array<{ id: string; name: string; color: string; thread: { id: string } | null }>;
  waiting?: Run[];
  messages?: Array<{ runId: string; blocks: unknown }>;
  failed?: Run[];
  looks?: Run[];
  latestByThread?: Array<{ threadId: string; at: Date }>;
  retries?: string[];
  completedByRoutine?: Array<{ routineId: string; at: Date }>;
  replies?: Array<{ threadId: string; at: Date }>;
  scratchpad?: Array<{ id: string; botId: string; title: string; updatedAt: Date }>;
}) {
  const bots = data.bots ?? [{ id: "b1", name: "Ana", color: "green", thread: { id: "main1" } }];
  const prisma = {
    bot: { findMany: vi.fn(async () => bots) },
    run: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.retryOfRunId) return (data.retries ?? []).map((retryOfRunId) => ({ retryOfRunId }));
        if (where.status === "failed") return data.failed ?? [];
        if (where.status === "completed") return data.looks ?? [];
        return data.waiting ?? [];
      }),
      groupBy: vi.fn(async ({ by, where }: { by: string[]; where: Record<string, unknown> }) => {
        if (by[0] === "routineId") return (data.completedByRoutine ?? []).map((row) => ({ routineId: row.routineId, _max: { createdAt: row.at } }));
        if (where.AND) return (data.replies ?? []).map((row) => ({ threadId: row.threadId, _max: { createdAt: row.at } }));
        return (data.latestByThread ?? []).map((row) => ({ threadId: row.threadId, _max: { createdAt: row.at } }));
      }),
    },
    message: { findMany: vi.fn(async () => data.messages ?? []) },
    scratchpadItem: { findMany: vi.fn(async () => data.scratchpad ?? []) },
  };
  return { prisma, client: prisma as unknown as PrismaClient };
}

const run = (id: string, patch: Partial<Run> = {}): Run => ({ id, botId: "b1", threadId: "main1", status: "waiting_input", updatedAt: ago(HOUR), ...patch });

describe("merged Needs you list", () => {
  it("merges every source into one ranked list that names the Mico and the chat", async () => {
    const f = fake({
      waiting: [
        run("q1", { threadId: "side1", updatedAt: ago(2 * HOUR) }),
        run("a1", { updatedAt: ago(HOUR) }),
        run("t1", { status: "waiting_takeover", updatedAt: ago(3 * HOUR) }),
      ],
      messages: [
        { runId: "q1", blocks: [{ kind: "text", text: "context" }, { kind: "ask", text: "Which **date** works?", status: "pending" }] },
        { runId: "a1", blocks: [{ kind: "ask", text: "Send 300 € to Bob?", status: "pending", approvalEffectId: "eff1" }] },
      ],
      failed: [
        run("f1", { status: "failed", threadId: "side2", createdAt: ago(4 * HOUR), updatedAt: ago(4 * HOUR) }),
        run("f2", { status: "failed", threadId: "routine-thread", routineId: "r1", routine: { name: "Morning digest" }, createdAt: ago(5 * HOUR), updatedAt: ago(5 * HOUR) }),
      ],
      looks: [run("l1", { status: "completed", createdAt: ago(6 * HOUR), updatedAt: ago(6 * HOUR) })],
      scratchpad: [
        { id: "s1", botId: "b1", title: "Send the invoice", updatedAt: ago(72 * HOUR) },
        { id: "s2", botId: "b1", title: "Call the bank", updatedAt: ago(30 * HOUR) },
      ],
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
      waiting: [run("secret"), run("plan"), run("nothing")],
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

  it("reads only the caller's own Micos and never a member's turn, a member's chat or an outside chat", async () => {
    const f = fake({ waiting: [run("q1")], failed: [run("f1", { status: "failed", createdAt: ago(HOUR) })], looks: [run("l1", { status: "completed", createdAt: ago(HOUR) })] });
    await collectNeedsYou(f.client, scope, NOW);
    expect(f.prisma.bot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { spaceId: "s1", userId: "u1", archivedAt: null } }));
    const ownThread = { userId: "u1", externalConversationId: null, memberUserId: null, archivedAt: null, deleteAfter: null };
    for (const [args] of f.prisma.run.findMany.mock.calls) {
      const where = (args as { where: Record<string, unknown> }).where;
      if (where.retryOfRunId) continue;
      expect(where).toMatchObject({ spaceId: "s1", userId: "u1", botId: { in: ["b1"] }, thread: ownThread });
      if (where.status !== "completed") expect(where.OR).toEqual([{ requestedByUserId: null }, { requestedByUserId: "u1" }]);
    }
    expect(f.prisma.run.findMany.mock.calls.find(([args]) => (args as { where: { status?: string } }).where.status === "completed")?.[0])
      .toMatchObject({ where: { routine: { createdByTokenName: PROACTIVE_LOOK_SOURCE, spaceId: "s1", userId: "u1" } } });
    expect(f.prisma.scratchpadItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ spaceId: "s1", userId: "u1", botId: { in: ["b1"] } }) }));
    // Every read is bounded.
    for (const [args] of [...f.prisma.run.findMany.mock.calls, ...f.prisma.scratchpadItem.findMany.mock.calls, ...f.prisma.bot.findMany.mock.calls]) {
      const read = args as { take?: number; where: Record<string, unknown> };
      if (!read.where.retryOfRunId) expect(read.take).toBeGreaterThan(0);
    }
  });

  it("reads nothing else when the person has no Micos here", async () => {
    const f = fake({ bots: [] });
    expect(await collectNeedsYou(f.client, scope, NOW)).toEqual([]);
    expect(f.prisma.run.findMany).not.toHaveBeenCalled();
    expect(f.prisma.scratchpadItem.findMany).not.toHaveBeenCalled();
  });

  it("drops failures that a later turn, a retry or a later completed routine run replaced", async () => {
    const failed = [
      run("later", { status: "failed", threadId: "t-later", createdAt: ago(5 * HOUR) }),
      run("retried", { status: "failed", threadId: "t-retried", createdAt: ago(5 * HOUR) }),
      run("routine-ok", { status: "failed", threadId: "t-routine", routineId: "r1", routine: { name: "Digest" }, createdAt: ago(5 * HOUR) }),
      run("stands", { status: "failed", threadId: "t-stands", createdAt: ago(5 * HOUR) }),
    ];
    const f = fake({
      failed,
      latestByThread: [{ threadId: "t-later", at: ago(HOUR) }, { threadId: "t-stands", at: ago(5 * HOUR) }],
      retries: ["retried"],
      completedByRoutine: [{ routineId: "r1", at: ago(HOUR) }],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items.map((item) => item.key)).toEqual(["failed:stands"]);
  });

  it("lists a raised look until the person starts a turn in that chat, and never a Run now", async () => {
    const looks = [
      run("newest-test", { status: "completed", clientNonce: `${ROUTINE_TEST_NONCE_PREFIX}x`, createdAt: ago(HOUR) }),
      run("raised", { status: "completed", createdAt: ago(3 * HOUR) }),
      run("older", { status: "completed", createdAt: ago(9 * HOUR) }),
    ];
    const unanswered = await collectNeedsYou(fake({ looks, replies: [{ threadId: "main1", at: ago(5 * HOUR) }] }).client, scope, NOW);
    expect(unanswered.map((item) => item.key)).toEqual(["look:raised"]);
    const answered = await collectNeedsYou(fake({ looks, replies: [{ threadId: "main1", at: ago(2 * HOUR) }] }).client, scope, NOW);
    expect(answered).toEqual([]);
  });

  it("groups forgotten items per Mico and ignores items touched within the day", async () => {
    const f = fake({
      bots: [
        { id: "b1", name: "Ana", color: "green", thread: { id: "main1" } },
        { id: "b2", name: "Leo", color: "blue", thread: { id: "main2" } },
      ],
      scratchpad: [
        { id: "x", botId: "b2", title: "Renew domain", updatedAt: ago(50 * HOUR) },
        { id: "y", botId: "b1", title: "Fresh", updatedAt: ago(2 * HOUR) },
      ],
    });
    const items = await collectNeedsYou(f.client, scope, NOW);
    expect(items).toEqual([expect.objectContaining({ key: "forgotten:b2", botName: "Leo", count: 1, detail: "Renew domain" })]);
  });
});
