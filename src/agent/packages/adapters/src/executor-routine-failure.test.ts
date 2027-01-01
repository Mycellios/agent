import type { PrismaClient as AdmissionPrismaClient } from "@mycellios/db";
import type { NotificationMessage } from "@mycellios/adapter-kit";
import { ModelAccountError, ModelOutputError, SandboxRateLimitError, TransientModelError } from "@mycellios/adapter-kit";
import type * as DbModule from "@mycellios/db";
import { countUnreadInboxChats } from "@mycellios/db";
import { MODEL_OUTPUT_LIMIT_ERROR, modelFallbackFailure, PENDING_REVIEW_SOURCE, PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import { createRunExecutor } from "./executor.js";

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  acquireDedicatedScreenLeaseFence: async () => null,
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
}));

vi.mock("@mycellios/db", async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  claimMicoRun: vi.fn(async (prisma: AdmissionPrismaClient, _run: unknown, where: unknown, data: unknown) =>
    prisma.run.updateMany({ where, data } as Parameters<AdmissionPrismaClient["run"]["updateMany"]>[0])),

  countUnreadInboxChats: vi.fn(),
}));

const NOW = new Date("2026-03-02T09:00:00.000Z");
const MINUTE = 60_000;

interface Scenario {
  error: Error;
  trigger?: string;
  retryOfRunId?: string | null;
  routineNotify?: boolean;
  notifyOnFinish?: boolean;
  nextRunAt?: Date | null;
  toolCalls?: number;
  progress?: boolean;
  streamed?: boolean;
  switchSnapshot?: boolean;
  otherOwner?: boolean;
  botMessages?: number;
  retryEnqueueFails?: boolean;
  unreadChats?: number;
  badgeFails?: boolean;
  switchToBackup?: { provider: string; modelId: string };
  personalKey?: boolean;
  pinnedTo?: { provider: string; modelId: string };
  /** Tries already made, including the failed one; the default has used them all up. */
  attempts?: number;
  /** The run goes back to the queue instead of failing. */
  recovers?: boolean;
  /** The routine's provenance (a managed routine's source, no credential behind it). */
  routineSource?: string;
}

