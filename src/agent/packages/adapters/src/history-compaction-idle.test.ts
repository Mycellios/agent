import type { AgentRuntime, BackgroundJob, JobPublisher } from "@mycellios/adapter-kit";
import { historyIdleCompactJobKey, parseBackgroundJob } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import {
  compactIdleHistory,
  IDLE_COMPACTION_DEFAULT_MIN_TOKENS,
  IDLE_COMPACTION_TOKEN_FLOOR,
  idleCompactionSettings,
  scheduleIdleCompaction,
} from "./history-compaction.js";

const ON = { MYCELLIOS_PROACTIVE_COMPACTION: "1" };

describe("idleCompactionSettings", () => {
  it("is off unless the operator turns it on", () => {
    expect(idleCompactionSettings({})).toBeNull();
    expect(idleCompactionSettings({ MYCELLIOS_PROACTIVE_COMPACTION: "0" })).toBeNull();
    expect(idleCompactionSettings({ MYCELLIOS_PROACTIVE_COMPACTION: "yes" })).toBeNull();
    expect(idleCompactionSettings({ MYCELLIOS_PROACTIVE_COMPACTION: " TRUE " })).not.toBeNull();
  });

  it("defaults inside the short prompt cache and keeps the delay within 4-50 minutes", () => {
    expect(idleCompactionSettings(ON)).toEqual({ idleMs: 4 * 60_000, minTokens: IDLE_COMPACTION_DEFAULT_MIN_TOKENS, museMinTokens: 15_600 });
    const idle = (minutes: string) => idleCompactionSettings({ ...ON, MYCELLIOS_PROACTIVE_COMPACTION_IDLE_MINUTES: minutes })?.idleMs;
    expect(idle("50")).toBe(50 * 60_000);
    expect(idle("30")).toBe(30 * 60_000);
    expect(idle("1")).toBe(4 * 60_000);
    expect(idle("600")).toBe(50 * 60_000);
    expect(idle("soon")).toBe(4 * 60_000);
    const tokens = (value: string) => idleCompactionSettings({ ...ON, MYCELLIOS_PROACTIVE_COMPACTION_MIN_TOKENS: value })?.minTokens;
    expect(tokens("60000")).toBe(60_000);
    expect(tokens("10")).toBe(IDLE_COMPACTION_TOKEN_FLOOR);
  });
});

function threadRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "thread-1",
    botId: "bot-1",
    taskBotId: null,
    spaceId: "space-1",
    userId: "user-1",
    contextStartSeq: 0,
    nextMessageSeq: 60,
    historyCompactedUpToSeq: null as number | null,
    historyCompactionSummary: null as string | null,
    historyCompactionGeneration: 2,
    externalConversationId: null,
    archivedAt: null,
    deleteAfter: null,
    ...overrides,
  };
}

