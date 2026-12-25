import type { PrismaClient as AdmissionPrismaClient } from "@mycellios/db";
import type { AgentRunRequest, ComputerRef } from "@mycellios/adapter-kit";
import { SandboxRateLimitError } from "@mycellios/adapter-kit";
import type { MessageBlock } from "@mycellios/contracts";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import { ComputerUpdatingError, DesktopUnreachableError } from "./computer-errors.js";
import { createRunExecutor } from "./executor.js";

const sink = createTestSink();

const provisionComputer = vi.hoisted(() => vi.fn());

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  acquireDedicatedScreenLeaseFence: async () => null,
  provisionComputer,
}));

const COMPUTER: ComputerRef = {
  id: "sandbox-1",
  botId: "home-1",
  kind: "e2b",
  providerRef: "sandbox-1",
};

/** A routine run whose model makes the given tool calls, then answers. */
async function runRoutine(
  toolCalls: Array<{ name: string; args: Record<string, unknown> }>,
  options: {
    emitToolEvents?: boolean;
    takeover?: boolean;
    native?: boolean;
    /** The native PC reports macOS instead of Windows. */
    mac?: boolean;
    /** A person's own chat turn instead of a routine run. */
    interactive?: boolean;
    nativeUnavailable?: boolean;
    toolFailure?: "abort" | "recover";
    attachments?: "file" | "image";
    steering?: boolean;
    steeringAfterFirst?: boolean;
    copyFailureOnce?: boolean;
    parallel?: boolean;
    priorSetupFailures?: number;
    exportError?: Error;
    /** Queuing the PC's background workspace copy fails. */
    checkpointEnqueueError?: Error;
    setupError?: Error;
    onRunStarted?: () => void;
    missingComputer?: boolean;
    preflightClaimLost?: boolean;
    desktopDispatched?: boolean;
    /** Where a Desktop availability check gets no answer. */
    desktopUnanswered?: "offline-check" | "turn-start" | "after-tools";
    /** The relay is handing its PCs to a new server version when the turn starts. */
    desktopHandingOff?: boolean;
    /** The Mico's home PC is away when the turn is claimed (specs/pc-away-work, phase 2). */
    pcAway?: boolean;
    /** A server-loop turn whose PC was here when claimed and has left by its first computer call. */
    pcLeaves?: boolean;
    /** The early probe that finds the relay handing its PCs to a new server version. */
    desktopUpdating?: "pc-away-check" | "offline-check";
    /** A server turn that paused for its PC and was released, so it asks for the PC again. */
    pausedForPc?: boolean;
    /** Another worker takes the run while the early probe waits. */
    requeueClaimLost?: boolean;
  } = {},
) {
  if (options.native) provisionComputer.mockResolvedValue({ ...COMPUTER, kind: "desktop" });
  const unanswered = () => new DesktopUnreachableError({
    cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
  });
  const attachment: Extract<MessageBlock, { kind: "file" | "image" }> = {
    kind: options.attachments ?? "file",
    artifactId: "artifact-1",
    name: "private-upload.png",
    mimeType: options.attachments === "image" ? "image/png" : "text/plain",
    size: 4,
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    spaceId: "space-1",
    userId: "user-1",
    status: "queued",
    trigger: options.interactive || (options.attachments && !options.steering) ? "user" : "routine",
    sourceMessageId: options.attachments && !options.steering ? "message-1" : null,
    routineId: options.interactive ? null : "routine-1",
    retryOfRunId: null,
    leaseFence: 0,
    ...(options.pcLeaves ? { serverLoop: true } : {}),
    ...(options.pausedForPc
      ? { serverLoop: true, startedAt: new Date("2026-01-01T00:00:00Z"), waitingForDevice: "home-key" }
      : {}),
  };
  const pcTracked = options.pcAway || options.pcLeaves || options.desktopUpdating === "pc-away-check";
  const updating = async (): Promise<never> => { throw new ComputerUpdatingError(false); };
  const toolResults: unknown[] = [];
  const steeringInputs: unknown[] = [];
  const runtimeRun = vi.fn(async function* (
    request: AgentRunRequest,
    context?: { onDesktopRunDispatched?: () => void },
  ) {
    if (options.desktopDispatched) context?.onDesktopRunDispatched?.();
    if (options.desktopUnanswered === "turn-start") throw unanswered();
    if (options.desktopHandingOff) throw new ComputerUpdatingError(false);
    if (options.steering && !options.steeringAfterFirst) {
      steeringInputs.push(...((await request.claimSteering?.([])) ?? []));
    }
    const execute = async (call: (typeof toolCalls)[number], index: number) => {
      // Pi saves the turn before each main-turn call, so a paused call can run on resume.
      if (pcTracked) await request.onCheckpoint?.(() => JSON.stringify({ pendingCall: `exec-${index}` }), `exec-${index}`);
      try {
        toolResults.push(await request.executeTool?.(call.name, call.args, `exec-${index}`));
      } catch (error) {
        if (!options.toolFailure) throw error;
      }
      if (index === 0 && options.steeringAfterFirst) {
        steeringInputs.push(...((await request.claimSteering?.([])) ?? []));
      }
      if (options.toolFailure === "abort") throw new DOMException("Aborted", "AbortError");
    };
    if (options.emitToolEvents) {
      for (const [index, call] of toolCalls.entries()) {
        yield {type:'tool' as const,name:call.name,args:call.args,executionId:`exec-${index}`};
        await execute(call,index);
      }
    } else if (options.parallel) await Promise.all(toolCalls.map(execute));
    else for (const [index, call] of toolCalls.entries()) await execute(call, index);
    if (options.desktopUnanswered === "after-tools") throw unanswered();
    if (options.takeover) {
      yield { type: "takeover" as const, reason: "Sign in to the inbox." };
      return;
    }
    yield { type: "text-delta" as const, text: "Inbox is clear." };
    yield { type: "done" as const, text: "Inbox is clear." };
  });
  const prisma = {
    user: { findUniqueOrThrow: async () => ({ micoDefaults: {} }) },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async () => ({
        bot: { notifyOnFinish: false },
        thread: { groupId: null },
      })),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (options.preflightClaimLost && data.error === "Bot has no computer") return { count: 0 };
        if (options.requeueClaimLost && data.status === "queued") return { count: 0 };
        Object.assign(run, data);
        return { count: 1 };
      }),
    },
    routine: { findUnique: vi.fn(async () => ({ notify: false, nextRunAt: null })) },
    event: { count: vi.fn(async () => 0) },
    bot: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.botId,
        name: "Assistant",
        title: "Assistant",
        description: "Test assistant",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        computerId: options.missingComputer ? null : "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: {
          id: "computer-1",
          scope: "dedicated",
          kind: options.native ? "desktop" : "e2b",
          homeKey: "home-1",
        },
      })),
      findUnique: vi.fn(async () => ({ name: "Assistant" })),
      findMany: vi.fn(async () => []),
    },
    attempt: {
      create: vi.fn(async () => ({ id: "attempt-1" })),
      findMany: vi.fn(async () =>
        Array.from({ length: options.priorSetupFailures ?? 0 }, () => ({
          status: "setup_failed",
          error: "Run setup failed; retrying",
        })),
      ),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.threadId,
        groupId: null,
        historyCompactionSummary: null,
        historyCompactedUpToSeq: null,
        nextMessageSeq: 1,
      })),
    },
    message: {
      findMany: vi.fn(async () =>
        options.attachments && !options.steering
          ? [
              {
                id: "message-1",
                role: "user",
                runId: run.id,
                seq: 1,
                blocks: [attachment],
              },
            ]
          : [],
      ),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
    },
    task: { findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Sweep the inbox" })) },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    connection: { findMany: vi.fn(async () => []) },
    userModelPreference: { findFirst: vi.fn(async () => null) },
    secret: { findFirst: vi.fn(async () => null) },
    userModelCredential: { findFirst: vi.fn(async () => null) },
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
    scratchpadItem: { findMany: vi.fn(async () => []) },
    externalEffect: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "effect-1",
        ...data,
      })),
      updateMany: vi.fn(async () => ({ count: 1 })),
      upsert: vi.fn(async (_args: { create: Record<string, unknown>; update: Record<string, unknown> }) => ({})),
    },
    ...(pcTracked
      ? {
          desktopBotDevice: { findUnique: vi.fn(async () => ({ deviceKey: "home-key" })) },
          desktopDevice: { findUnique: vi.fn(async () => ({ name: "MAC" })) },
        }
      : {}),
    artifact: {
      findMany: vi.fn(async () =>
        options.attachments
          ? [
              {
                id: "artifact-1",
                storageKey: "private-storage-key",
                name: attachment.name,
                mimeType: attachment.mimeType,
                size: 4,
              },
            ]
          : [],
      ),
    },
  };
  /** How many replies were already published each time the workspace was copied. */
  const finalizedWhenExporting: number[] = [];
  const sandbox = {
    describe: () => ({ id: "e2b", capabilities: { graphical: false } }),
    ...(options.pcAway ? { hostPresence: vi.fn(async () => "offline" as const) } : {}),
    // Here when the run is claimed, gone by the first computer call.
    ...(options.pcLeaves
      ? { hostPresence: vi.fn(async (): Promise<"connected" | "offline"> => "offline").mockResolvedValueOnce("connected") }
      : {}),
    ...(options.desktopUnanswered === "offline-check"
      ? { provisionKind: vi.fn(async () => { throw unanswered(); }) }
      : {}),
    ...(options.desktopUpdating === "pc-away-check" ? { hostPresence: vi.fn(updating) } : {}),
    ...(options.desktopUpdating === "offline-check" ? { provisionKind: vi.fn(updating) } : {}),
    environment: options.native
      ? vi.fn(async () => {
          if (options.nativeUnavailable) throw new Error("native app is closed");
          return options.mac
            ? { platform: "darwin", home: "/Users/example", shell: "/bin/zsh" }
            : { platform: "win32", home: "C:\\Users\\example", shell: "powershell.exe" };
        })
      : undefined,
    listFiles: vi.fn(async () => [{ path: "notes.txt", kind: "file", size: 4 }]),
    readFile: vi.fn(async () =>
      new TextEncoder().encode("const MAX_RETRIES = 3;\nconst TIMEOUT_MS = 1000;\n"),
    ),
    writeFile: vi.fn(async () => undefined),
    releaseScreen: vi.fn(async () => undefined),
    exportWorkspace: vi.fn(async function* () {
      // finalizeRun is declared below; it is only read once the run reaches its closing copy.
      finalizedWhenExporting.push(finalizeRun.mock.calls.length);
      if (options.exportError) throw options.exportError;
      yield* [];
    }),
  };
  if (options.copyFailureOnce)
    sandbox.writeFile.mockRejectedValueOnce(new Error("temporary copy failure"));
  const finalizeRun = vi.fn(async () => ({ continuationRunId: null }));
  const enqueue = vi.fn(async (job: unknown) => {
    if (options.checkpointEnqueueError && (job as { name?: string }).name === "computer.checkpoint")
      throw options.checkpointEnqueueError;
  });
  const append = vi.fn(async (_input: { type: string; runId?: string; payload: Record<string, unknown> }) => undefined);
  const transactionalPrisma = Object.assign(prisma, {
    $transaction: vi.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma)),
  });
  const executor = createRunExecutor({
    prisma: withEmptyModels(transactionalPrisma),
    deploymentModelKey: "fake-deployment-key",
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox,
    home: {
      commit: vi.fn(async () => "fixture-revision"),
      exportHome: vi.fn(async function* () {}),
    },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: {
      resolve: async () => {
        if (options.setupError) throw options.setupError;
        return null;
      },
    },
    artifacts: { get: vi.fn(async () => new Uint8Array([1, 2, 3, 4])) },
    events: {
      append,
      claimSteering: vi.fn(async () => [
        { id: "steering-1", messageId: "message-2", text: "Look at this", blocks: [attachment] },
      ]),
      finalizeRun,
      pauseRunForTakeover: vi.fn(async () => false),
    },
    jobs: { enqueue },
    notifications: { send: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);

  await executor.continueRun(
    run.id,
    "worker-1",
    options.onRunStarted
      ? () => {
          expect(run.status).toBe("running");
          options.onRunStarted!();
        }
      : undefined,
  );
  const sleepJobs = enqueue.mock.calls
    .map((call) => (call as unknown[])[0] as { name: string })
    .filter((job) => job.name === "computer.sleep");
  return {
    finalizeRun,
    finalizedWhenExporting,
    sandbox,
    sleepJobs,
    toolResults,
    enqueue,
    append,
    runtimeRun,
    steeringInputs,
    prisma: transactionalPrisma,
    run,
  };
}

beforeEach(() => {
  sink.events.length = 0;
  installLogger(createLogger({ service: "test", sinks: [sink] }));
  provisionComputer.mockReset();
  provisionComputer.mockResolvedValue(COMPUTER);
});

afterEach(() => {
  vi.clearAllMocks();
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
});

describe("run computer provisioning", () => {
  it("settles a missing computer before the model without a perpetual retry", async () => {
    const { finalizeRun, runtimeRun, prisma, enqueue, run } = await runRoutine([], {
      missingComputer: true,
    });
    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        runId: run.id,
        outcome: "failed",
        error: "Bot has no computer",
        leaseOwner: "worker-1",
        leaseFence: 1,
        attemptId: "attempt-1",
      }),
    );
    expect(prisma.run.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: run.id, status: "running", leaseOwner: "worker-1", leaseFence: 1 },
        data: { error: "Bot has no computer" },
      }),
    );
    expect(prisma.attempt.create).toHaveBeenCalledExactlyOnceWith({
      data: { runId: run.id, fence: 1, status: "running" },
    });
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(run).not.toHaveProperty("startedAt");
    expect(
      enqueue.mock.calls.some(([job]) => (job as { name: string }).name === "run.continue"),
    ).toBe(false);
  });

  it("does not record or finalize a preflight attempt after losing its fence", async () => {
    const { finalizeRun, runtimeRun, prisma } = await runRoutine([], {
      missingComputer: true,
      preflightClaimLost: true,
    });
    expect(prisma.attempt.create).not.toHaveBeenCalled();
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(runtimeRun).not.toHaveBeenCalled();
  });
  it("retries handed-off setup failures with durable attempt accounting and backoff", async () => {
    const onRunStarted = vi.fn();
    const { run, enqueue, runtimeRun, prisma } = await runRoutine([], {
      setupError: new Error("fixture setup outage"),
      onRunStarted,
    });
    expect(onRunStarted).toHaveBeenCalledExactlyOnceWith();
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(run.status).toBe("queued");
    expect(prisma.attempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "setup_failed" }),
      }),
    );
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "run.continue",
        payload: { runId: run.id },
        availableAt: expect.any(Date),
      }),
    );
  });

  it("retains the setup-failure limit after handing off a run", async () => {
    const onRunStarted = vi.fn();
    const { enqueue, finalizeRun } = await runRoutine([], {
      setupError: new Error("fixture setup outage"),
      onRunStarted,
      priorSetupFailures: 7,
    });
    expect(onRunStarted).toHaveBeenCalledExactlyOnceWith();
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("never starts the computer for a run that does not use it", async () => {
    const { finalizeRun, sandbox, sleepJobs } = await runRoutine([]);

    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).not.toHaveBeenCalled();
    expect(sandbox.releaseScreen).not.toHaveBeenCalled();
    expect(sleepJobs).toEqual([]);
  });

  it.each(["file", "image"] as const)(
    "keeps %s attachments lazy and images available to the model",
    async (attachments) => {
      const { finalizeRun, sandbox, runtimeRun } = await runRoutine([], { attachments });
      expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
      expect(provisionComputer).not.toHaveBeenCalled();
      expect(sandbox.writeFile).not.toHaveBeenCalled();
      if (attachments === "image") {
        expect(runtimeRun.mock.calls[0]?.[0].currentTurnImages).toEqual([
          expect.objectContaining({ mimeType: "image/png", data: new Uint8Array([1, 2, 3, 4]) }),
        ]);
      }
      expect(sink.events).toContainEqual(
        expect.objectContaining({ message: "run.computer", reason: "none", ready: false }),
      );
      expect(JSON.stringify(sink.events)).not.toContain("private-upload");
      expect(JSON.stringify(sink.events)).not.toContain("private-storage-key");
    },
  );

  it.each([false, true])(
    "copies pending attachments before the first tool, including steering: %s",
    async (steering) => {
      const { finalizeRun, sandbox } = await runRoutine(
        [
          { name: "list_files", args: { path: "" } },
          { name: "list_files", args: { path: "" } },
        ],
        { attachments: "file", steering },
      );
      expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
      expect(provisionComputer).toHaveBeenCalledOnce();
      expect(sandbox.writeFile).toHaveBeenCalledOnce();
      expect(sandbox.writeFile.mock.invocationCallOrder[0]).toBeLessThan(
        sandbox.listFiles.mock.invocationCallOrder[0]!,
      );
      expect(sink.events.filter((event) => event.message === "computer.requested")).toEqual([
        expect.objectContaining({ reason: "tool", tool: "list_files" }),
      ]);
    },
  );

  it("shares provisioning and copies attachments once across parallel tools", async () => {
    const { sandbox, finalizeRun } = await runRoutine(
      [
        { name: "list_files", args: { path: "" } },
        { name: "list_files", args: { path: "" } },
      ],
      { attachments: "file", parallel: true },
    );
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).toHaveBeenCalledOnce();
    expect(sandbox.writeFile).toHaveBeenCalledOnce();
    expect(sandbox.listFiles).toHaveBeenCalledTimes(2);
  });

  it("retries a transient attachment copy before a later tool without reprovisioning", async () => {
    const { sandbox, finalizeRun } = await runRoutine(
      [
        { name: "list_files", args: { path: "" } },
        { name: "list_files", args: { path: "" } },
      ],
      { attachments: "file", copyFailureOnce: true, toolFailure: "recover" },
    );
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).toHaveBeenCalledOnce();
    expect(sandbox.writeFile).toHaveBeenCalledTimes(2);
    expect(sandbox.listFiles).toHaveBeenCalledOnce();
  });

  it("delivers steering text and inline images without copying onto an already-started computer", async () => {
    const { sandbox, finalizeRun, steeringInputs } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      { attachments: "image", steering: true, steeringAfterFirst: true, copyFailureOnce: true },
    );
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).toHaveBeenCalledOnce();
    expect(sandbox.writeFile).not.toHaveBeenCalled();
    expect(steeringInputs).toEqual([
      expect.objectContaining({
        historyText: "Look at this",
        images: [
          expect.objectContaining({ mimeType: "image/png", data: new Uint8Array([1, 2, 3, 4]) }),
        ],
      }),
    ]);
  });

  it("copies steering attachments onto an already-started computer before the next tool", async () => {
    const { sandbox, finalizeRun } = await runRoutine(
      [
        { name: "list_files", args: { path: "" } },
        { name: "list_files", args: { path: "" } },
      ],
      { attachments: "file", steering: true, steeringAfterFirst: true },
    );
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).toHaveBeenCalledOnce();
    expect(sandbox.writeFile).toHaveBeenCalledOnce();
    expect(sandbox.writeFile.mock.invocationCallOrder[0]).toBeGreaterThan(
      sandbox.listFiles.mock.invocationCallOrder[0]!,
    );
    expect(sandbox.writeFile.mock.invocationCallOrder[0]).toBeLessThan(
      sandbox.listFiles.mock.invocationCallOrder[1]!,
    );
  });

  it("does not boot for a steering attachment without computer tools", async () => {
    await runRoutine([], { attachments: "image", steering: true });
    expect(provisionComputer).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps native chat lazy when native access is unavailable: %s",
    async (nativeUnavailable) => {
      const { finalizeRun, sandbox } = await runRoutine([], { native: true, nativeUnavailable });
      expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
      expect(provisionComputer).not.toHaveBeenCalled();
      expect(sandbox.environment).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "desktop", botId: "home-1" }),
        expect.anything(),
      );
    },
  );

  it("guides interactive Mac previews through the default browser without changing routines", async () => {
    const interactive = await runRoutine([], { native: true, mac: true, interactive: true, attachments: "file" });
    expect(interactive.runtimeRun.mock.calls[0]?.[0].instructions).toContain("use macOS open with the quoted URL");
    const routine = await runRoutine([], { native: true, mac: true });
    expect(routine.runtimeRun.mock.calls[0]?.[0].instructions).not.toContain("use macOS open with the quoted URL");
    const windows = await runRoutine([], { native: true, interactive: true, attachments: "file" });
    expect(windows.runtimeRun.mock.calls[0]?.[0].instructions).not.toContain("use macOS open with the quoted URL");
  });

  it("starts the computer the first time a tool needs it and reuses it", async () => {
    const { finalizeRun, sandbox, sleepJobs, toolResults } = await runRoutine([
      { name: "list_files", args: { path: "" } },
      { name: "list_files", args: { path: "" } },
    ]);

    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(provisionComputer).toHaveBeenCalledOnce();
    expect(provisionComputer).toHaveBeenCalledWith(
      expect.anything(),
      "computer-1",
      expect.objectContaining({ runId: "run-1" }),
      "bot",
    );
    expect(sandbox.listFiles).toHaveBeenCalledTimes(2);
    expect(sandbox.listFiles).toHaveBeenCalledWith(COMPUTER, expect.any(String), expect.anything());
    expect(toolResults[0]).toMatchObject({ entries: [{ path: "notes.txt" }] });
    expect(sleepJobs).toHaveLength(1);
    expect(sandbox.releaseScreen).toHaveBeenCalledWith(COMPUTER, expect.anything());
  });

  it("replaces one exact range instead of rewriting the whole file", async () => {
    const { sandbox, toolResults } = await runRoutine([
      {
        name: "edit_file",
        args: {
          path: "config.ts",
          old_string: "const MAX_RETRIES = 3;",
          new_string: "const MAX_RETRIES = 5;",
        },
      },
    ]);

    expect(toolResults[0]).toMatchObject({ ok: true, path: "config.ts", replacements: 1 });
    expect(sandbox.readFile).toHaveBeenCalledWith(
      COMPUTER,
      expect.stringContaining("config.ts"),
      expect.anything(),
      expect.anything(),
    );
    expect(sandbox.writeFile).toHaveBeenCalledOnce();
    const written = (
      sandbox.writeFile.mock.calls[0] as unknown as [
        unknown,
        { path: string; content: Uint8Array },
      ]
    )[1];
    expect(new TextDecoder().decode(written.content)).toBe(
      "const MAX_RETRIES = 5;\nconst TIMEOUT_MS = 1000;\n",
    );
  });

  it("completes the run when its closing workspace checkpoint fails", async () => {
    const { finalizeRun, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      {
        attachments: "file",
        exportError: new Error("Boat API request failed (HTTP 502, sandbox_direct_failed)"),
      },
    );

    expect(sandbox.exportWorkspace).toHaveBeenCalled();
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(sink.events).toContainEqual(
      expect.objectContaining({ level: "warn", message: "computer.checkpoint_deferred" }),
    );
  });

  it("hands a PC turn's workspace copy to a background job instead of delaying the reply", async () => {
    const { finalizeRun, finalizedWhenExporting, enqueue, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      { native: true, attachments: "file" },
    );

    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: "completed" }));
    expect(sandbox.exportWorkspace).not.toHaveBeenCalled();
    expect(finalizedWhenExporting).toEqual([]);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "computer.checkpoint",
        payload: { computerId: expect.any(String), botId: expect.any(String), runId: expect.any(String) },
        // A copy already running is never detached by a newer turn's request.
        keepExisting: true,
        replaceLockedBefore: expect.any(Date),
      }),
    );
  });

  it("queues no copy for a PC turn that changed nothing", async () => {
    const { enqueue, sandbox } = await runRoutine([{ name: "list_files", args: { path: "" } }], {
      native: true,
    });

    expect(sandbox.exportWorkspace).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalledWith(expect.objectContaining({ name: "computer.checkpoint" }));
  });

  it("copies a PC's workspace itself, after the reply, when the copy job cannot be queued", async () => {
    const { finalizeRun, finalizedWhenExporting, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      { native: true, attachments: "file", checkpointEnqueueError: new Error("queue unavailable") },
    );

    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "completed" }));
    expect(sandbox.exportWorkspace).toHaveBeenCalledOnce();
    expect(finalizedWhenExporting).toEqual([1]);
  });

  it("still copies a server computer's workspace before publishing the reply", async () => {
    const { finalizedWhenExporting } = await runRoutine([{ name: "list_files", args: { path: "" } }], {
      attachments: "file",
    });

    expect(finalizedWhenExporting).toEqual([0]);
  });

  it("starts the computer before handing its screen to the user", async () => {
    await runRoutine([], { takeover: true });

    expect(provisionComputer).toHaveBeenCalledOnce();
  });

  it("restarts the idle timer when it asks the user to take over", async () => {
    const { sleepJobs } = await runRoutine([], { takeover: true });

    // One from starting the computer, one from the takeover request.
    expect(sleepJobs).toHaveLength(2);
  });

  it("keeps setup-failure retry semantics when the computer cannot start", async () => {
    provisionComputer.mockRejectedValue(new Error("provider unavailable"));

    await expect(runRoutine([{ name: "list_files", args: { path: "" } }])).rejects.toThrow(
      "Run setup failed; retrying",
    );
    expect(provisionComputer).toHaveBeenCalledOnce();
  });

  it("reports a setup failure after the turn reached the PC instead of replaying it", async () => {
    provisionComputer.mockRejectedValue(new Error("Local computer request is too large"));

    const { finalizeRun, enqueue } = await runRoutine([{ name: "list_files", args: { path: "" } }], {
      desktopDispatched: true,
    });

    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        outcome: "failed",
        error:
          "Desktop turn interrupted while preparing its computer: Local computer request is too large. Check what the Mico already did, then send a new message.",
      }),
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("fails the run instead of retrying once setup has failed too many times in a row", async () => {
    provisionComputer.mockRejectedValue(new Error("provider unavailable"));

    const { finalizeRun, enqueue, prisma } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      { priorSetupFailures: 7 },
    );

    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: "failed", error: "provider unavailable" }),
    );
    expect(enqueue).not.toHaveBeenCalled();
    // Busy-computer and database waits between failures neither count nor reset the streak.
    expect(prisma.attempt.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ NOT: { status: "setup_failed", error: null } }),
      }),
    );
  });

  const DESKTOP_UNANSWERED = "Your PC did not answer in time. Check that Mycellios Desktop is open and online, then try again.";
  const continueJobs = (enqueue: { mock: { calls: unknown[][] } }) =>
    enqueue.mock.calls.filter(([job]) => (job as { name: string }).name === "run.continue");

  it("retries a message whose offline-workspace check timed out, without moving it to a server", async () => {
    const { finalizeRun, runtimeRun, prisma, enqueue, run, sandbox } = await runRoutine([], {
      native: true, desktopUnanswered: "offline-check",
    });
    expect((sandbox as { provisionKind?: unknown }).provisionKind).toHaveBeenCalledOnce();
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(run).toMatchObject({ status: "queued", error: "Run setup failed; retrying" });
    expect(prisma.attempt.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "setup_failed", error: "Run setup failed; retrying" }),
    }));
    expect(continueJobs(enqueue)).toEqual([[expect.objectContaining({
      payload: { runId: run.id }, availableAt: expect.any(Date),
    })]]);
  });

  it("ends an offline-workspace check that never answers with a plain sentence at the setup limit", async () => {
    const { finalizeRun, runtimeRun, enqueue } = await runRoutine([], {
      native: true, desktopUnanswered: "offline-check", priorSetupFailures: 7,
    });
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: "failed", error: DESKTOP_UNANSWERED }),
    );
    expect(continueJobs(enqueue)).toEqual([]);
  });

  it("retries a turn whose Desktop check timed out before anything reached the PC", async () => {
    const onRunStarted = vi.fn();
    const { finalizeRun, prisma, enqueue, run } = await runRoutine([], {
      desktopUnanswered: "turn-start", onRunStarted,
    });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(run.status).toBe("queued");
    expect(prisma.attempt.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "setup_failed", error: "Run setup failed; retrying" }),
    }));
    expect(continueJobs(enqueue)).toHaveLength(1);
  });

  it("ends a turn whose Desktop check never answers with a plain sentence at the setup limit", async () => {
    const { finalizeRun, enqueue } = await runRoutine([], {
      desktopUnanswered: "turn-start", onRunStarted: vi.fn(), priorSetupFailures: 7,
    });
    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: "failed", error: DESKTOP_UNANSWERED }),
    );
    expect(continueJobs(enqueue)).toEqual([]);
  });

  it("waits for a relay handing its PCs to a new server version, past the setup limit", async () => {
    const { finalizeRun, enqueue, run, prisma } = await runRoutine([], {
      desktopHandingOff: true, onRunStarted: vi.fn(), priorSetupFailures: 7,
    });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(run.status).toBe("queued");
    expect(prisma.attempt.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "setup_failed", error: null }),
    }));
    expect(continueJobs(enqueue)).toHaveLength(1);
  });

  it.each(["pc-away-check", "offline-check"] as const)(
    "releases the lease when the %s meets a server update, however long it lasts",
    async (desktopUpdating) => {
      const { finalizeRun, runtimeRun, enqueue, run, prisma } = await runRoutine([], {
        native: true, desktopUpdating, priorSetupFailures: 7,
      });
      expect(runtimeRun).not.toHaveBeenCalled();
      expect(finalizeRun).not.toHaveBeenCalled();
      // No attempt, so a long update never adds up to the setup-failure limit.
      expect(prisma.attempt.create).not.toHaveBeenCalled();
      expect(run).toMatchObject({ status: "queued", error: null, leaseOwner: null, leaseExpiresAt: null });
      expect(prisma.run.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: expect.objectContaining({ status: "running", leaseOwner: "worker-1", leaseFence: 1 }),
      }));
      const jobs = continueJobs(enqueue);
      expect(jobs).toEqual([[expect.objectContaining({ payload: { runId: run.id } })]]);
      const { availableAt } = jobs[0]![0] as { availableAt: Date };
      expect(availableAt.getTime()).toBeLessThanOrEqual(Date.now() + 10_000);
    },
  );

  it("keeps a released server turn waiting for its PC through a server update", async () => {
    const { runtimeRun, enqueue, run } = await runRoutine([], {
      native: true, desktopUpdating: "pc-away-check", pausedForPc: true,
    });
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(run).toMatchObject({
      status: "queued", leaseOwner: null, serverLoop: true, waitingForDevice: "home-key",
      startedAt: new Date("2026-01-01T00:00:00Z"),
    });
    expect(continueJobs(enqueue)).toHaveLength(1);
  });

  it("queues nothing when another worker took the run during a server update", async () => {
    const { runtimeRun, enqueue } = await runRoutine([], {
      native: true, desktopUpdating: "pc-away-check", requeueClaimLost: true,
    });
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(continueJobs(enqueue)).toEqual([]);
  });

  it("starts a Pi routine on the server while its PC is away and pauses it at the first computer call", async () => {
    const { finalizeRun, enqueue, run, prisma, runtimeRun, toolResults, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }, { name: "shell", args: { command: "dir" } }],
      { native: true, pcAway: true, onRunStarted: vi.fn() },
    );
    // The turn ran here, told that the PC is away, with its PC tools still offered.
    expect(runtimeRun).toHaveBeenCalledOnce();
    expect(runtimeRun.mock.calls[0]![0].instructions).toContain(
      "This Mico's PC, MAC, is away, so this turn runs on the server without it.",
    );
    expect(runtimeRun.mock.calls[0]![1]).toMatchObject({ serverLoop: true });
    // Nothing reached the PC: no environment read and no computer.
    expect(sandbox.environment).not.toHaveBeenCalled();
    expect(provisionComputer).not.toHaveBeenCalled();
    // Both calls hear the one pause; the turn was saved with the first call still to run.
    const pause = expect.objectContaining({ details: { pcAway: "paused" }, terminate: true });
    expect(toolResults).toEqual([pause, pause]);
    expect(prisma.externalEffect.upsert).toHaveBeenCalledOnce();
    expect(JSON.parse(String(prisma.externalEffect.upsert.mock.calls[0]![0].create.result)))
      .toMatchObject({ pendingCall: "exec-0" });
    // The run waits for its PC with its loop recorded on the server, and never finished.
    expect(run).toMatchObject({ status: "queued", serverLoop: true, waitingForDevice: "home-key", leaseOwner: null });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(continueJobs(enqueue)).toEqual([]);
    expect(sink.events).toContainEqual(expect.objectContaining({ message: "run.pc_away_paused", tool: "list_files" }));
  });

  it("pauses a server turn again when its PC leaves after the turn continued with it", async () => {
    const { finalizeRun, run, runtimeRun, toolResults, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }, { name: "shell", args: { command: "dir" } }],
      { native: true, pcLeaves: true, onRunStarted: vi.fn() },
    );
    // The PC answered when the run was claimed, so the turn did not start as away.
    expect(runtimeRun).toHaveBeenCalledOnce();
    expect(runtimeRun.mock.calls[0]![1]).toMatchObject({ serverLoop: true });
    expect(runtimeRun.mock.calls[0]![0].instructions).not.toContain("is away, so this turn runs on the server");
    // It asked again before the first computer call, found the PC gone and paused before it ran.
    expect(sandbox.listFiles).not.toHaveBeenCalled();
    const pause = expect.objectContaining({ details: { pcAway: "paused" }, terminate: true });
    expect(toolResults).toEqual([pause, pause]);
    expect(run).toMatchObject({ status: "queued", serverLoop: true, waitingForDevice: "home-key", leaseOwner: null });
    expect(finalizeRun).not.toHaveBeenCalled();
    expect(sink.events).toContainEqual(expect.objectContaining({ message: "run.pc_away_paused", tool: "list_files" }));
  });

  it("starts the person's own message on the server while its PC is away, pauses it and tells the chat", async () => {
    const { finalizeRun, append, run, runtimeRun, toolResults, sandbox } = await runRoutine(
      [{ name: "list_files", args: { path: "" } }],
      { native: true, pcAway: true, interactive: true, onRunStarted: vi.fn() },
    );
    expect(run.trigger).toBe("user");
    expect(runtimeRun).toHaveBeenCalledOnce();
    expect(runtimeRun.mock.calls[0]![1]).toMatchObject({ serverLoop: true });
    expect(sandbox.environment).not.toHaveBeenCalled();
    expect(toolResults).toEqual([expect.objectContaining({ details: { pcAway: "paused" }, terminate: true })]);
    expect(run).toMatchObject({ status: "queued", serverLoop: true, waitingForDevice: "home-key" });
    expect(finalizeRun).not.toHaveBeenCalled();
    // The open chat hears that the turn waits for MAC, after it had started.
    const types = append.mock.calls.map(([input]) => input.type);
    expect(types.indexOf("run.checkpointed")).toBeGreaterThan(types.indexOf("run.started"));
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      type: "run.checkpointed",
      runId: "run-1",
      payload: { reason: "pc_away", pcName: "MAC", waitingSince: expect.any(String) },
    }));
  });

  it.each([
    ["reached the PC", { desktopDispatched: true, desktopUnanswered: "turn-start" }, []],
    ["ran a tool", { desktopUnanswered: "after-tools" }, [{ name: "list_files", args: { path: "" } }]],
  ] as const)("never replays a turn that %s when a later Desktop check gets no answer", async (_, options, calls) => {
    const { finalizeRun, enqueue } = await runRoutine([...calls], { ...options, onRunStarted: vi.fn() });
    expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed" }));
    expect(continueJobs(enqueue)).toEqual([]);
  });

  it.each([undefined, "abort", "recover"] as const)(
    "finishes rate-limited runs without retrying when the model handles tool failure as %s",
    async (toolFailure) => {
      const error = new SandboxRateLimitError({ cause: new Error("Provider account limit") });
      provisionComputer.mockRejectedValue(error);

      const { finalizeRun, enqueue } = await runRoutine(
        [{ name: "list_files", args: { path: "" } }],
        { toolFailure },
      );

      expect(provisionComputer).toHaveBeenCalledOnce();
      expect(finalizeRun).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ outcome: "failed", error: error.message }),
      );
      expect(enqueue).not.toHaveBeenCalled();
    },
  );
});