async function failRun(scenario: Scenario) {
  vi.mocked(countUnreadInboxChats).mockImplementation(async () => {
    if (scenario.badgeFails) throw new Error("count unavailable");
    return scenario.unreadChats ?? 0;
  });
  const trigger = scenario.trigger ?? "routine";
  const run = {
    id: "run-1",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    spaceId: "space-1",
    userId: "user-1",
    status: "queued",
    trigger,
    routineId: trigger === "routine" ? "routine-1" : null,
    retryOfRunId: scenario.retryOfRunId ?? null,
    leaseFence: 0,
    ...(scenario.pinnedTo
      ? {
          modelPinned: true,
          modelProvider: scenario.pinnedTo.provider,
          modelId: scenario.pinnedTo.modelId,
        }
      : {}),
  };
  const runtimeRun = vi.fn(async function* (request: {
    onModelChange?: (provider: string, modelId: string, connectionId?: string, checkpoint?: string) => Promise<void>;
  }) {
    if (scenario.progress) yield { type: "progress", activity: true, text: "Trying a backup" };
    if (scenario.streamed) yield { type: "text", text: "Partial answer" };
    const backup = scenario.switchToBackup;
    if (backup) await request.onModelChange?.(backup.provider, backup.modelId, undefined,
      scenario.switchSnapshot ? JSON.stringify({ messages: [], restartInterrupted: true }) : undefined);
    throw scenario.error;
  });
  const prisma = {
    botSkillPin: { findMany: vi.fn(async () => []) },

    user: {
      findUniqueOrThrow: async () => ({ micoDefaults: {} }),
      findUnique: vi.fn(async () => ({ micoDefaults: {}, automaticModel: false })),
    },
    run: {
      findMany: vi.fn(async () => []),

      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async () => ({
        bot: { notifyOnFinish: scenario.notifyOnFinish ?? true },
        thread: { groupId: null },
      })),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(run, data);
        return { count: 1 };
      }),
    },
    routine: {
      findUnique: vi.fn(async () => ({
        notify: scenario.routineNotify ?? true,
        ...(scenario.routineSource
          ? { spaceId: "space-1", userId: "user-1", botId: "bot-1", createdByTokenName: scenario.routineSource, createdByTokenId: null }
          : {}),
        nextRunAt:
          scenario.nextRunAt === undefined
            ? new Date(NOW.getTime() + 24 * 60 * MINUTE)
            : scenario.nextRunAt,
      })),
    },
    chatGroup: { findMany: vi.fn(async () => []) },
    event: { count: vi.fn(async () => scenario.toolCalls ?? 0) },
    bot: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.botId,
        userId: scenario.otherOwner ? "other" : run.userId,
        spaceId: run.spaceId,
        name: "Assistant",
        title: "Assistant",
        description: "Test assistant",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        computerId: "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: { id: "computer-1", scope: "dedicated" },
      })),
      findMany: vi.fn(async () => []),
    },
    attempt: {
      findMany: vi.fn(async () => []),

      create: vi.fn(async () => ({ id: "attempt-1" })),
      count: vi.fn(async () => scenario.attempts ?? 5),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.threadId,
        userId: run.userId,
        spaceId: run.spaceId,
        groupId: null,
        historyCompactionSummary: null,
        historyCompactedUpToSeq: null,
        nextMessageSeq: 1,
      })),
    },
    message: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => scenario.botMessages ?? 0),
    },
    task: { findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Sweep the inbox" })) },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    steeringMessage: { findFirst: vi.fn(async () => null) },
    connection: { findMany: vi.fn(async () => []) },
    userModelPreference: { findFirst: vi.fn(async () => null) },
    spaceSettingOverride: { findUnique: vi.fn(async () => null) },
    userModelRoleChoice: {
      findMany: vi.fn(async ({ where }: { where: { role: string } }) =>
        where.role !== "main"
          ? []
          : scenario.personalKey
            ? [
                {
                  provider: "openrouter",
                  modelId: "deepseek/deepseek-v4-flash-0731",
                  credentialId: "personal",
                  position: 0,
                  thinkingLevel: null,
                },
              ]
            : scenario.switchToBackup
              ? [{ ...scenario.switchToBackup, position: 1, thinkingLevel: null }]
              : [],
      ),
    },
    secret: {
      findFirst: vi.fn(async () =>
        scenario.personalKey ? { id: "personal-secret", ciphertext: "fixture-ciphertext" } : null,
      ),
    },
    userModelCredential: {
      findFirst: vi.fn(async () =>
        scenario.personalKey
          ? {
              id: "personal",
              provider: "openrouter",
              secretId: "personal-secret",
              userPreferences: [],
            }
          : null,
      ),
    },
    deploymentSettings: {
      findUnique: vi.fn(async () => ({
        defaultModelProvider: "openrouter",
        defaultModelId: "deepseek/deepseek-v4-flash-0731",
      })),
    },
    taughtSkill: { findMany: vi.fn(async () => []) },
    agentSecret: { findMany: vi.fn(async () => []) },
    botSecret: { findMany: vi.fn(async () => []) },
    agentSkill: { findMany: vi.fn(async () => []) },
    // A pending review starts its turn only while an item is still forgotten: give it one (two days untouched).
    scratchpadItem: { findMany: vi.fn(async () => scenario.routineSource === PENDING_REVIEW_SOURCE
      ? [{ id: "item-1", botId: "bot-1", title: "Send the invoice", status: "open", notes: "", createdAt: new Date(NOW.getTime() - 2 * 24 * 60 * MINUTE), updatedAt: new Date(NOW.getTime() - 2 * 24 * 60 * MINUTE) }]
      : []) },
    externalEffect: { findMany: vi.fn(async () => []), upsert: vi.fn(), deleteMany: vi.fn() },
    artifact: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (work?: (tx: unknown) => unknown) => (scenario.recovers && work ? work(prisma) : null)),
  };
  const finalizeRun = vi.fn(async () => ({ continuationRunId: null }));
  const enqueue = vi.fn(async (job: { name: string }) => {
    if (job.name === "routine.retry" && scenario.retryEnqueueFails) throw new Error("queue down");
  });
  const send = vi.fn(async (_message: NotificationMessage, _context: unknown) => undefined);
  const observe = vi.fn(async (_input: unknown) => undefined);
  const executor = createRunExecutor({
    prisma,
    deploymentModelKey: "fake-deployment-key",
    secretStore: { load: vi.fn(async () => "fixture-personal-key"), put: vi.fn() },
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox: {
      describe: () => ({ capabilities: { graphical: false } }),
      writeFile: vi.fn(async () => undefined),
      async *exportWorkspace() {
        yield* [];
      },
    },
    home: { commit: vi.fn(async () => "fixture-revision") },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: { resolve: async () => null },
    artifacts: { get: vi.fn() },
    events: { append: vi.fn(async () => undefined), finalizeRun },
    jobs: { enqueue },
    notifications: { send },
    liveActivities: { observe },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);

  await executor.continueRun(run.id, "worker-1");
  if (scenario.recovers) return { finalizeRun, enqueue, send, prisma, observe, retries: [] as Array<{ name: string }> };
  expect(finalizeRun).toHaveBeenCalledWith(
    expect.objectContaining({
      outcome: "failed",
      error: scenario.pinnedTo ? "Connect that model provider first" : scenario.error.message,
    }),
  );
  const retries = enqueue.mock.calls
    .map(([job]) => job)
    .filter((job) => job.name === "routine.retry");
  return { retries, send, prisma, observe };
}