describe("scheduleIdleCompaction", () => {
  const settings = { idleMs: 4 * 60_000, minTokens: 24_000 };

  it("replaces the thread's idle job with a fresh snapshot due after the idle delay", async () => {
    const thread = threadRow({ historyCompactedUpToSeq: 20, historyCompactionSummary: "Earlier work." });
    const prisma = { thread: { findUnique: vi.fn(async () => thread) } } as unknown as PrismaClient;
    const enqueued: BackgroundJob[] = [];
    const jobs = { enqueue: vi.fn(async (job: BackgroundJob) => void enqueued.push(job)) } as unknown as JobPublisher;
    expect(await scheduleIdleCompaction({ prisma, jobs }, "thread-1", settings, 1_000)).toBe(true);
    expect(enqueued).toEqual([{
      name: "history.compact",
      payload: { threadId: "thread-1", manual: { generation: 2, nextSeq: 60, cursor: 20 }, idle: true },
      replaceKey: historyIdleCompactJobKey("thread-1"),
      availableAt: new Date(1_000 + 4 * 60_000),
      maxAttempts: 1,
    }]);
    // Its own key never replaces or delays a due compaction of the same thread.
    expect(historyIdleCompactJobKey("thread-1")).not.toBe("history.compact:thread-1");
    // The worker keeps the idle marker when it parses the stored payload.
    expect(parseBackgroundJob("history.compact", enqueued[0]!.payload).payload).toEqual(enqueued[0]!.payload);
  });

  it("writes nothing while off, and skips short, archived, deleted or external threads", async () => {
    const findUnique = vi.fn();
    const jobs = { enqueue: vi.fn() } as unknown as JobPublisher;
    const prisma = { thread: { findUnique } } as unknown as PrismaClient;
    expect(await scheduleIdleCompaction({ prisma, jobs }, "thread-1", null)).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();
    for (const overrides of [
      { nextMessageSeq: 16 },
      { archivedAt: new Date() },
      { deleteAfter: new Date() },
      { externalConversationId: "external-1" },
      { historyCompactedUpToSeq: 50, historyCompactionSummary: "Most of it.", nextMessageSeq: 67 },
    ]) {
      findUnique.mockResolvedValueOnce(threadRow(overrides));
      expect(await scheduleIdleCompaction({ prisma, jobs }, "thread-1", settings)).toBe(false);
    }
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });
});

function idleHarness(options: { text: string; guardMatches?: boolean }) {
  const thread = threadRow();
  const messages = Array.from({ length: 60 }, (_, seq) => ({
    seq,
    role: seq % 2 === 0 ? "user" : "bot",
    blocks: [{ kind: "text", text: `${options.text} ${seq}` }],
  }));
  const findFirst = vi.fn(async (_args: unknown) => (options.guardMatches === false ? null : thread));
  const prisma = {
    thread: {
      findFirst,
      findUniqueOrThrow: vi.fn(async () => thread),
      updateMany: vi.fn(async (args: { data: { historyCompactedUpToSeq: number; historyCompactionSummary: string } }) => {
        thread.historyCompactedUpToSeq = args.data.historyCompactedUpToSeq;
        thread.historyCompactionSummary = args.data.historyCompactionSummary;
        return { count: 1 };
      }),
    },
    bot: { findFirst: vi.fn(async () => ({ id: "bot-1" })) },
    event: { findFirst: vi.fn(async () => null) },
    message: {
      findMany: vi.fn(async (args: { where: { seq: { gt: number } }; take?: number }) =>
        messages.filter((message) => message.seq > args.where.seq.gt).slice(0, args.take ?? messages.length)),
    },
  };
  const runtime = {
    describe: () => ({ id: "test", contractVersion: "1", adapterVersion: "1", capabilities: { streaming: true, compaction: true, tools: false, scripted: false } }),
    run: vi.fn<AgentRuntime["run"]>(async function* () {
      yield { type: "done", text: "Idle summary." };
    }),
  };
  const memoryProviders = { resolve: vi.fn(async () => null) };
  const deps = {
    prisma: prisma as unknown as PrismaClient,
    runtime: runtime as unknown as AgentRuntime,
    jobs: { enqueue: vi.fn() } as unknown as JobPublisher,
    memoryProviders,
    deploymentModelKey: "provider-key",
    deploymentModelConfigured: true,
  };
  return { thread, prisma, runtime, memoryProviders, deps, findFirst };
}

