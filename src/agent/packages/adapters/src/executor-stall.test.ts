import type { AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import type { MessageBlock } from "@mycellios/contracts";
import { isStalledRunError } from "@mycellios/core";
import type { AppendEventInput, Prisma } from "@mycellios/db";
import { appendEventInTransaction } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import type * as RuntimeStreamModule from "./runtime-stream.js";
import { createRunExecutor } from "./executor.js";
import { nativeAgentProtocolError, withNativeQuotaReset } from "./native-agent-errors.js";

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
}));

// Milliseconds instead of minutes, so a silent fake runtime stalls within the test.
vi.mock("./runtime-stream.js", async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeStreamModule>()),
  RUN_STALL_MS: 40,
  RUN_STALL_IN_TOOL_MS: 2_000,
}));

/** One person-started turn with a fake runtime; returns how it ended. */
async function turn(events: (signal: AbortSignal, request: AgentRunRequest) => AsyncGenerator<AgentRuntimeEvent>, persistent = false) {
  const run = {
    id: "run-1",
    botId: "bot-1",
    threadId: "main",
    taskId: "task-1",
    spaceId: "space-1",
    userId: "user-1",
    status: "queued",
    trigger: "user",
    sourceMessageId: "source-1",
    clientNonce: null,
    leaseFence: 0,
    createdAt: new Date("2026-12-06T10:00:00Z"),
  };
  const savedEvents: AppendEventInput[] = [];
  const empty = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, count: async () => 0 };
  const withEmptyModels = <T extends object>(models: T): T =>
    new Proxy(models, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key.startsWith("$") || key === "then"
          ? Reflect.get(target, key)
          : empty,
    });
  const prisma = withEmptyModels({
    user: { findUniqueOrThrow: async () => ({ micoDefaults: { automaticBackup: true } }), findUnique: vi.fn(async () => null) },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(run, data);
        return { count: 1 };
      }),
    },
    chatGroup: { findMany: vi.fn(async () => []) },
    bot: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.botId,
        userId: run.userId,
        spaceId: run.spaceId,
        name: "Assistant",
        title: "Assistant",
        description: "Test assistant",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        ...(persistent ? { agentEngine: "codex", nativeConfig: { persistentEffort: true } } : {}),
        computerId: "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: { id: "computer-1", scope: "dedicated" },
      })),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => ({ name: "Assistant", taskConcurrency: 4, agentEngine: "pi" })),
    },
    attempt: {
      count: vi.fn(async () => 1),
      create: vi.fn(async () => ({ id: "attempt-1" })),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: savedEvents.length + 1 })),
      findUniqueOrThrow: vi.fn(async () => ({
        id: "main",
        botId: "bot-1",
        taskBotId: null,
        startedBy: null,
        projectKey: null,
        taskKey: null,
        groupId: null,
        externalConversationId: null,
        historyCompactionSummary: null,
        historyCompactedUpToSeq: null,
        nextMessageSeq: 3,
        contextStartSeq: 0,
      })),
      findFirst: vi.fn(async () => null),
    },
    event: {
      create: vi.fn(async ({ data }: { data: AppendEventInput }) => {
        savedEvents.push(data);
        return { ...data, seq: savedEvents.length };
      }),
    },
    message: {
      create: vi.fn(async ({ data }: { data: object }) => ({ ...data, id: "message-1" })),
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
    },
    task: {
      findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Check the build", parentTaskId: null, delegationState: null })),
      findMany: vi.fn(async () => []),
    },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    connection: { findMany: vi.fn(async () => []) },
    userModelPreference: { findFirst: vi.fn(async () => null) },
    secret: { findFirst: vi.fn(async () => null) },
    userModelCredential: { findFirst: vi.fn(async () => null) },
    spaceSettingOverride: { findUnique: vi.fn(async () => null) },
    userModelRoleChoice: { findMany: vi.fn(async () => []) },
    deploymentSettings: {
      findUnique: vi.fn(async () => ({ defaultModelProvider: "openrouter", defaultModelId: "fixture-model" })),
    },
    taughtSkill: { findMany: vi.fn(async () => []) },
    agentSecret: { findMany: vi.fn(async () => []) },
    botSecret: { findMany: vi.fn(async () => []) },
    agentSkill: { findMany: vi.fn(async () => []) },
    botSkillPin: { findMany: vi.fn(async () => []) },
    scratchpadItem: { findMany: vi.fn(async () => []) },
    externalEffect: { findMany: vi.fn(async () => []) },
    routine: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    computerExecutionLease: {
      updateManyAndReturn: vi.fn(async () => [{ fence: 1 }]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $queryRaw: vi.fn(async () => [{ id: "row-1", scope: "dedicated" }]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  });
  const finalizeRun = vi.fn(async (_input: { outcome?: string; error?: string; blocks?: MessageBlock[] }) => ({
    continuationRunId: null,
  }));
  let aborted = false;
  const executor = createRunExecutor({
    deploymentModelKey: "fixture-model-key",
    contextStrategy: "retrieval",
    prisma,
    runtime: {
      describe: () => ({ capabilities: { scripted: false } }),
      run: (request: AgentRunRequest, context: { signal: AbortSignal }) => {
        context.signal.addEventListener("abort", () => { aborted = true; });
        return events(context.signal, request);
      },
    },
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
    events: {
      append: vi.fn(async (event: AppendEventInput) =>
        appendEventInTransaction(prisma as unknown as Prisma.TransactionClient, event),
      ),
      finalizeRun,
      pauseRunForInput: vi.fn(async () => ({ continuationRunId: null })),
    },
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun(run.id, "worker-1");
  return { finalized: finalizeRun.mock.calls.at(-1)?.[0], aborted };
}

/** Waits for the abort, as a hung provider stream would never do by itself. */
const never = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

describe("stall cut", () => {
  it.each([false, true])("allows a backup on a persistent Codex quota refusal only before real work (output %s)", async output => {
    const reset = Date.now() + 3_600_000;
    const switchModel = vi.fn(async () => undefined);
    const { finalized } = await turn(async function* (_signal, request) {
      if (request.agentEngine === "codex") {
        request.fallbackModels = [{ provider: "fixture", id: "backup" }];
        request.resolveFallbackModel = async (provider, id) => ({ ...request.model, provider, id });
        request.onModelChange = switchModel;
        yield { type: "progress", text: "", activity: true, nativeClock: "turn-start" };
        if (output) {
          yield { type: "text", text: "Already started." };
          yield { type: "progress", text: "", activity: true, nativeClock: "turn-start" };
        }
        throw withNativeQuotaReset(nativeAgentProtocolError({ code: "insufficient_quota" }, "refused"), reset);
      }
      yield { type: "text", text: "Backup completed." };
      yield { type: "done" };
    }, true);
    if (output) {
      expect(switchModel).not.toHaveBeenCalled();
      expect(finalized?.outcome).toBe("failed");
    } else {
      expect(switchModel).toHaveBeenCalledExactlyOnceWith("fixture", "backup", undefined, undefined, reset);
      expect(JSON.stringify(finalized?.blocks)).toContain("Backup completed.");
    }
  });
  it("keeps a stalled tool on the tool deadline even with persistent reasoning", async () => {
    const { finalized, aborted } = await turn(async function* (signal) {
      yield { type: "tool", name: "shell", args: { command: "npm test" }, executionId: "call-1" };
      await never(signal);
    }, true);
    expect(aborted).toBe(true);
    expect(isStalledRunError(finalized?.error)).toBe(true);
  }, 6_000);
  it("resumes persistent reasoning past the tool deadline after a tool finishes", async () => {
    const { finalized, aborted } = await turn(async function* () {
      yield { type: "tool", name: "shell", args: { command: "npm test" }, executionId: "call-1" };
      yield { type: "progress", text: "", activity: true, nativeClock: "tool-finished" };
      await new Promise(resolve => setTimeout(resolve, 2_150));
      yield { type: "text", text: "Checked the results." };
      yield { type: "done" };
    }, true);
    expect(aborted).toBe(false);
    expect(JSON.stringify(finalized?.blocks)).toContain("Checked the results.");
  }, 6_000);
  it("allows a persistent Codex turn to stay silent past the ordinary deadline", async () => {
    const { finalized, aborted } = await turn(async function* () {
      yield { type: "progress", text: "", activity: true, nativeClock: "turn-start" };
      await new Promise(resolve => setTimeout(resolve, 150));
      yield { type: "text", text: "Verified." };
      yield { type: "done" };
    }, true);
    expect(aborted).toBe(false);
    expect(finalized?.outcome).not.toBe("failed");
    expect(JSON.stringify(finalized?.blocks)).toContain("Verified.");
  });
  it("fails a turn that sends nothing for too long, with a reason the next turn and the person can read", async () => {
    const { finalized, aborted } = await turn(async function* (signal) {
      yield { type: "text", text: "Checking the build." };
      await never(signal);
    });
    expect(aborted).toBe(true);
    expect(finalized?.outcome).toBe("failed");
    expect(isStalledRunError(finalized?.error)).toBe(true);
  });

  it("gives one tool call longer before it counts as stalled", async () => {
    const { finalized, aborted } = await turn(async function* () {
      yield { type: "tool", name: "shell", args: { command: "npm test" }, executionId: "call-1" };
      await new Promise((resolve) => setTimeout(resolve, 150));
      yield { type: "text", text: "The build passes." };
      yield { type: "done", text: "The build passes." };
    });
    expect(aborted).toBe(false);
    expect(finalized?.outcome).not.toBe("failed");
    expect(JSON.stringify(finalized?.blocks)).toContain("The build passes.");
  });
});