const overloaded = () =>
  new TransientModelError("Our servers are currently overloaded. Please try again later.");

beforeEach(() => {
  vi.mocked(countUnreadInboxChats).mockReset().mockResolvedValue(0);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("routine failure notifications", () => {
  it("tells the owner about a failed routine when the routine asks to notify", async () => {
    const { send } = await failRun({
      error: new Error("Invalid API key"),
      routineNotify: true,
      notifyOnFinish: false,
    });

    expect(send).toHaveBeenCalledWith(
      // A rejected key asks the person to reconnect the provider rather than reporting a plain failure.
      expect.objectContaining({ kind: "sign_in", title: "Assistant needs you to reconnect its provider" }),
      expect.anything(),
    );
  });

  it("puts the unread chats across the user's Spaces on the app icon", async () => {
    const { send, prisma } = await failRun({ error: new Error("Invalid API key"), unreadChats: 3 });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "sign_in", badge: 3 }),
      expect.anything(),
    );
    expect(countUnreadInboxChats).toHaveBeenCalledWith(prisma, {
      userId: "user-1",
      spaceId: "space-1",
    });
  });

  it("still sends without a badge when counting fails", async () => {
    const { send } = await failRun({ error: new Error("Invalid API key"), badgeFails: true });
    expect(send).toHaveBeenCalled();
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty("badge");
  });

  it("still tells the conversation's Live Activity the turn ended when notices are off", async () => {
    const { send, observe } = await failRun({
      error: new Error("Invalid API key"),
      routineNotify: false,
      notifyOnFinish: false,
    });
    expect(send).not.toHaveBeenCalled();
    expect(observe).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", threadId: "thread-1", runId: "run-1" }),
    );
    // A failure carries no line: the activity shows its own generic end text.
    expect(observe.mock.calls.every(([input]) => (input as { line?: string }).line === undefined)).toBe(true);
  });

  it("stays quiet about a failed routine that turned notifications off", async () => {
    const { send } = await failRun({
      error: new Error("Invalid API key"),
      routineNotify: false,
      notifyOnFinish: true,
    });

    expect(send).not.toHaveBeenCalled();
  });
});

describe("retrying a routine run after a transient model failure", () => {
  it("schedules one retry and holds the failure notice", async () => {
    const { retries, send } = await failRun({ error: overloaded() });

    expect(retries).toEqual([
      {
        name: "routine.retry",
        payload: { runId: "run-1" },
        availableAt: new Date(NOW.getTime() + 12 * MINUTE),
        replaceKey: "routine.retry:run-1",
      },
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["a permanent error", { error: new Error("Invalid API key") }],
    ["a run that was already a retry", { error: overloaded(), retryOfRunId: "run-0" }],
    ["a run that called a tool", { error: overloaded(), toolCalls: 1 }],
    ["a run that posted a message", { error: overloaded(), botMessages: 1 }],
    [
      "a run whose next occurrence is near",
      { error: overloaded(), nextRunAt: new Date(NOW.getTime() + 40 * MINUTE) },
    ],
  ] satisfies Array<[string, Scenario]>)(
    "does not retry %s and notifies instead",
    async (_label, scenario) => {
      const { retries, send } = await failRun(scenario);

      expect(retries).toEqual([]);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ kind: scenario.error.message === "Invalid API key" ? "sign_in" : "failure" }),
        expect.anything(),
      );
    },
  );

  it("notifies when the retry cannot be queued", async () => {
    const { send } = await failRun({ error: overloaded(), retryEnqueueFails: true });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "failure" }),
      expect.anything(),
    );
  });

  it.each([PROACTIVE_LOOK_SOURCE, PENDING_REVIEW_SOURCE])(
    "never queues a retry for a managed routine (%s): the failure is told now, once",
    async (source) => {
      // Before: the retry job was queued and its consumer dropped it later, so the notice came late.
      const { retries, send } = await failRun({ error: overloaded(), routineSource: source });
      expect(retries).toEqual([]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ kind: "failure" }), expect.anything());
    },
  );

  it("does not schedule a routine retry for a chat run", async () => {
    const { retries } = await failRun({ error: overloaded(), trigger: "user" });

    expect(retries).toEqual([]);
  });
});

