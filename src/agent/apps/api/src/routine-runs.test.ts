import type { Actor } from "@mycellios/contracts";
import { RoutineHistorySchema } from "@mycellios/contracts";
import {
  PC_AWAY_EXPIRED_MESSAGE,
  PC_AWAY_SKIPPED_MESSAGE,
  runFailureError,
  USAGE_LIMIT_SKIPPED_MESSAGE,
} from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { listRoutineRuns } from "./routine-runs.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@mycellios.test",
  isDeploymentOwner: false,
};
const at = new Date("2026-01-02T12:00:00Z");
function fixture() {
  const routine = vi.fn().mockResolvedValue({ botId: "bot-1" });
  const runs = vi.fn().mockResolvedValue([]);
  const messages = vi.fn().mockResolvedValue([]);
  const prisma = {
    routine: { findFirst: routine },
    run: { findMany: runs },
    $queryRaw: messages,
  } as unknown as PrismaClient;
  return { prisma, routine, runs, messages };
}
describe("routine history", () => {
  it("refuses missing, foreign or archived routines before reading runs", async () => {
    const { prisma, routine, runs, messages } = fixture();
    routine.mockResolvedValue(null);
    await expect(listRoutineRuns(prisma, actor, "routine-1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(routine).toHaveBeenCalledWith({
      where: {
        id: "routine-1",
        spaceId: actor.spaceId,
        userId: actor.userId,
        bot: { archivedAt: null },
      },
      select: { botId: true, watch: true },
    });
    expect(runs).not.toHaveBeenCalled();
    expect(messages).not.toHaveBeenCalled();
  });
  it("returns a bounded, newest-first history including silent, failed and queued runs", async () => {
    const { prisma, runs, messages } = fixture();
    runs.mockResolvedValue(
      ["completed", "failed", "queued"].map((status, i) => ({
        id: `run-${i}`,
        botId: "bot-1",
        threadId: "thread-1",
        thread: { groupId: i === 1 ? "group-1" : null },
        status,
        error: "504: request timed out",
        createdAt: at,
        startedAt: status === "queued" ? null : at,
        completedAt: status === "queued" ? null : new Date(at.getTime() + 82_000),
      })),
    );
    messages.mockResolvedValue([{ id: "reply-new", runId: "run-1", threadId: "thread-1" }]);
    const history = await listRoutineRuns(prisma, actor, "routine-1");
    expect(RoutineHistorySchema.parse(history)).toEqual(history);
    expect(history.runs.map((row) => row.messageId)).toEqual([null, "reply-new", null]);
    expect(history.runs.map((row) => row.groupId)).toEqual([null, "group-1", null]);
    expect(history.runs[2]?.startedAt).toBeNull();
    expect(history.runs.map((row) => row.error)).toEqual([null, "504: request timed out", null]);
    expect(runs).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ error: true }) }),
    );
    expect(runs).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          routineId: "routine-1",
          botId: "bot-1",
          spaceId: actor.spaceId,
          userId: actor.userId,
        },
        take: 101,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
    const sql = messages.mock.calls[0]?.[0];
    expect(sql.sql).toContain('DISTINCT ON (m."runId")');
    expect(sql.sql).toContain('r."threadId" = m."threadId"');
    expect(sql.values).toEqual([
      "run-0",
      "run-1",
      "run-2",
      actor.spaceId,
      actor.userId,
      actor.spaceId,
      actor.userId,
    ]);
  });
  it("bounds stored errors, keeping a reason the run reported (up to 500 characters) whole", async () => {
    const { prisma, runs } = fixture();
    const error = "x".repeat(600);
    runs.mockResolvedValue([
      {
        id: "failed-run",
        botId: "bot-1",
        threadId: "thread-1",
        thread: { groupId: null },
        status: "failed",
        error,
        createdAt: at,
        startedAt: at,
        completedAt: at,
      },
    ]);
    const history = await listRoutineRuns(prisma, actor, "routine-1");
    expect(history.runs[0]?.error).toBe(`${"x".repeat(500)}…`);
    expect(history.runs[0]?.error).toBe(
      runFailureError({ type: "run.failed", payload: { error } }, 500),
    );
    const reason = "The supplier site answered 503 three times; nothing was checked.".padEnd(480, ".");
    runs.mockResolvedValue([
      { id: "reported", botId: "bot-1", threadId: "thread-1", thread: { groupId: null },
        status: "failed", error: reason, createdAt: at, startedAt: at, completedAt: at },
    ]);
    expect((await listRoutineRuns(prisma, actor, "routine-1")).runs[0]?.error).toBe(reason);
  });
  it("does not confuse a database failure with an empty history", async () => {
    const { prisma, runs, messages } = fixture();
    runs.mockRejectedValue(new Error("database unavailable"));
    await expect(listRoutineRuns(prisma, actor, "routine-1")).rejects.toThrow(
      "database unavailable",
    );
    expect(messages).not.toHaveBeenCalled();
  });
  it("skips the message query when the routine has never run", async () => {
    const { prisma, messages } = fixture();
    await expect(listRoutineRuns(prisma, actor, "routine-1")).resolves.toEqual({
      runs: [],
      nextCursor: null,
    });
    expect(messages).not.toHaveBeenCalled();
  });
  it("pages all history using stable timestamp/id boundaries without including the lookahead row", async () => {
    const { prisma, runs } = fixture();
    runs.mockResolvedValue(
      Array.from({ length: 101 }, (_, i) => ({
        id: `run-${String(200 - i).padStart(3, "0")}`,
        botId: "bot-1",
        threadId: "thread-1",
        thread: { groupId: null },
        status: "completed",
        createdAt: at,
        startedAt: at,
        completedAt: at,
      })),
    );
    const first = await listRoutineRuns(prisma, actor, "routine-1");
    expect(first.runs).toHaveLength(100);
    expect(first.nextCursor).toEqual({ id: "run-101", createdAt: at.toISOString() });
    runs.mockResolvedValue([]);
    const next = await listRoutineRuns(prisma, actor, "routine-1", first.nextCursor!);
    expect(next).toEqual({ runs: [], nextCursor: null });
    expect(runs).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          routineId: "routine-1",
          botId: "bot-1",
          spaceId: actor.spaceId,
          userId: actor.userId,
          OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: "run-101" } }],
        },
      }),
    );
  });
  it("labels each run by what started it, and marks quiet, late and missed runs", async () => {
    const { prisma, runs } = fixture();
    const scheduledFor = "2026-01-02T08:00:00.000Z";
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, botId: "bot-1", threadId: "thread-1", thread: { groupId: null, taskBotId: "bot-1" },
      status: "completed", error: null, createdAt: at, startedAt: at, completedAt: at,
      trigger: "routine", clientNonce: null, retryOfRunId: null, quiet: false, missedRuns: 0, missedReason: null,
      ...extra,
    });
    runs.mockResolvedValue([
      row("timer", { clientNonce: `routine-timer:routine-1:${scheduledFor}`, quiet: true, missedRuns: 3, missedReason: "offline" }),
      row("manual", { clientNonce: "routine-test:abc" }),
      row("script", { clientNonce: "routine-test:local:n1" }),
      row("mention", { clientNonce: "routine-test:routine-mention:n2:routine-1" }),
      row("hook", { trigger: "webhook", clientNonce: "webhook:bot-1:digest" }),
      row("github", { trigger: "webhook", clientNonce: "github:bot-1:digest" }),
      row("retry", { retryOfRunId: "timer", missedRuns: 1, missedReason: "busy" }),
      row("once", {}),
    ]);
    const history = RoutineHistorySchema.parse(await listRoutineRuns(prisma, actor, "routine-1"));
    expect(history.runs.map((run) => run.source)).toEqual([
      "schedule", "manual", "script", "chat", "webhook", "github", "retry", "schedule",
    ]);
    expect(history.runs[0]).toMatchObject({
      quiet: true,
      scheduledFor,
      missed: { count: 3, reason: "offline" },
      taskThreadId: "thread-1",
    });
    expect(history.runs[1]).toMatchObject({ quiet: false, scheduledFor: null, missed: null });
    expect(history.runs[6]?.missed).toEqual({ count: 1, reason: "busy" });
  });
  it("marks runs waiting for their away PC and runs skipped because of it", async () => {
    const { prisma, runs } = fixture();
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, botId: "bot-1", threadId: "thread-1", thread: { groupId: null, taskBotId: "bot-1" },
      status: "queued", error: null, createdAt: at, startedAt: null, completedAt: null,
      trigger: "routine", clientNonce: null, retryOfRunId: null, waitingForDevice: null,
      ...extra,
    });
    runs.mockResolvedValue([
      row("waiting", { waitingForDevice: "home-key" }),
      row("queued", {}),
      row("skipped", { status: "cancelled", error: PC_AWAY_SKIPPED_MESSAGE, completedAt: at }),
      row("expired", { status: "cancelled", error: PC_AWAY_EXPIRED_MESSAGE, completedAt: at }),
      row("stopped", { status: "cancelled", error: null, completedAt: at }),
    ]);
    const history = RoutineHistorySchema.parse(await listRoutineRuns(prisma, actor, "routine-1"));
    expect(history.runs.map((run) => run.waitingForPc)).toEqual([true, false, false, false, false]);
    expect(history.runs.map((run) => run.skippedPcAway)).toEqual([false, false, true, true, false]);
    expect(runs).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ waitingForDevice: true }) }),
    );
  });
  it("marks runs waiting for a usage limit's reset and runs skipped at a limit", async () => {
    const { prisma, runs } = fixture();
    const reset = new Date("2026-01-02T17:00:00Z");
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, botId: "bot-1", threadId: "thread-1", thread: { groupId: null, taskBotId: "bot-1" },
      status: "queued", error: null, createdAt: at, startedAt: at, completedAt: null,
      trigger: "routine", clientNonce: null, retryOfRunId: null, waitingForDevice: null,
      wakeAt: null, limitResetAt: null, ...extra,
    });
    runs.mockResolvedValue([
      row("waiting", { wakeAt: new Date(reset.getTime() + 60_000), limitResetAt: reset, missedRuns: 2, missedReason: "usage_limit" }),
      // Started again after the reset: the record stays, the wait is over.
      row("resumed", { status: "running", limitResetAt: reset }),
      row("skipped", { status: "cancelled", error: USAGE_LIMIT_SKIPPED_MESSAGE, completedAt: at, limitResetAt: reset }),
      row("stopped", { status: "cancelled", error: null, completedAt: at }),
    ]);
    const history = RoutineHistorySchema.parse(await listRoutineRuns(prisma, actor, "routine-1"));
    expect(history.runs.map((run) => run.waitingForLimitUntil)).toEqual([reset.toISOString(), undefined, undefined, undefined]);
    expect(history.runs.map((run) => run.skippedUsageLimit)).toEqual([false, false, true, false]);
    expect(history.runs[0]?.missed).toEqual({ count: 2, reason: "usage_limit" });
    expect(runs).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ wakeAt: true, limitResetAt: true }) }),
    );
  });
  it("labels a run of a watching routine without a schedule nonce as a detected change", async () => {
    const { prisma, routine, runs } = fixture();
    routine.mockResolvedValue({ botId: "bot-1", watch: { kind: "command", command: "echo 1" } });
    runs.mockResolvedValue([
      { id: "watch-run", botId: "bot-1", threadId: "thread-1", thread: { groupId: null },
        status: "completed", error: null, createdAt: at, startedAt: at, completedAt: at,
        trigger: "routine", clientNonce: null, retryOfRunId: null },
    ]);
    expect((await listRoutineRuns(prisma, actor, "routine-1")).runs[0]?.source).toBe("watch");
  });
  it("keeps the group destination of a routine execution", async () => {
    const { prisma, runs, messages } = fixture();
    runs.mockResolvedValue([
      {
        id: "group-run",
        botId: "bot-1",
        threadId: "group-thread",
        thread: { groupId: "group-1" },
        status: "completed",
        createdAt: at,
        startedAt: at,
        completedAt: at,
      },
    ]);
    messages.mockResolvedValue([
      { id: "group-reply", runId: "group-run", threadId: "group-thread" },
    ]);
    const history = await listRoutineRuns(prisma, actor, "routine-1");
    expect(RoutineHistorySchema.parse(history).runs[0]).toMatchObject({
      groupId: "group-1",
      messageId: "group-reply",
    });
  });
});