/** Models the run reads but these tests do not care about behave as empty tables. */
function withEmptyModels<T extends object>(prisma: T): T {
  const empty = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
    updateMany: async () => ({ count: 0 }),
  };
  return new Proxy(prisma, {
    get: (target, key) => (key in target ? target[key as keyof T] : empty),
  });
}

it('fails a repeated-call loop rather than recording the unfinished task as completed',async()=>{
 const {finalizeRun}=await runRoutine(Array.from({length:7},()=>({name:'list_files',args:{path:'.'}})),{emitToolEvents:true});
 expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({outcome:'failed',error:expect.stringContaining('I got stuck calling')}));
 expect(finalizeRun).not.toHaveBeenCalledWith(expect.objectContaining({outcome:'completed'}));
});

// These executor fixtures isolate post-admission behavior. Real concurrent SQL
// admission is exercised by scripts/verify-workspace-sync-db.ts.
vi.mock("@mycellios/db", async (load) => ({
  ...await load<typeof import("@mycellios/db")>(),
  claimMicoRun: vi.fn(async (prisma: AdmissionPrismaClient, _run: unknown, where: unknown, data: unknown) =>
    prisma.run.updateMany({ where, data } as Parameters<AdmissionPrismaClient["run"]["updateMany"]>[0])),
}));