describe("recovering a chat turn that failed for a reason that clears by itself", () => {
  const crash = () => new Error("Native agent exited before completion (1)");

  it("puts the turn back in the queue for later instead of failing it or notifying anyone", async () => {
    const { finalizeRun, enqueue, send, prisma } = await failRun({ error: crash(), trigger: "user", attempts: 1, recovers: true });

    expect(finalizeRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const wakeAt = new Date(NOW.getTime() + 2 * MINUTE);
    expect(prisma.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "queued", wakeAt, leaseOwner: null }),
    }));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "run.continue", availableAt: wakeAt }));
  });

  it.each([crash(), new Error("sandbox provision failed: 502")])("retains webhook startup recovery for %s", async error => {
    const { finalizeRun, enqueue } = await failRun({ error, trigger: "webhook", attempts: 1, recovers: true });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it("stops when an empty wallet has only skipped backups", async () => {
    const error = new ModelAccountError(modelFallbackFailure(
      "You do not have enough Credits for this request. Add Credits or choose the free model.",
      [{ provider: "openai-codex", modelId: "other", status: "skipped", reason: "No credential" }],
    ));
    const { finalizeRun } = await failRun({ error, trigger: "webhook", progress: true, attempts: 1, recovers: true });
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  });

  const exhausted = (primary: string, reason: string) => new ModelAccountError(modelFallbackFailure(primary, [
    { provider: "mycellios", modelId: "backup", status: "failed", reason },
    { provider: "openai-codex", modelId: "other", status: "skipped", reason: "No credential" },
  ]));
  const quota = exhausted("429 Monthly quota exceeded", "503 AntSeed seller cooldown");
  it.each([
    quota,
    new ModelOutputError(MODEL_OUTPUT_LIMIT_ERROR),
    exhausted("You do not have enough Credits for this request. Add Credits or choose the free model.", "503 service unavailable"),
    exhausted(MODEL_OUTPUT_LIMIT_ERROR, "429 rate limit exceeded"),
    exhausted("Not enough model credits. Add credits in Billing or connect your own API key.", "429 rate limit exceeded"),
  ])("requeues an untouched Pi webhook after backup progress for %s", async (error) => {
    const { finalizeRun, enqueue, send, prisma } = await failRun({
      trigger: "webhook", error, progress: true, attempts: 1, recovers: true,
    });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(prisma.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ firstResponseAt: null, effects: { none: {} } }),
      data: expect.objectContaining({ status: "queued", leaseOwner: null }),
    }));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
      name: "run.continue", availableAt: new Date(NOW.getTime() + 2 * MINUTE),
    }));
  });

  it("discards only a progress-only Pi switch snapshot in the fenced requeue", async () => {
    const { finalizeRun, enqueue, prisma } = await failRun({
      trigger: "webhook", error: quota, progress: true, attempts: 1, recovers: true,
      switchToBackup: { provider: "openai-compatible", modelId: "local-model" }, switchSnapshot: true,
    });
    expect(prisma.externalEffect.upsert).toHaveBeenCalledOnce();
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(prisma.run.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ effects: { none: { NOT: { kind: "runtime_checkpoint", status: "runtime_checkpoint" } } } }),
      data: expect.objectContaining({ status: "queued" }),
    }));
    expect(prisma.externalEffect.deleteMany).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "run.continue" }));
  });

  it.each([
    { streamed: true }, { toolCalls: 1 }, { botMessages: 1 }, { otherOwner: true }, { attempts: 5 }, { trigger: "user" },
    { error: exhausted("429 Monthly quota exceeded", "managed_pending_reconciliation") },
    { error: exhausted("429 Monthly quota exceeded", "Unknown tool outcome") },
    { error: new ModelAccountError("You do not have enough Credits for this request. Add Credits or choose the free model.") },
  ])("ends a webhook without replay when recovery is unsafe or exhausted %j", async (scenario) => {
    const { finalizeRun } = await failRun({
      trigger: "webhook", error: quota, progress: true, attempts: 1, recovers: true, ...scenario,
    });
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
  });

  it("waits longer after each failed try", async () => {
    const { enqueue } = await failRun({ error: crash(), trigger: "delegated_task", attempts: 3, recovers: true });

    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ availableAt: new Date(NOW.getTime() + 30 * MINUTE) }));
  });

  it("fails and tells the person once every try has failed", async () => {
    await failRun({ error: crash(), trigger: "user", attempts: 5 });
  });

  it("never recovers a failure that needs the person", async () => {
    await failRun({ error: new Error("The native agent needs you to sign in again. Check its account connection."), trigger: "user", attempts: 1 });
  });
});