describe("compactIdleHistory", () => {
  const snapshot = { generation: 2, nextSeq: 60, cursor: null };
  const settings = { idleMs: 4 * 60_000, minTokens: IDLE_COMPACTION_TOKEN_FLOOR };

  it("compacts a large idle thread through the manual path and keeps the recent messages", async () => {
    const harness = idleHarness({ text: "the deployment plan covers several services and their rollout ".repeat(12) });
    expect(await compactIdleHistory(harness.deps, "thread-1", snapshot, settings)).toBe("compacted");
    // The snapshot guard: same messages, cursor and generation, idle runs and queue.
    expect(harness.findFirst.mock.calls[0]![0]).toEqual({
      where: expect.objectContaining({
        id: "thread-1", nextMessageSeq: 60, historyCompactionGeneration: 2, historyCompactedUpToSeq: null,
        runs: { none: { status: { in: expect.arrayContaining(["running", "queued"]) } } },
        messages: { none: { steeringMessages: { some: { originTrigger: "queued_user", claimedAt: null } } } },
      }),
      select: expect.anything(),
    });
    expect(harness.runtime.run).toHaveBeenCalledOnce();
    const [request] = harness.runtime.run.mock.calls[0]!;
    expect(request.usageOperationKind).toBe("compaction");
    expect(request.model.maxTokens).toBeLessThanOrEqual(2048);
    // The manual path keeps eight messages verbatim and never exports to semantic memory.
    expect(harness.thread.historyCompactedUpToSeq).toBeLessThanOrEqual(60 - 1 - 8);
    expect(harness.thread.historyCompactionSummary).toBe("Idle summary.");
    expect(harness.memoryProviders.resolve).not.toHaveBeenCalled();
  });

  it("checks Muse-only admission before scheduling and again before reading messages", async () => {
    const config = idleCompactionSettings({ MYCELLIOS_PROACTIVE_COMPACTION: "muse" });
    const harness = idleHarness({ text: "long ".repeat(500) });
    const jobs = { enqueue: vi.fn() } as unknown as JobPublisher;
    const prisma = { thread: { findUnique: vi.fn(async () => harness.thread) } } as unknown as PrismaClient;
    expect(await scheduleIdleCompaction({ prisma, jobs, modelId: "other" }, "thread-1", config)).toBe(false);
    expect(prisma.thread.findUnique).not.toHaveBeenCalled();
    expect(await scheduleIdleCompaction({ prisma, jobs, modelId: "mycellios/managed/vast/muse" }, "thread-1", config)).toBe(true);
    Object.assign(harness.thread, { runs: [{ modelId: "other", status: "completed" }] });
    expect(await compactIdleHistory(harness.deps, "thread-1", snapshot, config)).toBe("stale");
    expect(harness.prisma.message.findMany).not.toHaveBeenCalled();
    expect(harness.runtime.run).not.toHaveBeenCalled();
  });

  it("prepares an idle Muse summary at 65% without lowering an explicit operator minimum", async () => {
    for (const [modelId, status, minimum, expected] of [
      ["mycellios/managed/vast/muse", "completed", "", "compacted"],
      ["mycellios/managed/vast/muse", "failed", "", "small"],
      ["mycellios/managed/vast/muse", "completed", "24000", "small"],
      ["other", "completed", "", "small"],
    ] as const) {
      const harness = idleHarness({ text: " test".repeat(200) });
      Object.assign(harness.thread, { runs: [{ modelId, status }] });
      const config = idleCompactionSettings({ ...ON, MYCELLIOS_PROACTIVE_COMPACTION_MIN_TOKENS: minimum });
      expect(await compactIdleHistory(harness.deps, "thread-1", snapshot, config)).toBe(expected);
      expect(harness.runtime.run).toHaveBeenCalledTimes(expected === "compacted" ? 1 : 0);
    }
  });

  it("spends no model call below the token threshold, on a stale snapshot or while off", async () => {
    const small = idleHarness({ text: "ok" });
    expect(await compactIdleHistory(small.deps, "thread-1", snapshot, settings)).toBe("small");
    const stale = idleHarness({ text: "long ".repeat(500), guardMatches: false });
    expect(await compactIdleHistory(stale.deps, "thread-1", snapshot, settings)).toBe("stale");
    const off = idleHarness({ text: "long ".repeat(500) });
    expect(await compactIdleHistory(off.deps, "thread-1", snapshot, null)).toBe("disabled");
    expect(off.findFirst).not.toHaveBeenCalled();
    for (const harness of [small, stale, off]) expect(harness.runtime.run).not.toHaveBeenCalled();
  });
});