it("retains daily summary consent across a token refresh at setup and at runtime", async () => {
  const { McpOAuthBroker, McpSession } = await import("@mycellios/adapters");
  const { routinePrivateSourceRoutes } = await import("./routine-private-source.js");
  const { privateRoutineSummary } = await import("../../../packages/adapters/src/routine-private-source.js");
  const scope = { userId: actor.userId, spaceId: actor.spaceId, botId: "bot-1", routineId: "r" };
  const server = {
    id: "s", ...scope, endpoint: "https://example.invalid/mcp", enabled: true, secretId: "old",
    transport: "streamable_http", revision: 1, memoryConnection: null, networkId: null,
  };
  const routine = { botId: scope.botId, active: true, watch: null, messageProvider: null };
  const grant = { ...scope, serverId: server.id, serverRevision: 1, createdAt: new Date(0) };
  const upsert = vi.fn();
  const db = {
    routine: { findFirst: async () => routine },
    mcpServer: { findFirst: async ({ where }: { where: { secretId?: unknown; revision?: number } }) =>
      (typeof where.secretId === "string" && where.secretId !== server.secretId) ||
      (where.revision && where.revision !== server.revision) ? null : { ...server } },
    routinePrivateSource: { upsert, findFirst: async () => ({ ...grant, routine, server: { ...server } }) },
    $queryRaw: async () => [],
    $transaction: (fn: (tx: unknown) => Promise<void>) => fn(db),
  };
  const expiredProvider = { tokens: async () => {
    server.secretId += "-renewed";
    return {};
  }};
  const broker = { statusFor: async () => "connected", providerFor: async () => expiredProvider };
  const handler = (callback: unknown) => callback;
  const routes = routinePrivateSourceRoutes({
    deps: { prisma: db }, mcpOAuth: broker,
    authed: { routines: { privateSources: { handler }, setPrivateSource: { handler } } },
  } as never);
  const bind = routes.setPrivateSource as unknown as (args: unknown) => Promise<unknown>;
  const signal = new AbortController().signal;
  const run = () => privateRoutineSummary(db as never, {} as never, {
    ...scope, threadId: "thread", createdAt: new Date(),
  }, signal);
  try {
    vi.spyOn(McpOAuthBroker.prototype, "providerFor").mockResolvedValue(expiredProvider as never);
    vi.spyOn(McpSession.prototype, "connectRemote").mockResolvedValue({ transport: "streamable-http", usedFallback: false });
    vi.spyOn(McpSession.prototype, "close").mockResolvedValue();
    vi.spyOn(McpSession.prototype, "listTools").mockResolvedValue({ tools: [{
      name: "daily_summary_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true },
    }] });
    const read = vi.spyOn(McpSession.prototype, "callTool").mockResolvedValue({
      content: [], structuredContent: { at: new Date().toISOString(), gaps: [], critical: 3, high: null },
    });
    const input = { routineId: "r", serverId: "s", revision: 1 };
    const context = { actor, sessionId: "owner" };
    await expect(bind({ context, input })).resolves.toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledOnce();
    expect(server.secretId).toBe("old-renewed");
    expect(await run()).toContain('"critical":3');
    expect(server.secretId).toBe("old-renewed-renewed");
    server.revision++;
    await expect(bind({ context, input })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await run()).toContain("unavailable");
    expect(read).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});