describe("backing off a routine after its model connection refuses it", () => {
  const refusedKey = () =>
    new ModelAccountError('401: {"error":{"message":"Invalid API key","code":401}}');

  it("counts a refusal of the user's own key", async () => {
    const { prisma } = await failRun({ error: refusedKey(), personalKey: true });

    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it("counts a run pinned to a provider the user has no connection for", async () => {
    const { prisma } = await failRun({
      error: refusedKey(),
      pinnedTo: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
    });

    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it.each([
    ["the deployment's own key", { error: refusedKey() }],
    [
      "a rate limit",
      {
        error: new ModelAccountError('429: {"error":{"message":"Rate limit reached"}}'),
        personalKey: true,
      },
    ],
    ["a transient failure", { error: overloaded(), personalKey: true }],
    ["a chat run", { error: refusedKey(), personalKey: true, trigger: "user" }],
  ] satisfies Array<[string, Scenario]>)("does not count %s", async (_label, scenario) => {
    const { prisma } = await failRun(scenario);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

interface RetryScenario {
  status?: string;
  retryOfRunId?: string | null;
  active?: boolean;
  oneShot?: boolean;
  archived?: boolean;
  nextRunAt?: Date | null;
  laterRun?: boolean;
  laterRunBeforeCreate?: boolean;
  duplicate?: boolean;
  enqueueFails?: boolean;
  routineNotify?: boolean;
  missingRoutine?: boolean;
  proactiveLook?: boolean;
  source?: string;
  tokenId?: string;
  missingTask?: boolean;
  pausedBeforeCreate?: boolean;
  archivedBeforeCreate?: boolean;
  invalidDestination?: boolean;
  retryStartedBeforeCleanup?: boolean;
}

function retryHarness(scenario: RetryScenario = {}) {
  vi.mocked(countUnreadInboxChats).mockResolvedValue(1);
  const failedAt = new Date(NOW.getTime() - 12 * MINUTE);
  const failed = {
    id: "run-1",
    spaceId: "space-1",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    userId: "user-1",
    status: scenario.status ?? "failed",
    trigger: "routine",
    routineId: "routine-1",
    retryOfRunId: scenario.retryOfRunId ?? null,
    modelProvider: "routine-provider",
    modelId: "routine-model",
    thinkingLevel: "low",
    modelPinned: true,
    createdAt: failedAt,
    error: overloaded().message,
  };
  const tx = {
    botSkillPin: { findMany: vi.fn(async () => []) },

    agentSkill: { findMany: vi.fn(async () => []) },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },

    routine: {
      updateMany: vi.fn(async () => ({
        count: scenario.pausedBeforeCreate || scenario.archivedBeforeCreate ? 0 : 1,
      })),
    },
    thread: {
      findFirst: vi.fn(async () => (scenario.invalidDestination ? null : { id: "thread-1" })),
    },
    task: {
      create: vi.fn(async () => ({ id: "task-2" })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    run: {
      findMany: vi.fn(async () => []),

      findFirst: vi.fn(async () => (scenario.laterRunBeforeCreate ? { id: "run-later" } : null)),
      deleteMany: vi.fn(async () => ({ count: scenario.retryStartedBeforeCleanup ? 0 : 1 })),
      create: vi.fn(async () => {
        if (scenario.duplicate) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        return { id: "run-2", taskId: "task-2" };
      }),
    },
  };
  const prisma = {
    botSkillPin: { findMany: vi.fn(async () => []) },

    agentSkill: { findMany: vi.fn(async () => []) },
    secret: { deleteMany: vi.fn(async () => ({ count: 0 })) },

    user: { findUniqueOrThrow: async () => ({ micoDefaults: {} }), findUnique: vi.fn(async () => null) },
    run: {
      findMany: vi.fn(async () => []),

      findUnique: vi.fn(async () => failed),
      findFirst: vi.fn(async ({ select }: { select: { id?: boolean } }) =>
        select.id
          ? scenario.laterRun ||
            (scenario.laterRunBeforeCreate && prisma.$transaction.mock.calls.length > 0)
            ? { id: "run-later" }
            : null
          : { bot: { notifyOnFinish: true }, thread: { groupId: null } },
      ),
    },
    routine: {
      findUnique: vi.fn(async () =>
        scenario.missingRoutine
          ? null
          : {
              notify: scenario.routineNotify ?? true,
              createdByTokenName: scenario.source ?? (scenario.proactiveLook ? "mycellios:proactive-look" : null),
              createdByTokenId: scenario.tokenId ?? null,
              active: scenario.active ?? true,
              crons: scenario.oneShot ? ["@once"] : ["0 9 * * *"],
              nextRunAt:
                scenario.nextRunAt === undefined
                  ? new Date(NOW.getTime() + 24 * 60 * MINUTE)
                  : scenario.nextRunAt,
              bot: { archivedAt: scenario.archived ? failedAt : null },
            },
      ),
    },
    task: {
      findUnique: vi.fn(async () => (scenario.missingTask ? null : { prompt: "Sweep the inbox" })),
    },
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    bot: { findUniqueOrThrow: vi.fn(async () => ({ name: "Assistant" })) },
  };
  const enqueue = vi.fn(async () => {
    if (scenario.enqueueFails) throw new Error("queue down");
  });
  const send = vi.fn(async (_message: NotificationMessage, _context: unknown) => undefined);
  const executor = createRunExecutor({
    prisma,
    jobs: { enqueue },
    notifications: { send },
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  return { executor, prisma, tx, enqueue, send };
}

describe("running a routine retry", () => {
  it.each(["preference lookup", "delivery"])(
    "propagates abandoned retry %s failures so the job can retry the notice",
    async (failure) => {
      const { executor, prisma, send, enqueue } = retryHarness({ active: false });
      const error = new Error("temporarily unavailable");
      if (failure === "preference lookup") {
        prisma.routine.findUnique.mockResolvedValueOnce({
          notify: true,
          createdByTokenName: null,
          createdByTokenId: null,
          active: false,
          crons: ["0 9 * * *"],
          nextRunAt: null,
          bot: { archivedAt: null },
        });
        prisma.routine.findUnique.mockRejectedValueOnce(error);
      }
      if (failure === "delivery") send.mockRejectedValueOnce(error);

      await expect(executor.retryRoutineRun("run-1")).rejects.toThrow(error);
      await executor.retryRoutineRun("run-1");

      expect(send).toHaveBeenCalledTimes(failure === "delivery" ? 2 : 1);
      expect(enqueue).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["paused", { active: false }],
    ["archived", { archived: true }],
    ["missing its routine", { missingRoutine: true }],
    ["missing its task", { missingTask: true }],
  ] satisfies Array<[string, RetryScenario]>)(
    "notifies when the retry is abandoned because it is %s",
    async (_label, scenario) => {
      const { executor, send, prisma } = retryHarness(scenario);

      await executor.retryRoutineRun("run-1");

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledExactlyOnceWith(
        {
          kind: "failure",
          title: "Assistant failed",
          body: overloaded().message,
          badge: 1,
          botId: "bot-1",
          threadId: "thread-1",
        },
        expect.objectContaining({ userId: "user-1" }),
      );
    },
  );

  it("never retries a failed proactive look on its own", async () => {
    const { executor, prisma, send } = retryHarness({ proactiveLook: true });

    await executor.retryRoutineRun("run-1");

    // No retry run is created (it would skip the switch and the budget); the failure is still told.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never retries any managed routine on its own (pending review, brief and open loops too), but retries an older credential's routine under such a name", async () => {
    // Before: only the look and the brief were matched, by name alone: the pending review was retried,
    // and an outside credential's routine named like a look was treated as one.
    for (const source of ["mycellios:pending-review", "mycellios:morning-brief", "mycellios:open-loops"]) {
      const { executor, prisma, send } = retryHarness({ source });
      await executor.retryRoutineRun("run-1");
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
    }
    const legacy = retryHarness({ source: "mycellios:proactive-look", tokenId: "tok-1" });
    await legacy.executor.retryRoutineRun("run-1");
    expect(legacy.prisma.$transaction).toHaveBeenCalled();
  });

  it("respects the routine's notification preference when a paused retry is abandoned", async () => {
    const { executor, send } = retryHarness({ active: false, routineNotify: false });

    await executor.retryRoutineRun("run-1");

    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["a later run exists", { laterRun: true }],
    ["a later run exists for a paused routine", { laterRun: true, active: false }],
    ["the retry was already created", { duplicate: true }],
  ] satisfies Array<[string, RetryScenario]>)(
    "does not notify when %s",
    async (_label, scenario) => {
      const { executor, send } = retryHarness(scenario);

      await executor.retryRoutineRun("run-1");

      expect(send).not.toHaveBeenCalled();
    },
  );

  it("releases the held notice when delivery puts the next occurrence inside the window", async () => {
    const { executor, tx, send } = retryHarness({
      nextRunAt: new Date(NOW.getTime() + 33 * MINUTE),
    });
    vi.setSystemTime(new Date(NOW.getTime() + 4 * MINUTE));

    await executor.retryRoutineRun("run-1");

    expect(tx.task.create).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "failure" }),
      expect.anything(),
    );
  });

  it.each([
    ["paused", { pausedBeforeCreate: true }],
    ["archived", { archivedBeforeCreate: true }],
  ] satisfies Array<[string, RetryScenario]>)(
    "rechecks eligibility when the routine is %s before creation",
    async (_label, scenario) => {
      const { executor, tx, enqueue, send } = retryHarness(scenario);

      await executor.retryRoutineRun("run-1");

      expect(tx.routine.updateMany).toHaveBeenCalledWith({
        where: { id: "routine-1", active: true, bot: { archivedAt: null } },
        data: { active: true },
      });
      expect(tx.task.create).not.toHaveBeenCalled();
      expect(tx.run.create).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("abandons a retry whose destination is no longer eligible", async () => {
    const { executor, tx, enqueue, send } = retryHarness({ invalidDestination: true });

    await executor.retryRoutineRun("run-1");

    expect(tx.thread.findFirst).toHaveBeenCalledWith({
      where: {
        id: "thread-1",
        spaceId: "space-1",
        OR: [
          { botId: "bot-1" },
          { group: { archivedAt: null, members: { some: { botId: "bot-1" } } } },
        ],
      },
      select: { id: true },
    });
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.run.create).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it("skips creation and notification when a later run appears before the claim", async () => {
    const { executor, tx, enqueue, send } = retryHarness({ laterRunBeforeCreate: true });

    await executor.retryRoutineRun("run-1");

    expect(tx.run.findFirst).toHaveBeenCalledWith({
      where: {
        routineId: "routine-1",
        createdAt: { gt: new Date(NOW.getTime() - 12 * MINUTE) },
      },
      select: { id: true },
    });
    expect(tx.routine.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.run.findFirst.mock.invocationCallOrder[0]!,
    );
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.run.create).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("queues one new run of the routine that points at the failed run", async () => {
    const { executor, tx, enqueue } = retryHarness();

    await executor.retryRoutineRun("run-1");

    expect(tx.task.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space-1",
        botId: "bot-1",
        threadId: "thread-1",
        userId: "user-1",
        prompt: "Sweep the inbox",
        status: "queued",
      },
    });
    expect(tx.run.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space-1",
        botId: "bot-1",
        threadId: "thread-1",
        taskId: "task-2",
        userId: "user-1",
        status: "queued",
        trigger: "routine",
        routineId: "routine-1",
        retryOfRunId: "run-1",
        modelProvider: "routine-provider",
        modelId: "routine-model",
        thinkingLevel: "low",
        modelPinned: true,
      },
    });
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({
      name: "run.continue",
      payload: { runId: "run-2" },
      replaceKey: "run:run-2",
    });
  });

  it.each([
    ["the run did not fail", { status: "completed" }],
    ["the run was itself a retry", { retryOfRunId: "run-0" }],
    ["the routine was paused", { active: false }],
    ["the bot was archived", { archived: true }],
    ["the next occurrence is near", { nextRunAt: new Date(NOW.getTime() + 20 * MINUTE) }],
    ["a later run of the routine already happened", { laterRun: true }],
  ] satisfies Array<[string, RetryScenario]>)(
    "skips the retry when %s",
    async (_label, scenario) => {
      const { executor, prisma, enqueue } = retryHarness(scenario);

      await executor.retryRoutineRun("run-1");

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    },
  );

  it("retries a one-time routine, which turns itself off when it fires", async () => {
    const { executor, tx, enqueue } = retryHarness({
      active: false,
      oneShot: true,
      nextRunAt: null,
    });

    await executor.retryRoutineRun("run-1");

    expect(tx.routine.updateMany).toHaveBeenCalledWith({
      where: {
        id: "routine-1",
        active: false,
        crons: { equals: ["@once"] },
        bot: { archivedAt: null },
      },
      data: { active: false },
    });
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it("treats a duplicate retry as already done", async () => {
    const { executor, enqueue } = retryHarness({ duplicate: true });

    await expect(executor.retryRoutineRun("run-1")).resolves.toBeUndefined();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("removes the queued retry when it cannot be handed to the job queue", async () => {
    const { executor, prisma, tx } = retryHarness({ enqueueFails: true });

    await expect(executor.retryRoutineRun("run-1")).rejects.toThrow("queue down");
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.run.deleteMany).toHaveBeenCalledWith({
      where: { id: "run-2", status: "queued" },
    });
    expect(tx.task.deleteMany).toHaveBeenCalledWith({
      where: { id: "task-2", status: "queued" },
    });
  });

  it("preserves the task when reconciliation started the retry before enqueue failed", async () => {
    const { executor, prisma, tx } = retryHarness({
      enqueueFails: true,
      retryStartedBeforeCleanup: true,
    });

    await expect(executor.retryRoutineRun("run-1")).rejects.toThrow("queue down");

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.run.deleteMany).toHaveBeenCalledWith({
      where: { id: "run-2", status: "queued" },
    });
    expect(tx.task.deleteMany).not.toHaveBeenCalled();
  });
});

describe("exhausted routine retry notification", () => {
  it.each(["run lookup", "preference lookup", "delivery"])(
    "propagates %s failures so reconciliation retains the notice",
    async (failure) => {
      const { executor, prisma, send } = retryHarness();
      const error = new Error("temporarily unavailable");
      if (failure === "run lookup") prisma.run.findUnique.mockRejectedValueOnce(error);
      if (failure === "preference lookup") prisma.routine.findUnique.mockRejectedValueOnce(error);
      if (failure === "delivery") send.mockRejectedValueOnce(error);

      await expect(executor.notifyRoutineRetryAttemptsExhausted("run-1")).rejects.toThrow(error);
      await executor.notifyRoutineRetryAttemptsExhausted("run-1");
      expect(send).toHaveBeenCalledTimes(failure === "delivery" ? 2 : 1);
    },
  );

  it("does not notify when reconciliation started the retry before enqueue failed", async () => {
    const { executor, prisma, send } = retryHarness({
      enqueueFails: true,
      retryStartedBeforeCleanup: true,
    });

    await expect(executor.retryRoutineRun("run-1")).rejects.toThrow("queue down");
    prisma.run.findFirst.mockResolvedValueOnce({ id: "run-2" });

    await executor.notifyRoutineRetryAttemptsExhausted("run-1");

    expect(prisma.run.findFirst).toHaveBeenLastCalledWith({
      where: {
        OR: [
          { retryOfRunId: "run-1" },
          { routineId: "routine-1", createdAt: { gt: new Date(NOW.getTime() - 12 * MINUTE) } },
        ],
      },
      select: { id: true },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("does not notify when a later run of the routine exists", async () => {
    const { executor, send } = retryHarness({ laterRun: true });

    await executor.notifyRoutineRetryAttemptsExhausted("run-1");

    expect(send).not.toHaveBeenCalled();
  });

  it("sends the original failure notice after enqueue cleanup", async () => {
    const { executor, send } = retryHarness({ enqueueFails: true });

    await expect(executor.retryRoutineRun("run-1")).rejects.toThrow("queue down");
    expect(send).not.toHaveBeenCalled();
    await executor.notifyRoutineRetryAttemptsExhausted("run-1");

    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: "failure",
        title: "Assistant failed",
        body: overloaded().message.slice(0, 180),
        botId: "bot-1",
        threadId: "thread-1",
      }),
      expect.anything(),
    );
  });

  it("respects the routine's notification preference", async () => {
    const { executor, send } = retryHarness({ routineNotify: false });

    await executor.notifyRoutineRetryAttemptsExhausted("run-1");

    expect(send).not.toHaveBeenCalled();
  });

  it("ignores a missing original run", async () => {
    const { executor, prisma, send } = retryHarness();
    prisma.run.findUnique.mockResolvedValueOnce(null as never);

    await executor.notifyRoutineRetryAttemptsExhausted("run-1");

    expect(send).not.toHaveBeenCalled();
  });

  it.each([{ status: "completed" }, { retryOfRunId: "run-0" }])(
    "ignores an ineligible original run: %s",
    async (scenario) => {
      const { executor, send } = retryHarness(scenario);

      await executor.notifyRoutineRetryAttemptsExhausted("run-1");

      expect(send).not.toHaveBeenCalled();
    },
  );
});

describe("reporting a failed run", () => {
  afterEach(() => {
    installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
  });

  async function failedRunLog(error: Error, scenario: Partial<Scenario> = {}) {
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    await failRun({ ...scenario, error, trigger: "user" });
    return sink.events.filter((event) => event.message === "run.failed");
  }

  it.each([
    ["a provider outage that outlasted its retries", overloaded()],
    ["a rejected model key", new ModelAccountError('401: {"message":"Invalid API-key provided."}')],
    ["the computer provider's rate limit", new SandboxRateLimitError()],
  ])("logs %s as a warning, not an error report", async (_label, error) => {
    expect(await failedRunLog(error)).toEqual([
      expect.objectContaining({ level: "warn", "run.failure": error.name, reason: error.message }),
    ]);
  });

  it("reports any other failure as an error", async () => {
    expect(await failedRunLog(new Error("Unexpected message role"))).toEqual([
      expect.objectContaining({ level: "error" }),
    ]);
  });

  it.each([
    ["warning", overloaded()],
    ["error", new Error("Unexpected message role")],
  ])("names the model that failed on the %s", async (_level, error) => {
    const events = await failedRunLog(error);
    expect(events).toEqual([
      expect.objectContaining({
        "model.provider": "openrouter",
        "model.id": "deepseek/deepseek-v4-flash-0731",
      }),
    ]);
  });

  it.each([
    ["warning", overloaded()],
    ["error", new Error("Unexpected message role")],
  ])(
    "names the backup model that failed on the %s, without its endpoint or key",
    async (_level, error) => {
      const events = await failedRunLog(error, {
        switchToBackup: { provider: "openai-compatible", modelId: "local-model" },
      });
      expect(events).toEqual([
        expect.objectContaining({
          "model.provider": "openai-compatible",
          "model.id": "local-model",
        }),
      ]);
      const fields = events.map(({ error: _stack, ...rest }) => rest);
      expect(JSON.stringify(fields)).not.toMatch(/fake-deployment-key|:\/\//);
    },
  );
});
