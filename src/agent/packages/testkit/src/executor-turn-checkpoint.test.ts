import type { PrismaClient as AdmissionPrismaClient } from "@mycellios/db";
import type { NativeEngineState } from "@mycellios/adapter-kit";
import { desktopAgentSegmentId } from "../../adapters/src/desktop-agent-segment.js";
import { ComputerUpdatingError } from "../../adapters/src/computer-errors.js";
import { ModelAccountError, type AdapterContext, type AgentRunModel } from "@mycellios/adapter-kit";
import { APPROVED_ACTION_NOT_RUN_ERROR, MODEL_RETRY_ACTIVITY } from "@mycellios/core";
import { desktopDiagnosticMessage } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycle from "../../adapters/src/computer-lifecycle.js";
import { createRunExecutor } from "../../adapters/src/executor.js";
import { ALL_TOOL_SCHEMAS_EAGER, PiAgentRuntime } from "../../adapters/src/pi-runtime.js";
import { startModelEmulator } from "./model-emulator.js";
import { nativeAgentProtocolError, withNativeQuotaReset } from "../../adapters/src/native-agent-errors.js";

vi.mock("../../adapters/src/computer-lifecycle.js", async (original) => ({
  ...(await original<typeof ComputerLifecycle>()),
  acquireComputerExecutionLease: async () => null,
  acquireDedicatedScreenLeaseFence: async () => null,
  holdComputerExecutionLeaseForTakeover: async () => true,
  provisionComputer: async () => ({
    id: "fixture-computer",
    botId: "fixture-bot",
    kind: "fake",
    providerRef: "fixture-computer",
  }),
}));

function fixture(
  model: AgentRunModel,
  encryptedCheckpoint = false,
  toolName = "fixture_write",
  requireApproval = true,
  runtime = new PiAgentRuntime({ maxEagerToolSchemas: ALL_TOOL_SCHEMAS_EAGER }),
  nativeQuota = false,
  desktop = false,
) {
  const run = {
    id: "fixture-run",
    botId: "fixture-bot",
    threadId: "fixture-thread",
    taskId: "fixture-task",
    spaceId: "fixture-space",
    userId: "fixture-owner",
    status: "queued",
    trigger: "routine",
    // A routine without its source is restricted to review tools. These turns use a live routine.
    get routineId() { return this.trigger === "routine" ? "fixture-routine" : null; },
    leaseFence: 0,
    checkpoint: null as string | null,
    modelExecution: null as unknown,
    wakeAt: null as Date | null,
  };
  const botSettings = {
    agentEngine: "pi",
    modelProvider: model.provider,
    modelId: model.id,
    thinkingLevel: null,
    micoPreferences: {} as { automaticBackup?: boolean },
  };
  const ownerDefaults: { automaticBackup?: boolean; pendingBackupDailyMicros?: number } = {};
  // Automatic model mode (the account's User.automaticModel).
  const account: { automatic?: boolean } = {};
  // The Mico's own PC: what it reports about its CLI sign-ins, and an image in the chat.
  const quotaProbes: boolean[] = [];
  const pc: { computerKind?: "desktop"; engines?: NativeEngineState; image?: boolean } = {};
  const credential = {
    id: "fixture-credential",
    provider: model.provider,
    defaultModel: model.id,
    secretId: "fixture-key",
    userPreferences: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const task = { id: run.taskId, prompt: "Read evidence then complete the fixture." };
  const quotaRuns: { modelExecution: unknown }[] = [];
  const channel = { id: "", identityId: "verified-identity", approved: true };
  const connection = { available: true };
  // Other connections and saved backups of the account, for failover tests.
  const extraConnections: Array<typeof credential> = [];
  const routeHolds: Array<Record<string, any>> = [];
  const savedBackups: Array<{ provider: string; modelId: string; position: number; credentialId: string; thinkingLevel: null }> = [];
  const admission = { checkWakeAt: false };
  let attempts = 0;
  const effects: Record<string, unknown>[] = [];
  const empty = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
    updateMany: async () => ({ count: 0 }),
  };
  const prisma = new Proxy(
    {
      user: {
        findUniqueOrThrow: async () => ({ micoDefaults: ownerDefaults, automaticModel: account.automatic }),
        get findUnique() {
          return account.automatic
            ? async () => ({ micoDefaults: ownerDefaults, automaticModel: true })
            : undefined;
        },
      },
      $contentEncryption: () =>
        encryptedCheckpoint
          ? {
              ring: {
                encryptWrites: true,
                byId: async () => ({
                  id: "fixture-key",
                  spaceId: "fixture-space",
                  version: 1,
                  key: new Uint8Array(32).fill(7),
                }),
              },
            }
          : undefined,
      spaceSettingOverride: { findUnique: async () => null },
      userActionApprovalRule: {
        findMany: async () => [
          {
            effect: requireApproval ? "require_approval" : "allow",
            matchKind: "tool",
            matchValue: toolName,
          },
        ],
      },
      artifact: {
        ...empty,
        findMany: async () => pc.image ? [{ id: "fixture-image", storageKey: "fixture-image", name: "shot.png", size: 4 }] : [],
      },
      message: {
        ...empty,
        findMany: async () => pc.image ? [{
          id: "fixture-source", threadId: run.threadId, seq: 1, role: "user", runId: run.id,
          replyToMessageId: null, replyQuote: null, replyTo: null, createdAt: new Date(0),
          blocks: [{ kind: "text", text: "what is in this screenshot?" },
            { kind: "image", artifactId: "fixture-image", mimeType: "image/png", name: "shot.png" }],
        }] : [],
        findUnique: async () => channel.id
          ? { role: "user", blocks: [{ kind: "channel_message", channelId: channel.id }] } : null,
        create: async ({ data }: { data: object }) => ({ id: "fixture-message", ...data }),
      },
      event: { ...empty, create: async ({ data }: { data: object }) => ({ seq: 1, ...data }) },
      usageRecord: { createMany: async () => ({ count: 1 }) },
      run: {
        findUnique: async () => ({ ...run }),
        findUniqueOrThrow: async () => ({ ...run }),
        findFirst: async ({ where }: { where: { modelExecution?: { equals: string } } }) =>
          where.modelExecution ? quotaRuns.findLast(({ modelExecution }) =>
            (modelExecution as { quotaBackup?: { scope: string } })?.quotaBackup?.scope === where.modelExecution!.equals,
          ) ?? null : null,
        updateMany: async ({ data, where }: { data: { status?: string }; where?: { AND?: unknown[] } }) => {
          if (admission.checkWakeAt && where?.AND && run.wakeAt && run.wakeAt > new Date()) return { count: 0 };
          Object.assign(run, data);
          return { count: 1 };
        },
      },
      routine: {
        ...empty,
        findUnique: async () => ({
          id: run.routineId, spaceId: run.spaceId, userId: run.userId, botId: run.botId,
          createdByTokenName: null, createdByTokenId: null,
        }),
      },
      task: { findUniqueOrThrow: async () => task, updateMany: async () => ({ count: 1 }) },
      bot: {
        ...empty,
        findFirst: async () => ({ micoPreferences: botSettings.micoPreferences }),
        update: async () => ({}),
        findUniqueOrThrow: async () => ({
          id: run.botId,
          name: "Fixture",
          title: "Fixture",
          description: "Fixture",
          ...botSettings,
          spaceId: run.spaceId,
          userId: run.userId,
          updatedAt: new Date(0),
          computerId: "fixture-computer",
          computerSwitching: false,
          memoryScope: null,
          computer: {
            id: "fixture-computer",
            scope: "dedicated",
            kind: pc.computerKind ?? "fake",
            homeKey: "fixture-home",
          },
        }),
      },
      attempt: {
        ...empty,
        create: async () => ({ id: `fixture-attempt-${++attempts}` }),
        update: async () => ({}),
        updateMany: async () => ({ count: 1 }),
        count: async () => nativeQuota ? 1 : Math.max(1, attempts),
      },
      messagingIdentity: { findFirst: async () => ({ id: channel.identityId, provider: "fixture" }) },
      messagingChannelMember: { findFirst: async () => channel.approved ? { id: "membership" } : null },
      thread: {
        findFirst: async () => null,
        update: async () => ({ nextEventSeq: 1, nextMessageSeq: 1 }),
        findUniqueOrThrow: async () => ({
          id: run.threadId,
          groupId: null,
          nextMessageSeq: 1,
          historyCompactionSummary: null,
          historyCompactedUpToSeq: null,
        }),
      },
      deploymentSettings: {
        findUnique: async () => ({
          defaultModelProvider: model.provider,
          defaultModelId: model.id,
        }),
      },
      userModelCredential: {
        ...empty,
        findMany: async () => connection.available ? [credential, ...extraConnections] : [],
        findFirst: async ({ where }: { where: { id?: string } }) =>
          connection.available ? [credential, ...extraConnections].find((entry) => entry.id === where.id) ?? null : null,
      },
      modelRouteHold: {
        findMany: async () => routeHolds,
        findUnique: async ({ where }: { where: { userId_provider_credentialId_modelId: Record<string, string> } }) => {
          const key = where.userId_provider_credentialId_modelId;
          return routeHolds.find((hold) => ["userId", "provider", "credentialId", "modelId"].every((field) => hold[field] === key[field])) ?? null;
        },
        upsert: async ({ where, create, update }: { where: { userId_provider_credentialId_modelId: Record<string, string> }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
          const key = where.userId_provider_credentialId_modelId;
          const found = routeHolds.find((hold) => ["userId", "provider", "credentialId", "modelId"].every((field) => hold[field] === key[field]));
          if (found) Object.assign(found, update, { updatedAt: new Date() });
          else routeHolds.push({ ...create, updatedAt: new Date() });
          return found ?? routeHolds.at(-1);
        },
        deleteMany: async () => { const count = routeHolds.length; routeHolds.length = 0; return { count }; },
      },
      userModelRoleChoice: {
        findMany: async () => savedBackups.length ? savedBackups : nativeQuota ? [{
          provider: model.provider, modelId: model.id, position: 1,
          credentialId: credential.id, thinkingLevel: null,
        }] : [],
      },
      secret: {
        ...empty,
        findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id, ciphertext: "fixture-ciphertext" }),
      },
      $queryRaw: async () => [],
      $transaction: async (action: (tx: unknown) => Promise<unknown>) => action(prisma),
      externalEffect: {
        ...empty,
        findMany: async ({ where }: { where: Record<string, unknown> }) =>
          effects.filter((effect) =>
            Object.entries(where).every(
              ([key, value]) => typeof value === "object" || effect[key] === value,
            ),
          ),
        findUnique: async ({ where }: { where: { idempotencyKey: string } }) =>
          effects.find((effect) => effect.idempotencyKey === where.idempotencyKey) ?? null,
        create: async ({ data }: { data: object }) => {
          const effect = { id: `fixture-effect-${effects.length}`, ...data };
          effects.push(effect);
          return effect;
        },
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          const matching = effects.filter((effect) =>
            Object.entries(where).every(
              ([key, value]) => typeof value === "object" || effect[key] === value,
            ),
          );
          for (const effect of matching) Object.assign(effect, data);
          return { count: matching.length };
        },
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { idempotencyKey: string };
          create: object;
          update: object;
        }) => {
          const previous = effects.find((effect) => effect.idempotencyKey === where.idempotencyKey);
          if (previous) {
            Object.assign(previous, update);
            return previous;
          }
          const effect = { id: `fixture-effect-${effects.length}`, ...create };
          effects.push(effect);
          return effect;
        },
        deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
          for (let i = effects.length - 1; i >= 0; i--)
            if (
              Object.entries(where).every(
                ([key, value]) => typeof value === "object" || effects[i]![key] === value,
              )
            )
              effects.splice(i, 1);
          return { count: 1 };
        },
      },
    },
    {
      get(target, key) {
        return key in target ? target[key as keyof typeof target] : empty;
      },
    },
  );
  const finalizeRun = vi.fn(async (input) => {
    run.status = input.outcome;
    await prisma.externalEffect.deleteMany({
      where: { runId: run.id, kind: "runtime_checkpoint" },
    });
    return { continuationRunId: null };
  });
  const pauseRunForInput = vi.fn(async (input?: { nativeClaudeQuotaApproval?: boolean; modelSwitchApproval?: string }) => {
    run.status = "waiting_input";
    if (input?.nativeClaudeQuotaApproval) run.checkpoint = `native_claude_quota_pending:${input.modelSwitchApproval}`;
    return { continuationRunId: null };
  });
  const pauseRunForTakeover = vi.fn(async () => {
    run.status = "waiting_takeover";
    return { continuationRunId: null };
  });
  const writes = vi.fn(async (_args: unknown) => ({ ok: true }));
  const reads = vi.fn(async (_computer: unknown, _path: string, _context?: AdapterContext) =>
    new TextEncoder().encode("unique-executor-evidence"),
  );
  const enqueue = vi.fn(async (_job: { name: string; availableAt?: Date }) => undefined);
  const shutdown = new AbortController();
  const executor = createRunExecutor({
    shutdownSignal: shutdown.signal,
    prisma,
    runtime,
    mcpAllowPrivateEndpoint: true,
    deploymentModelKey: "fixture-key",
    mycelliosModelLimits: async () => undefined,
    managedBackupIds: async () => ["mycellios/managed/antseed/alternative"],
    managedAutomaticIds: async () => ({ free: true, paid: ["mycellios/managed/antseed/deepseek"] }),
    secretStore: {
      load: async (_ciphertext: string, id: string) =>
        id === "fixture-go" ? "go-key" : id === "fixture-mycellios" ? JSON.stringify({
          kind: "openai_compatible",
          apiKey: "local",
          baseUrl: "https://www.mycellios.com/v1",
          headers: { "x-mycellios-funding": "contribution-credits" },
          // Neither automatic route was saved as enabled.
          enabledModelIds: ["mycellios/another-model"],
        }) : id === "fixture-included" ? JSON.stringify({
          kind: "oauth",
          credential: { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3600_000 },
        }) : JSON.stringify({
          kind: "openai_compatible",
          apiKey: "local",
          baseUrl: id === "fixture-credits" ? "https://www.mycellios.com/v1" : model.baseUrl,
          ...(id === "fixture-credits" ? { headers: { "x-mycellios-funding": "contribution-credits" } } : {}),
          allowPrivateEndpoint: true,
          contextWindow: 160000,
          maxTokens: 1024,
        }),
    },
    connector: {
      discoverTools: async () => [
        {
          name: toolName,
          description: "Write the fixture",
          inputSchema: {
            type: "object",
            properties: { content: { type: "string" } },
            required: ["content"],
          },
        },
      ],
      async *execute(call: { args: Record<string, unknown> }) {
        writes(call.args);
        yield { type: "result", data: { ok: true, result: "fixture-approved-result" } };
      },
    },
    sandbox: {
      ...(desktop ? { provisionKind: async () => "desktop" } : {}),
      describe: () => ({ id: "fake", capabilities: { graphical: true } }),
      nativeEngineState: async (context: { resumeQuotaCheckpoint?: true }) => {
        quotaProbes.push(context.resumeQuotaCheckpoint === true);
        return pc.engines;
      },
      readFile: reads,
      writeFile: writes,
      async *exportWorkspace() {},
      releaseScreen: async () => undefined,
    },
    artifacts: { get: async () => new Uint8Array([1, 2, 3, 4]) },
    home: { commit: async () => "fixture-revision" },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: { resolve: async () => null },
    events: {
      notify: vi.fn(async () => undefined),
      append: vi.fn(async () => undefined),
      claimSteering: async () => [],
      finalizeRun,
      pauseRunForInput,
      pauseRunForTakeover,
    },
    jobs: { enqueue },
    notifications: { send: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  return {
    executor,
    shutdown,
    quotaProbes,
    account,
    pc,
    credentialFixture: credential,
    botSettings,
    ownerDefaults,
    run,
    task,
    effects,
    finalizeRun,
    pauseRunForInput,
    pauseRunForTakeover,
    writes,
    reads,
    channel,
    connection,
    extraConnections,
    savedBackups,
    routeHolds,
    admission,
    quotaRuns,
    enqueue,
  };
}

it.each(["expiry", "preference", "connection revocation"] as const)("starts multiple new owner turns on the exact quota backup until %s", async (end) => {
  const model = await startModelEmulator({ steps: [] });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const start = Date.UTC(2030, 0, 1);
    vi.setSystemTime(start);
    const runtime = new PiAgentRuntime();
    const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request) {
      if (request.agentEngine === "claude" && Date.now() === start) {
        throw withNativeQuotaReset(nativeAgentProtocolError({ message: "You've hit your limit" }), start + 60_000);
      }
      yield { type: "done", text: "Fixture reply." };
    });
    const state = fixture(model.model, false, "read_file", false, runtime, true);
    state.botSettings.agentEngine = "claude";
    state.botSettings.micoPreferences.automaticBackup = true;
    state.run.trigger = "user";
    await state.executor.continueRun(state.run.id, "worker");
    expect(state.run.modelExecution).toMatchObject({ quotaBackup: { credentialId: "fixture-credential", resetAt: start + 60_000 } });
    state.quotaRuns.push({ modelExecution: state.run.modelExecution });
    for (const elapsed of [10_000, 59_999, 60_000, 70_000]) {
      vi.setSystemTime(start + (end !== "expiry" && elapsed >= 60_000 ? 59_999 : elapsed));
      if (end === "preference" && elapsed === 60_000) state.botSettings.micoPreferences.automaticBackup = false;
      if (end === "connection revocation" && elapsed === 60_000) state.connection.available = false;
      Object.assign(state.run, { id: `new-${elapsed}`, status: "queued", modelExecution: null });
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("completed");
    }
    expect(calls.mock.calls.map(([request]) => request.agentEngine)).toEqual(["claude", "pi", "pi", "pi", "claude", "claude"]);
    expect(calls.mock.calls.slice(1, 4).map(([request]) => request.model.connectionId))
      .toEqual(["fixture-credential", "fixture-credential", "fixture-credential"]);
  } finally {
    vi.useRealTimers();
    await model.close();
  }
});

it("switches to the backup automatically from the account default with no per-Mico override", async () => {
  const model = await startModelEmulator({ steps: [] });
  const runtime = new PiAgentRuntime();
  const calls = vi.spyOn(runtime, "run")
    .mockImplementationOnce(async function* (request) {
      expect(request.agentEngine).toBe("claude");
      throw nativeAgentProtocolError({ message: "You've hit your limit" });
    })
    .mockImplementationOnce(async function* (request) {
      expect(request.agentEngine).toBe("pi");
      yield { type: "done", text: "Answered with the account backup." };
    });
  try {
    const state = fixture(model.model, false, "read_file", false, runtime, true);
    state.botSettings.agentEngine = "claude";
    state.ownerDefaults.automaticBackup = true;
    state.run.trigger = "bot_message";
    await state.executor.continueRun(state.run.id, "fixture-worker");
    expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe("completed");
    expect(calls).toHaveBeenCalledTimes(2);
    expect(state.pauseRunForInput).not.toHaveBeenCalled();
    expect(state.run.modelExecution).toMatchObject({ agentEngine: "pi", nativeQuotaBackup: true });
    // The reply tells the person it continued on a backup, and what that backup costs.
    const blocks = state.finalizeRun.mock.calls.at(-1)![0].blocks;
    expect(blocks.at(-1)).toMatchObject({ kind: "model_switch", reason: "limit" });
  } finally {
    await model.close();
  }
});

it.each(["owner", "channel", "revoked channel", "second refusal"] as const)("resumes the same quota-waiting task with completed work (%s)", async (surface) => {
  const model = await startModelEmulator({ steps: [] });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const start = Date.UTC(2030, 0, 1);
    vi.setSystemTime(start);
    const runtime = new PiAgentRuntime();
    const calls = vi.spyOn(runtime, "run")
      .mockImplementationOnce(async function* (request) {
        const result = await request.executeTool!("read_file", { path: "evidence.txt" }, "read-once");
        await request.onQuotaWait!(start + 60_000, JSON.stringify({
          version: 1, restartInterrupted: true, provider: request.model.provider, model: request.model.id,
          systemPrompt: "", pendingToolCallId: "",
          messages: [{ role: "toolResult", toolCallId: "read-once", content: [{ type: "text", text: JSON.stringify(result) }] }],
        }));
        throw new ModelAccountError("The provider declined the next model call.");
      })
      .mockImplementationOnce(async function* (request) {
        expect(request.turnCheckpoint).toContain("unique-executor-evidence");
        if (surface === "second refusal") {
          expect(request.onQuotaWait).toBeUndefined();
          throw new ModelAccountError("The provider refused again.");
        }
        yield { type: "done", text: "Continued using the saved result." };
      });
    const state = fixture(model.model, false, "read_file", false, runtime);
    state.admission.checkWakeAt = true;
    if (surface === "channel" || surface === "revoked channel") {
      Object.assign(state.run, { trigger: "messaging", sourceMessageId: "channel-source" });
      state.channel.id = "fixture-channel";
    } else state.run.trigger = "user";
    await state.executor.continueRun(state.run.id, "worker");
    expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe("queued");
    expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({ availableAt: new Date(start + 120_000) }));
    vi.setSystemTime(start + 119_999);
    await state.executor.continueRun(state.run.id, "early-worker");
    expect(calls).toHaveBeenCalledOnce();
    if (surface === "revoked channel") state.channel.approved = false;
    vi.setSystemTime(start + 120_000);
    await state.executor.continueRun(state.run.id, "worker");
    expect(state.run.status).toBe(surface === "revoked channel" || surface === "second refusal" ? "failed" : "completed");
    expect(calls).toHaveBeenCalledTimes(surface === "revoked channel" ? 1 : 2);
    expect(state.reads).toHaveBeenCalledOnce();
    expect(state.enqueue.mock.calls.filter(([job]) => job.name === "run.continue" && job.availableAt)).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await model.close();
  }
});

it.each(["approved", "automatic", "after_output", "after_tool", "unrecognized_error", "changed_connection"] as const)(
  "handles Claude's quota for an incoming Mico message (%s)", async (scenario) => {
    const model = await startModelEmulator({ steps: [] });
    const runtime = new PiAgentRuntime({ maxEagerToolSchemas: ALL_TOOL_SCHEMAS_EAGER });
    const calls = vi.spyOn(runtime, "run")
      .mockImplementationOnce(async function* (request, context) {
        expect(request.agentEngine).toBe("claude");
        context?.onDesktopRunDispatched?.();
        if (scenario === "after_output") yield { type: "text", text: "Started working." };
        if (scenario === "after_tool") await request.executeTool?.("read_file", { path: "evidence.txt" }, "first-read");
        throw scenario === "unrecognized_error" ? Error("The native Claude turn did not complete")
          : nativeAgentProtocolError({ message: "You've hit your limit" });
      })
      .mockImplementationOnce(async function* (request) {
        expect(request.agentEngine).toBe("pi");
        expect(request.model).toMatchObject({ provider: model.model.provider, id: model.model.id, connectionId: "fixture-credential" });
        expect(request.prompt).toContain("Read evidence then complete the fixture.");
        expect(request.fallbackModels).toEqual([]);
        yield { type: "done", text: "Answered with the approved backup." };
      });
    try {
      const state = fixture(model.model, false, "read_file", false, runtime, true);
      state.botSettings.agentEngine = "claude";
      state.botSettings.micoPreferences.automaticBackup = scenario === "automatic";
      state.run.trigger = "bot_message";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      if (scenario === "automatic") {
        expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe("completed");
        expect(calls).toHaveBeenCalledTimes(2);
        expect(state.pauseRunForInput).not.toHaveBeenCalled();
        expect(state.run.checkpoint).toBeNull();
        expect(state.run.modelExecution).toMatchObject({
          agentEngine: "pi", credentialId: "fixture-credential", nativeQuotaBackup: true,
        });
        expect(state.botSettings.agentEngine).toBe("claude");
        expect(state.reads).not.toHaveBeenCalled();
        return;
      }
      expect(calls).toHaveBeenCalledTimes(1);
      if (scenario === "after_output" || scenario === "after_tool" || scenario === "unrecognized_error") {
        expect(state.run.status).toBe("failed");
        expect(state.pauseRunForInput).not.toHaveBeenCalled();
        if (scenario === "after_tool") expect(state.reads).toHaveBeenCalledOnce();
        return;
      }
      expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe("waiting_input");
      expect(state.pauseRunForInput).toHaveBeenCalledWith(expect.objectContaining({
        nativeClaudeQuotaApproval: true,
        blocks: [expect.objectContaining({ text: expect.stringContaining(`${model.model.provider}/${model.model.id}`) })],
      }));
      await state.executor.continueRun(state.run.id, "duplicate-job");
      expect(calls).toHaveBeenCalledTimes(1);
      state.run.status = "queued";
      state.run.checkpoint = `native_claude_quota_approved:${scenario === "changed_connection" ? "f".repeat(64) : state.run.checkpoint!.split(":")[1]}`;
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe(scenario === "approved" ? "completed" : "failed");
      expect(calls).toHaveBeenCalledTimes(scenario === "approved" ? 2 : 1);
      if (scenario === "approved") {
        expect(state.run.checkpoint).toBeNull();
        expect(state.run.modelExecution).toMatchObject({ agentEngine: "pi", nativeQuotaBackup: true });
        expect(state.botSettings.agentEngine).toBe("claude");
      }
      expect(state.reads).not.toHaveBeenCalled();
    } finally {
      await model.close();
    }
  },
);

describe("executor paused transcript", () => {
  it("keeps the original model through approval and uses the saved change on the next turn", async () => {
    const model = await startModelEmulator({
      modelId: "original-model",
      additionalModelIds: ["next-model"],
      steps: [
        { expect: request => { expect(request.model).toBe("original-model"); },
          response: { type: "tool", id: "pending", name: "fixture_write", arguments: { content: "approved later" } } },
        { expect: request => { expect(request.model).toBe("original-model"); },
          response: { type: "text", text: "Original turn completed." } },
        { expect: request => {
            expect(request.model).toBe("original-model");
            expect(request.tools ?? []).toEqual([]);
            expect(request.messages.at(-1)?.content).toEqual(expect.stringContaining("Original turn completed."));
          }, response: { type: "text", text: '{"verdict":"done"}' } },
        { expect: request => { expect(request.model).toBe("next-model"); },
          response: { type: "text", text: "Next turn completed." } },
      ],
    });
    try {
      const state = fixture(model.model);
      state.run.trigger = "user";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.run.status).toBe("waiting_input");
      expect(state.run.modelExecution).toMatchObject({ agentEngine: "pi", modelId: "original-model", credentialId: "fixture-credential" });

      state.botSettings.agentEngine = "codex";
      state.botSettings.modelId = "next-model";
      for (const effect of state.effects) if (effect.status === "intended") effect.status = "approved";
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.run.status).toBe("completed");
      expect(state.writes).toHaveBeenCalledOnce();

      state.botSettings.agentEngine = "pi";
      Object.assign(state.run, { id: "fixture-next-run", status: "queued", modelExecution: null });
      state.task.prompt = "Start a separate next turn.";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.run.modelExecution).toMatchObject({ agentEngine: "pi", modelId: "next-model" });
    } finally {
      await model.close();
    }
  });

  it.each(["allow", "deny"])(
    "%s keeps checkpoint storage separate from action effects",
    async (answer) => {
      const model = await startModelEmulator({
        steps: [
          {
            expect() {},
            response: {
              type: "tool",
              id: "pending-action",
              name: "fixture_write",
              arguments: { content: "approved-fixture" },
            },
          },
          {
            expect(request) {
              const result = request.messages.find((m) => m.tool_call_id === "pending-action");
              expect(result).toBeDefined();
              if (answer === "allow") expect(result?.content).toContain("fixture-approved-result");
              else expect(result?.content).toContain("denied");
            },
            response: { type: "text", text: "Done." },
          },
        ],
      });
      try {
        const state = fixture(model.model);
        await state.executor.continueRun(state.run.id, "fixture-worker");
        expect(state.writes).not.toHaveBeenCalled();
        expect(state.effects).toHaveLength(2);
        expect(state.effects.map((effect) => [effect.kind, effect.status])).toEqual([
          ["fixture_write", "intended"],
          ["runtime_checkpoint", "runtime_checkpoint"],
        ]);
        for (const effect of state.effects)
          if (effect.status === "intended")
            effect.status = answer === "allow" ? "approved" : "denied";
        state.run.status = "queued";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        model.assertComplete();
        expect(state.writes).toHaveBeenCalledTimes(answer === "allow" ? 1 : 0);
        expect(state.effects).toHaveLength(1);
        expect(state.effects[0]).toMatchObject({
          kind: "fixture_write",
          status: answer === "allow" ? "completed" : "denied",
        });
      } finally {
        await model.close();
      }
    },
  );
  it.each([false, true])(
    "executes identical writes with a reused provider call ID once each (approval pauses: %s)",
    async (approvalPauses) => {
      const args = { content: "same-fixture" };
      const model = await startModelEmulator({
        steps: [
          {
            expect() {},
            response: { type: "tool", id: "reused", name: "fixture_write", arguments: args },
          },
          {
            expect(request) {
              expect(request.messages.filter((m) => m.tool_call_id === "reused")).toHaveLength(1);
            },
            response: { type: "tool", id: "reused", name: "fixture_write", arguments: args },
          },
          {
            expect(request) {
              const results = request.messages.filter((m) => m.tool_call_id === "reused");
              expect(results).toHaveLength(2);
              for (const result of results)
                expect(result.content).toContain("fixture-approved-result");
            },
            response: { type: "text", text: "Done." },
          },
        ],
      });
      try {
        const state = fixture(model.model, false, "fixture_write", approvalPauses);
        await state.executor.continueRun(state.run.id, "fixture-worker");
        if (approvalPauses) {
          for (let occurrence = 0; occurrence < 2; occurrence++) {
            expect(state.run.status).toBe("waiting_input");
            expect(state.writes).toHaveBeenCalledTimes(occurrence);
            expect(state.pauseRunForInput).toHaveBeenCalledTimes(occurrence + 1);
            const pending = state.effects.filter((effect) => effect.status === "intended");
            expect(pending).toHaveLength(1);
            pending[0]!.status = "approved";
            // Neither restored arguments nor continuation text may replace approval.
            const checkpoint = state.effects.find(
              (effect) => effect.kind === "runtime_checkpoint",
            )!;
            const saved = JSON.parse(String(checkpoint.result));
            const pendingMessage = saved.messages.findLast(
              (message: { role: string }) => message.role === "assistant",
            );
            pendingMessage.content.find((call: { id: string }) => call.id === "reused").arguments =
              {
                content: "different-content",
              };
            checkpoint.result = JSON.stringify(saved);
            state.task.prompt = "Write different-content instead.";
            state.run.status = "queued";
            await state.executor.continueRun(state.run.id, "fixture-worker");
          }
        }
        model.assertComplete();
        expect(state.writes.mock.calls).toEqual([[args], [args]]);
        const actions = state.effects.filter((effect) => effect.kind === "fixture_write");
        expect(actions).toHaveLength(2);
        expect(new Set(actions.map((effect) => effect.idempotencyKey)).size).toBe(2);
        expect(actions.every((effect) => effect.status === "completed")).toBe(true);
        expect(state.finalizeRun).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: "completed" }),
        );
      } finally {
        await model.close();
      }
    },
  );
  it.each([
    ["fixture_write", false],
    ["fixture.write", false],
    ["fixture_write", true],
  ] as const)(
    "runs an approved later identical occurrence once with %s (legacy snapshot: %s)",
    async (toolName, legacy) => {
      const wireName = toolName.replace(".", "_");
      const args = { content: "same-fixture" };
      const model = await startModelEmulator({
        steps: [
          {
            expect() {},
            response: { type: "tool", id: "earlier", name: wireName, arguments: args },
          },
          { expect() {}, response: { type: "tool", id: "later", name: wireName, arguments: args } },
          {
            expect(request) {
              expect(request.messages.find((m) => m.tool_call_id === "earlier")).toBeDefined();
              expect(request.messages.find((m) => m.tool_call_id === "later")?.content).toContain(
                "fixture-approved-result",
              );
            },
            response: { type: "text", text: "Done." },
          },
        ],
      });
      try {
        const state = fixture(model.model, false, toolName);
        // The first call also pauses; approve it, then pause on the identical second call.
        await state.executor.continueRun(state.run.id, "fixture-worker");
        for (const effect of state.effects)
          if (effect.status === "intended") effect.status = "approved";
        state.run.status = "queued";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        expect(state.writes).toHaveBeenCalledTimes(1);
        expect(state.pauseRunForInput).toHaveBeenCalledTimes(2);
        if (legacy) {
          const checkpoint = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
          const saved = JSON.parse(String(checkpoint.result));
          delete saved.effectOccurrences;
          checkpoint.result = JSON.stringify(saved);
        }
        for (const effect of state.effects)
          if (effect.status === "intended") effect.status = "approved";
        state.run.status = "queued";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        model.assertComplete();
        expect(state.writes).toHaveBeenCalledTimes(2);
        expect(state.effects.filter((effect) => effect.kind === toolName)).toHaveLength(2);
        expect(state.finalizeRun).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: "completed" }),
        );
      } finally {
        await model.close();
      }
    },
  );
  it("keeps parallel checkpoint captures bound to the pausing call on resume", async () => {
    let releaseLate!: () => void;
    const late = new Promise<void>((resolve) => {
      releaseLate = resolve;
    });
    const model = await startModelEmulator({
      steps: [
        {
          expect() {},
          response: {
            type: "tools",
            calls: [
              { id: "finished-read", name: "read_file", arguments: { path: "finished.txt" } },
              {
                id: "pending-write",
                name: "fixture_write",
                arguments: { content: "approved-fixture" },
              },
              { id: "late-read", name: "read_file", arguments: { path: "late.txt" } },
            ],
          },
        },
        {
          expect(request) {
            const results = request.messages.filter((message) => message.role === "tool");
            expect(
              results.find((message) => message.tool_call_id === "late-read")?.content,
            ).toContain("outcome is unknown");
            expect(
              results.find((message) => message.tool_call_id === "pending-write")?.content,
            ).toContain("fixture-approved-result");
          },
          response: { type: "text", text: "Done." },
        },
      ],
    });
    try {
      const state = fixture(model.model);
      state.reads.mockImplementation(async (_computer, path) => {
        if (path === "late.txt") await late;
        return new TextEncoder().encode("unique-executor-evidence");
      });
      state.pauseRunForInput.mockImplementation(async () => {
        state.run.status = "waiting_input";
        releaseLate();
        return { continuationRunId: null };
      });
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.reads).toHaveBeenCalledTimes(2);
      const saved = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
      expect(model.requests).toHaveLength(1);
      expect(JSON.parse(String(saved.result)).pendingToolCallId).toBe("pending-write");
      for (const effect of state.effects)
        if (effect.status === "intended") effect.status = "approved";
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.reads).toHaveBeenCalledTimes(2);
      expect(state.writes).toHaveBeenCalledExactlyOnceWith({ content: "approved-fixture" });
      expect(state.finalizeRun).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "completed" }),
      );
    } finally {
      releaseLate();
      await model.close();
    }
  });
  it("resumes the approved call when parallel calls need approval at once", async () => {
    const model = await startModelEmulator({
      steps: [
        {
          expect() {},
          response: {
            type: "tools",
            calls: [
              { id: "first-write", name: "fixture_write", arguments: { content: "first" } },
              { id: "second-write", name: "fixture_write", arguments: { content: "second" } },
            ],
          },
        },
        {
          expect(request) {
            const result = request.messages.find((m) => m.tool_call_id === "first-write");
            expect(result?.content).toContain("fixture-approved-result");
          },
          response: { type: "text", text: "Done." },
        },
      ],
    });
    try {
      const state = fixture(model.model);
      // The store pauses only a running run, and the pause commits after a delay, so both
      // calls reach the approval step before either pause lands.
      state.pauseRunForInput.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (state.run.status !== "running") return false as never;
        state.run.status = "waiting_input";
        return { continuationRunId: null };
      });
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.pauseRunForInput).toHaveBeenCalledOnce();
      const card = JSON.stringify(state.pauseRunForInput.mock.calls[0]);
      const approved = state.effects.find(
        (effect) => effect.kind === "fixture_write" && card.includes(String(effect.id)),
      )!;
      expect(approved.request).toEqual({ content: "first" });
      const checkpoint = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
      expect(JSON.parse(String(checkpoint.result)).pendingToolCallId).toBe("first-write");

      approved.status = "approved";
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.writes).toHaveBeenCalledExactlyOnceWith({ content: "first" });
      expect(approved.status).toBe("completed");
      expect(state.pauseRunForInput).toHaveBeenCalledOnce();
      expect(state.finalizeRun).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "completed" }),
      );
    } finally {
      await model.close();
    }
  });
  it("claims the approved row when a resumed call counts its occurrence differently", async () => {
    const args = { content: "same-fixture" };
    const model = await startModelEmulator({
      steps: [
        {
          expect() {},
          response: { type: "tool", id: "earlier", name: "fixture_write", arguments: args },
        },
        {
          expect() {},
          response: { type: "tool", id: "later", name: "fixture_write", arguments: args },
        },
        // The saved turn is unusable, so the model is asked in text and calls again.
        {
          expect() {},
          response: { type: "tool", id: "repeat", name: "fixture_write", arguments: args },
        },
        {
          expect(request) {
            const result = request.messages.find((m) => m.tool_call_id === "repeat");
            expect(result?.content).toContain("fixture-approved-result");
          },
          response: { type: "text", text: "Done." },
        },
      ],
    });
    try {
      const state = fixture(model.model);
      const approvePending = () => {
        for (const effect of state.effects)
          if (effect.status === "intended") effect.status = "approved";
        state.run.status = "queued";
      };
      await state.executor.continueRun(state.run.id, "fixture-worker");
      approvePending();
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.writes).toHaveBeenCalledOnce();
      expect(state.pauseRunForInput).toHaveBeenCalledTimes(2);
      const checkpoint = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
      checkpoint.result = JSON.stringify({ ...JSON.parse(String(checkpoint.result)), version: 99 });
      approvePending();
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.writes.mock.calls).toEqual([[args], [args]]);
      const writes = state.effects.filter((effect) => effect.kind === "fixture_write");
      expect(writes.map((effect) => effect.status)).toEqual(["completed", "completed"]);
      expect(state.pauseRunForInput).toHaveBeenCalledTimes(2);
      expect(state.finalizeRun).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "completed" }),
      );
    } finally {
      await model.close();
    }
  });
  it("drops an earlier saved turn when a helper pauses for approval", async () => {
    const model = await startModelEmulator({
      steps: [
        {
          expect() {},
          response: {
            type: "tool",
            id: "earlier",
            name: "fixture_write",
            arguments: { content: "main" },
          },
        },
        {
          expect() {},
          response: {
            type: "tool",
            id: "delegate",
            name: "run_subagent",
            arguments: { name: "helper", task: "Write the helper fixture." },
          },
        },
        {
          expect() {},
          response: {
            type: "tool",
            id: "helper-write",
            name: "fixture_write",
            arguments: { content: "helper" },
          },
        },
      ],
    });
    try {
      const state = fixture(model.model);
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.effects.some((effect) => effect.kind === "runtime_checkpoint")).toBe(true);
      for (const effect of state.effects)
        if (effect.status === "intended") effect.status = "approved";
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.pauseRunForInput).toHaveBeenCalledTimes(2);
      expect(state.effects.some((effect) => effect.kind === "runtime_checkpoint")).toBe(false);
    } finally {
      await model.close();
    }
  });
  it("fails with a clear message when the model does not repeat an approved call", async () => {
    const model = await startModelEmulator({
      steps: [
        {
          expect() {},
          response: {
            type: "tool",
            id: "pending",
            name: "fixture_write",
            arguments: { content: "approved-fixture" },
          },
        },
        { expect() {}, response: { type: "text", text: "Done." } },
      ],
    });
    try {
      const state = fixture(model.model);
      await state.executor.continueRun(state.run.id, "fixture-worker");
      const checkpoint = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
      checkpoint.result = JSON.stringify({ ...JSON.parse(String(checkpoint.result)), version: 99 });
      for (const effect of state.effects)
        if (effect.status === "intended") effect.status = "approved";
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "fixture-worker");
      model.assertComplete();
      expect(state.writes).not.toHaveBeenCalled();
      expect(state.finalizeRun).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "failed", error: APPROVED_ACTION_NOT_RUN_ERROR }),
      );
    } finally {
      await model.close();
    }
  });
  it.each([false, true])(
    "fails closed on an unreadable encrypted checkpoint before opening the model (key available: %s)",
    async (keyAvailable) => {
      const model = await startModelEmulator({ steps: [] });
      try {
        const state = fixture(model.model, keyAvailable);
        state.effects.push({
          kind: "runtime_checkpoint",
          status: "runtime_checkpoint",
          runId: state.run.id,
          spaceId: state.run.spaceId,
          idempotencyKey: JSON.stringify(["runtime_checkpoint", state.run.id]),
          result: "rkz1:fixture-key:invalid:invalid:invalid",
        });
        await state.executor.continueRun(state.run.id, "fixture-worker");
        expect(state.finalizeRun).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: "failed" }),
        );
        expect(model.requests).toHaveLength(0);
        expect(state.writes).not.toHaveBeenCalled();
        model.assertComplete();
      } finally {
        await model.close();
      }
    },
  );
  it.each(["version", "missing-tool"])(
    "falls back safely for a checkpoint with %s",
    async (failure) => {
      const model = await startModelEmulator({
        steps: [
          {
            expect() {},
            response: {
              type: "tool",
              id: "pending",
              name: "fixture_write",
              arguments: { content: "approved-fixture" },
            },
          },
          {
            expect(request) {
              expect(JSON.stringify(request.messages)).toContain("fixture_write");
            },
            response: {
              type: "tool",
              id: "new-choice",
              name: "fixture_write",
              arguments: { content: "changed-fixture" },
            },
          },
          { expect() {}, response: { type: "text", text: "Done." } },
        ],
      });
      try {
        const state = fixture(model.model);
        await state.executor.continueRun(state.run.id, "fixture-worker");
        expect(state.pauseRunForInput).toHaveBeenCalledOnce();
        const checkpoint = state.effects.find((effect) => effect.kind === "runtime_checkpoint")!;
        const saved = JSON.parse(String(checkpoint.result));
        if (failure === "version") saved.version = 99;
        else
          saved.messages.find(
            (message: { role: string }) => message.role === "assistant",
          ).content[0].name = "removed_fixture_tool";
        checkpoint.result = JSON.stringify(saved);
        for (const effect of state.effects)
          if (effect.status === "intended") effect.status = "approved";
        state.run.status = "queued";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        model.assertComplete();
        expect(state.writes).toHaveBeenCalledExactlyOnceWith({ content: "approved-fixture" });
        expect(state.finalizeRun).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: "completed" }),
        );
        expect(state.pauseRunForInput).toHaveBeenCalledOnce();
      } finally {
        await model.close();
      }
    },
  );
  it.each(["ask_user", "approval", "normalized-approval", "request_takeover"])(
    "restores %s through the real executor before opening the model",
    async (pause) => {
      const approval = pause === "approval" || pause === "normalized-approval";
      const toolName = pause === "normalized-approval" ? "fixture.write" : "fixture_write";
      const name = approval ? "fixture_write" : pause;
      const args = approval
        ? { content: "exact-approved-content" }
        : pause === "request_takeover"
          ? { reason: "Complete the fixture step" }
          : { question: "Which fixture?", options: ["One", "Two"] };
      const model = await startModelEmulator({
        steps: [
          {
            expect() {},
            response: {
              type: "tool",
              id: "evidence",
              name: "read_file",
              arguments: { path: "fixture.txt" },
            },
          },
          {
            expect(request) {
              expect(request.tools?.map((tool) => tool.function.name)).toContain(name);
            },
            response: { type: "tool", id: "pending", name, arguments: args },
          },
          {
            expect(request) {
              const evidence = request.messages.find(
                (message) => message.role === "tool" && message.tool_call_id === "evidence",
              );
              expect(JSON.stringify(evidence)).toContain("unique-executor-evidence");
              const result = request.messages.find(
                (message) => message.role === "tool" && message.tool_call_id === "pending",
              );
              expect(result).toBeDefined();
              if (approval) expect(JSON.stringify(result)).toContain("fixture-approved-result");
              if (pause === "ask_user") expect(JSON.stringify(result)).toContain("Two");
            },
            response: { type: "text", text: "Done." },
          },
        ],
      });
      try {
        const state = fixture(model.model, false, toolName);
        // Scheduled conversations intentionally have no shared-screen takeover.
        if (pause === "request_takeover") state.run.trigger = "user";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        expect(
          pause === "request_takeover" ? state.pauseRunForTakeover : state.pauseRunForInput,
          JSON.stringify(state.finalizeRun.mock.calls),
        ).toHaveBeenCalledOnce();
        expect(state.effects.some((effect) => effect.kind === "runtime_checkpoint")).toBe(true);
        for (const effect of state.effects)
          if (effect.status === "intended") effect.status = "approved";
        state.run.status = "queued";
        if (pause === "request_takeover") state.run.checkpoint = "takeover" as never;
        state.task.prompt = "Two";
        await state.executor.continueRun(state.run.id, "fixture-worker");
        model.assertComplete();
        expect(model.requests).toHaveLength(3);
        expect(state.finalizeRun).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: "completed" }),
        );
        expect(
          pause === "request_takeover" ? state.pauseRunForTakeover : state.pauseRunForInput,
          JSON.stringify(state.finalizeRun.mock.calls),
        ).toHaveBeenCalledOnce();
        expect(state.effects.some((effect) => effect.kind === "runtime_checkpoint")).toBe(false);
        if (approval) {
          expect(state.writes).toHaveBeenCalledOnce();
          expect(state.writes.mock.calls[0]).toEqual([{ content: "exact-approved-content" }]);
        }
      } finally {
        await model.close();
      }
    },
  );
});

// These executor fixtures isolate post-admission behavior. Real concurrent SQL
// admission is exercised by scripts/verify-workspace-sync-db.ts.
vi.mock("@mycellios/db", async (load) => ({
  ...await load<typeof import("@mycellios/db")>(),
  claimMicoRun: vi.fn(async (prisma: AdmissionPrismaClient, _run: unknown, where: unknown, data: unknown) =>
    prisma.run.updateMany({ where, data } as Parameters<AdmissionPrismaClient["run"]["updateMany"]>[0])),
}));

it("queues the same run during a Desktop update and resumes its checkpoint without repeating the interrupted tool", async () => {
  const model=await startModelEmulator({steps:[
    {expect(){},response:{type:"tool",id:"interrupted-read",name:"read_file",arguments:{path:"evidence.txt"}}},
    {expect(request){expect(request.messages.find(message=>message.tool_call_id==="interrupted-read")?.content).toContain("interrupted for a restart");},response:{type:"text",text:"Resumed using the retained evidence."}}
  ]});
  try {
    const state=fixture(model.model,false,"read_file",false);
    state.reads.mockImplementationOnce(async(_computer,_path,context)=>{context?.onComputerUpdate?.(true);throw new ComputerUpdatingError();});
    await state.executor.continueRun(state.run.id,"fixture-worker");
    expect(state.run.status).toBe("queued");
    expect(state.finalizeRun).not.toHaveBeenCalled();
    expect(state.effects.some(effect=>effect.kind==="runtime_checkpoint")).toBe(true);
    await state.executor.continueRun(state.run.id,"fixture-worker");
    model.assertComplete();
    expect(state.run.status).toBe("completed");
    expect(state.reads).toHaveBeenCalledTimes(1);
  } finally {await model.close();}
});

it.each([
  { code: "native_transport_interrupted", capture: true, resumes: true },
  { code: "relay_restarted", capture: true, resumes: true },
  { code: "native_transport_interrupted", capture: false, resumes: false },
  { code: "access_revoked", capture: true, resumes: false },
] as const)("recovers only an interrupted Desktop turn with a checkpoint ($code, capture $capture)", async ({code, capture, resumes}) => {
  const model = await startModelEmulator({ steps: [] });
  const runtime = new PiAgentRuntime({ maxEagerToolSchemas: ALL_TOOL_SCHEMAS_EAGER });
  const diagnostic = desktopDiagnosticMessage({
    code, phase: "run", stage: "native_stream", operationId: "a59091ab-9912-4953-93d4-a5d59d4526f7",
  });
  const runtimeRun = vi.spyOn(runtime, "run")
    .mockImplementationOnce(async function* (request, context) {
      context?.onDesktopRunDispatched?.();
      if (capture) {
        await request.onCheckpoint?.(() => JSON.stringify({
          version: 1, provider: model.model.provider, model: model.model.id,
          systemPrompt: "Fixture", pendingToolCallId: "desktop-read",
          messages: [{
            role: "assistant", stopReason: "toolUse",
            content: [{ type: "toolCall", id: "desktop-read", name: "read_file", arguments: { path: "evidence.txt" } }],
          }],
        }), "desktop-read");
        await request.executeTool?.("read_file", { path: "evidence.txt" }, "desktop-read");
      }
      yield { type: "progress", text: "Checking the local evidence." };
      throw Error(diagnostic);
    })
    .mockImplementationOnce(async function* (request) {
      expect(request.turnCheckpoint).toContain("The action may have completed");
      yield { type: "done", text: "Resumed from the retained checkpoint." };
    });
  try {
    const state = fixture(model.model, false, "read_file", false, runtime);
    await state.executor.continueRun(state.run.id, "fixture-worker");
    expect(state.run.status, JSON.stringify(state.finalizeRun.mock.calls)).toBe(resumes ? "queued" : "failed");
    if (resumes) {
      expect(state.finalizeRun).not.toHaveBeenCalled();
      await state.executor.continueRun(state.run.id, "fixture-worker");
      expect(state.run.status).toBe("completed");
    }
    expect(runtimeRun).toHaveBeenCalledTimes(resumes ? 2 : 1);
    expect(state.reads).toHaveBeenCalledTimes(capture ? 1 : 0);
  } finally {
    await model.close();
  }
});

it("refuses a new mutation while a restarted run still has an uncertain command receipt", async () => {
  const model=await startModelEmulator({steps:[
    {expect(){},response:{type:"tool",id:"interrupted-read",name:"read_file",arguments:{path:"evidence.txt"}}},
    {expect(){},response:{type:"tool",id:"takeover",name:"request_takeover",arguments:{reason:"Inspect the interrupted command"}}},
    {expect(){},response:{type:"tool",id:"overlap",name:"fixture_write",arguments:{content:"must-not-write"}}},
    {expect(request){expect(request.messages.find(message=>message.tool_call_id==="overlap")?.content).toContain("Inspect command_status");},response:{type:"text",text:"The interrupted command needs a receipt check before more changes."}},
    { expect(request) {
      expect(request.tools ?? []).toEqual([]);
      expect(request.messages.at(-1)?.content).toEqual(expect.stringContaining("The interrupted command needs a receipt check"));
    }, response: { type: "text", text: '{"verdict":"blocked"}' } },
  ]});
  try {
    const state=fixture(model.model,false,"fixture_write",false);
    state.run.trigger="user";
    state.reads.mockImplementationOnce(async(_computer,_path,context)=>{context?.onComputerUpdate?.(true);throw new ComputerUpdatingError();});
    await state.executor.continueRun(state.run.id,"fixture-worker");
    state.effects.push({id:"uncertain-shell",idempotencyKey:"owned-shell",runId:state.run.id,spaceId:state.run.spaceId,kind:"shell",status:"uncertain",result:{uncertain:true}});
    await state.executor.continueRun(state.run.id,"fixture-worker");
    expect(state.pauseRunForTakeover).toHaveBeenCalledOnce();
    state.run.status="queued";state.run.checkpoint="takeover" as never;
    await state.executor.continueRun(state.run.id,"fixture-worker");
    model.assertComplete();
    expect(state.writes).not.toHaveBeenCalled();
    expect(state.effects.find(effect=>effect.id==="uncertain-shell")?.status).toBe("uncertain");
  } finally {await model.close();}
});

describe("server-side failover", () => {
  const providerLimit = '402: {"type":"invalid_request_error","message":"Your OpenCode Go limit is used up. Use balance is on, but the workspace balance is empty."}';

  async function setup(throwsOnce = true, refusal = providerLimit) {
    const model = await startModelEmulator({ steps: [] });
    const runtime = new PiAgentRuntime();
    let first = true;
    const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request) {
      if (throwsOnce && first) {
        first = false;
        throw new ModelAccountError(refusal);
      }
      yield { type: "done", text: `Answered on ${request.model.id}.` };
    });
    const state = fixture(model.model, false, "read_file", false, runtime);
    state.ownerDefaults.automaticBackup = true;
    state.run.trigger = "user";
    state.extraConnections.push({ ...state.credentialFixture, id: "backup-credential" });
    state.savedBackups.push({ provider: model.model.provider, modelId: "backup-model", position: 1, credentialId: "backup-credential", thinkingLevel: null });
    return { model, state, calls };
  }

  it.each(["429", "429 unpriced", "429 then 503", "503", "503 metered only", "other activity", "prior text", "measured usage"] as const)(
    "Desktop retry notices preserve safe failover (%s)", async scenario => {
      const model = await startModelEmulator({ steps: [] });
      const runtime = new PiAgentRuntime();
      const outage = scenario.startsWith("503");
      const uncertain = outage || scenario === "429 unpriced" || scenario === "429 then 503";
      const unpriced = outage || scenario === "429 unpriced" || scenario === "measured usage";
      const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request, context) {
        context?.onDesktopRunDispatched?.();
        if (request.nativeSignInBackup) {
          yield { type: "done", text: "Recovered." };
          return;
        }
        if (scenario === "prior text") yield { type: "text", text: "Beginning" };
        yield { type: "usage", provider: request.model.provider, model: request.model.id, accounted: true,
          inputTokens: null, outputTokens: scenario === "measured usage" ? 10 : null,
          costUsd: unpriced ? null : 0,
          usageSource: unpriced ? "pi-normalized" : "provider-rejected" };
        yield { type: "progress", activity: true, text: scenario === "other activity" ? "Running" : MODEL_RETRY_ACTIVITY };
        // Pi returns the first transient error even when the last attempt failed differently.
        if (scenario === "429 then 503") yield { type: "usage", provider: request.model.provider,
          model: request.model.id, accounted: true, inputTokens: null, outputTokens: null,
          costUsd: null, usageSource: "pi-normalized" };
        throw new ModelAccountError(outage ? "503 Service unavailable" : "429 Too many requests");
      });
      try {
        const state = fixture(model.model, false, "read_file", false, runtime, false, true);
        state.ownerDefaults.automaticBackup = true;
        state.run.trigger = "user";
        state.extraConnections.push({ ...state.credentialFixture, id: "backup-credential" });
        state.savedBackups.push({ provider: model.model.provider, modelId: "backup-model", position: 1, credentialId: "backup-credential", thinkingLevel: null });
        if (uncertain && scenario !== "503 metered only") {
          state.extraConnections.push({ ...state.credentialFixture, provider: "anthropic", id: "included", secretId: "fixture-included" });
          state.savedBackups.push({ provider: "anthropic", modelId: "claude-sonnet-4-6", position: 2, credentialId: "included", thinkingLevel: null });
        }
        await state.executor.continueRun(state.run.id, "first-worker");
        if (!scenario.startsWith("429") && scenario !== "503") {
          expect(state.run.status).toBe("failed");
          expect(calls).toHaveBeenCalledTimes(1);
          return;
        }
        expect(state.run.status).toBe("queued");
        expect(state.run.modelExecution).toMatchObject({ credentialId: uncertain ? "included" : "backup-credential",
          failover: { desktopBackup: true, ...(uncertain ? { pendingCharge: true } : {}) } });
        await state.executor.continueRun(state.run.id, "second-worker");
        expect(state.run.status).toBe("completed");
        expect(calls).toHaveBeenCalledTimes(2);
      } finally { await model.close(); }
    },
  );

  it.each([
    ["spending limit", "mycellios/managed/vast/muse", "Mycellios reached its spending limit. No request was submitted.", 1, true],
    ["unavailable", "mycellios/managed/vast/muse", "The model provider is temporarily unavailable. No request was submitted.", 1, true],
    ["an earlier unpriced attempt", "mycellios/managed/vast/muse", "Mycellios reached its spending limit. No request was submitted.", 2, false],
    ["another provider", "other-model", "Mycellios reached its spending limit. No request was submitted.", 1, false],
    ["a longer message", "mycellios/managed/vast/muse", "503 Mycellios reached its spending limit. No request was submitted. Charge pending.", 1, false],
  ] as const)("Desktop uses a metered backup only after a proven unsent refusal (%s)", async (_label, modelId, refusal, attempts, moves) => {
    const model = await startModelEmulator({ steps: [] });
    const runtime = new PiAgentRuntime();
    const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request, context) {
      context?.onDesktopRunDispatched?.();
      if (request.nativeSignInBackup) {
        yield { type: "done", text: "Recovered." };
        return;
      }
      for (let attempt = 0; attempt < attempts; attempt++)
        yield { type: "usage", provider: request.model.provider, model: request.model.id, accounted: true,
          inputTokens: null, outputTokens: null, costUsd: null, usageSource: "pi-normalized" };
      throw new ModelAccountError(refusal);
    });
    try {
      const state = fixture(model.model, false, "read_file", false, runtime, false, true);
      state.ownerDefaults.automaticBackup = true;
      state.run.trigger = "user";
      state.botSettings.modelId = modelId;
      state.extraConnections.push({ ...state.credentialFixture, id: "backup-credential" });
      state.savedBackups.push({ provider: model.model.provider, modelId: "backup-model", position: 1, credentialId: "backup-credential", thinkingLevel: null });
      await state.executor.continueRun(state.run.id, "first-worker");
      expect(state.run.status).toBe(moves ? "queued" : "failed");
      expect(calls).toHaveBeenCalledTimes(1);
      if (!moves) return;
      expect(state.run.modelExecution).toMatchObject({ modelId: "backup-model", failover: { desktopBackup: true } });
      expect(state.run.modelExecution).not.toHaveProperty("failover.pendingCharge");
      await state.executor.continueRun(state.run.id, "second-worker");
      expect(state.run.status).toBe("completed");
      expect(calls).toHaveBeenCalledTimes(2);
    } finally { await model.close(); }
  });

  it.each(["pi", "pi after output", "pi charged", "claude", "muse", "second refusal", "before dispatch", "after output"] as const)(
    "keeps the Desktop receipt separate across server failover (%s)", async scenario => {
      const model = await startModelEmulator({ steps: [] });
      const runtime = new PiAgentRuntime();
      const segments: Array<string | undefined> = [];
      const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request, context) {
        if (scenario !== "before dispatch" || segments.length) context?.onDesktopRunDispatched?.();
        segments.push(desktopAgentSegmentId(request));
        if (segments.length === 1) {
          if (scenario === "after output") yield { type: "text", text: "Started working." };
          if (scenario === "muse" || scenario.startsWith("pi")) {
            if (scenario === "pi after output") yield { type: "text", text: "Already started." };
            yield { type: "usage", provider: request.model.provider, model: request.model.id, accounted: true,
              inputTokens: null, outputTokens: null, costUsd: scenario === "pi charged" ? 0.01 : 0,
              usageSource: scenario === "pi charged" ? "provider-reported-via-pi" : "provider-rejected" };
            throw new ModelAccountError(providerLimit);
          }
          throw nativeAgentProtocolError({ status: 402 });
        }
        if (scenario === "second refusal") throw new ModelAccountError(providerLimit);
        yield { type: "done", text: "Answered on the backup." };
      });
      try {
        const state = fixture(model.model, false, "read_file", false, runtime, false, true);
        state.run.trigger = "user";
        state.ownerDefaults.automaticBackup = true;
        if (scenario === "muse") state.botSettings.modelId = "mycellios/managed/vast/muse";
        else if (!scenario.startsWith("pi")) state.botSettings.agentEngine = "claude";
        const backup = "mycellios/managed/antseed/deepseek";
        state.extraConnections.push({ ...state.credentialFixture, id: "backup-credential", secretId: "fixture-credits" });
        for (const [index, modelId] of [backup, "mycellios/managed/antseed/alternative"].entries()) {
          state.savedBackups.push({ provider: model.model.provider, modelId, position: index + 1,
            credentialId: "backup-credential", thinkingLevel: null });
        }
        await state.executor.continueRun(state.run.id, "first-worker");
        expect(segments).toEqual([undefined]);
        if (scenario === "after output" || scenario === "pi after output" || scenario === "pi charged") {
          expect(state.run.status).toBe("failed");
          return;
        }
        expect(state.run.status).toBe("queued");
        expect(state.run.modelExecution).toMatchObject({ agentEngine: "pi", modelId: backup, failover: { reason: "limit" } });
        await state.executor.continueRun(state.run.id, "second-worker");
        expect(calls).toHaveBeenCalledTimes(2);
        expect(segments[1]).toBe(scenario === "before dispatch" ? undefined : desktopAgentSegmentId({ nativeSignInBackup: true }));
        expect(state.run.status).toBe(scenario === "second refusal" ? "failed" : "completed");
      } finally { await model.close(); }
    },
  );

  it.each([false, true])("restricts a pending charge to an included backup (payer changed: %s)", async (changed) => {
    const { model, state, calls } = await setup(true, "The provider result or charge is still being checked. Do not submit a new paid request.");
    try {
      state.extraConnections.push({ ...state.credentialFixture, provider: "anthropic", id: "included", secretId: "fixture-included" });
      state.savedBackups.push({ provider: "anthropic", modelId: "claude-sonnet-4-6", position: 2, credentialId: "included", thinkingLevel: null });
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.modelExecution).toMatchObject({ credentialId: "included", failover: { pendingCharge: true, costClass: "included" } });
      if (changed) state.extraConnections.at(-1)!.secretId = "fixture-key";
      await state.executor.continueRun(state.run.id, "worker");
      if (changed) {
        expect(state.run.status).toBe("failed");
        expect(calls).toHaveBeenCalledTimes(1);
        return;
      }
      expect(state.run.status).toBe("completed");
      expect(calls.mock.calls.at(-1)![0].fallbackModels).toEqual([]);
      expect(state.finalizeRun.mock.calls.at(-1)![0].blocks.at(-1)).toMatchObject({ kind: "model_switch", pendingCharge: true });
    } finally { await model.close(); }
  });

  it.each([false, true])("shares pending Credit permission and rechecks it before dispatch (revoked: %s)", async revoked => {
    const { model, state, calls } = await setup(true, "The provider result or charge is still being checked. Do not submit a new paid request.");
    try {
      state.ownerDefaults.pendingBackupDailyMicros = 500000;
      state.credentialFixture.secretId = "fixture-credits";
      state.botSettings.modelId = "mycellios/managed/antseed/deepseek";
      state.extraConnections.length = state.savedBackups.length = 0;
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.modelExecution).toMatchObject({ failover: { pendingCharge: true, costClass: "credits" } });
      if (revoked) state.ownerDefaults.pendingBackupDailyMicros = 0;
      await state.executor.continueRun(state.run.id, "worker");
      expect(calls).toHaveBeenCalledTimes(revoked ? 1 : 2);
      if (!revoked) expect(calls.mock.calls.at(-1)![0].model.reservePendingBackup).toBeTypeOf("function");
    } finally { await model.close(); }
  });

  it("rests a pending model without charging the saved paid backup until a separate turn", async () => {
    const { model, state, calls } = await setup(true, "The provider result or charge is still being checked. Do not submit a new paid request.");
    try {
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("failed");
      expect(state.routeHolds[0]).toMatchObject({ cause: "unavailable", modelId: model.model.id });
      Object.assign(state.run, { id: "next-turn", status: "queued", modelExecution: null });
      await state.executor.continueRun(state.run.id, "worker");
      expect(calls).toHaveBeenCalledTimes(1);
      expect(state.run.modelExecution).toMatchObject({ modelId: "backup-model", failover: { reason: "unavailable" } });
    } finally { await model.close(); }
  });

  it("requeues a turn that produced nothing on the next backup and keeps each route once", async () => {
    const { model, state, calls } = await setup();
    try {
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("queued");
      expect(state.run.modelExecution).toMatchObject({
        agentEngine: "pi", modelId: "backup-model", credentialId: "backup-credential",
        failover: { reason: "limit", costClass: "metered" },
      });
      expect(state.finalizeRun).not.toHaveBeenCalled();
      expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: expect.stringContaining("run") }));
      expect(calls).toHaveBeenCalledTimes(1);
    } finally {
      await model.close();
    }
  });

  it("answers on the backup next and tells the person where it continued", async () => {
    const { model, state, calls } = await setup();
    try {
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("queued");
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("completed");
      expect(calls.mock.calls.at(-1)![0].model.id).toBe("backup-model");
      const blocks = state.finalizeRun.mock.calls.at(-1)![0].blocks;
      expect(blocks.at(-1)).toMatchObject({ kind: "model_switch", reason: "limit", costClass: "metered", toModel: expect.stringContaining("backup-model") });
    } finally {
      await model.close();
    }
  });

  it("rests the failed route and starts the next turn straight on the backup", async () => {
    const { model, state, calls } = await setup();
    try {
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.routeHolds).toHaveLength(1);
      expect(state.routeHolds[0]).toMatchObject({ cause: "billing", modelId: "" });
      // A new turn of the same Mico never calls the primary: it is resting.
      Object.assign(state.run, { id: "next-turn", status: "queued", modelExecution: null });
      const before = calls.mock.calls.length;
      await state.executor.continueRun(state.run.id, "worker");
      expect(calls.mock.calls.length).toBe(before);
      expect(state.run.status).toBe("queued");
      expect(state.run.modelExecution).toMatchObject({ modelId: "backup-model", failover: { reason: "limit" } });
    } finally {
      await model.close();
    }
  });

  it("probes the primary again once its rest is over and forgets the hold when it answers", async () => {
    const { model, state, calls } = await setup(false);
    try {
      state.routeHolds.push({
        userId: "fixture-owner", provider: model.model.provider, credentialId: "", modelId: "",
        cause: "billing", until: new Date(Date.now() - 1_000), failures: 1, updatedAt: new Date(0),
      });
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("completed");
      expect(calls.mock.calls.at(-1)![0].model.id).toBe(model.model.id);
      expect(state.routeHolds).toHaveLength(0);
    } finally {
      await model.close();
    }
  });

  describe("asking before paying", () => {
    // The connection is not in the person's own list, so it is an automatic backup that bills.
    async function askSetup() {
      const ctx = await setup();
      ctx.state.savedBackups.length = 0;
      return ctx;
    }

    it.each([false, true])("gates Pi resolution of an unsaved metered backup (paid %s)", async (paidBackup) => {
      const { model, state, calls } = await setup(false);
      try {
        state.savedBackups.length = 0;
        Object.assign(state.ownerDefaults, { paidBackup });
        await state.executor.continueRun(state.run.id, "worker");
        const request = calls.mock.calls[0]![0];
        const choice = request.fallbackModels!.find(c => c.connectionId === "backup-credential")!;
        const resolved = request.resolveFallbackModel!(choice.provider, choice.id, choice.connectionId);
        if (paidBackup) await expect(resolved).resolves.toMatchObject({ id: choice.id });
        else await expect(resolved).rejects.toThrow(/approval/i);
      } finally {
        await model.close();
      }
    });

    it("asks before moving to a route the person never chose and that bills them", async () => {
      const { model, state, calls } = await askSetup();
      try {
        await state.executor.continueRun(state.run.id, "worker");
        expect(state.run.status).toBe("waiting_input");
        expect(state.finalizeRun).not.toHaveBeenCalled();
        expect(calls).toHaveBeenCalledTimes(1);
        const ask = state.pauseRunForInput.mock.calls.at(-1)![0] as {
          modelSwitchApproval: string;
          blocks: Array<{ kind: string; text: string; actions: Array<{ id: string }> }>;
        };
        expect(ask.blocks[0]).toMatchObject({ kind: "ask", actions: [{ id: "allow-backup" }] });
        expect(ask.blocks[0]!.text).toContain("billed per use");
        expect(state.run.modelExecution).toMatchObject({ failover: { costClass: "metered", approval: ask.modelSwitchApproval } });
      } finally {
        await model.close();
      }
    });

    it("moves on without asking when the person allows paid backups, even for a routine", async () => {
      const { model, state } = await askSetup();
      try {
        (state.ownerDefaults as Record<string, unknown>).paidBackup = true;
        await state.executor.continueRun(state.run.id, "worker");
        expect(state.run.status).toBe("queued");
        expect(state.pauseRunForInput).not.toHaveBeenCalled();
        expect(state.run.modelExecution).toMatchObject({ failover: { costClass: "metered" } });
        expect((state.run.modelExecution as { failover: { approval?: string } }).failover.approval).toBeUndefined();
      } finally {
        await model.close();
      }
    });

    it("starts on the backup once the person approves, and tells them what it cost", async () => {
      const { model, state, calls } = await askSetup();
      try {
        await state.executor.continueRun(state.run.id, "worker");
        const { modelSwitchApproval } = state.pauseRunForInput.mock.calls.at(-1)![0] as { modelSwitchApproval: string };
        Object.assign(state.run, { status: "queued", checkpoint: `model_switch_approved:${modelSwitchApproval}` });
        await state.executor.continueRun(state.run.id, "worker");
        expect(state.run.status).toBe("completed");
        expect(state.run.checkpoint).toBeNull();
        expect(calls.mock.calls.at(-1)![0].model.id).not.toBe(model.model.id);
        const blocks = state.finalizeRun.mock.calls.at(-1)![0].blocks;
        expect(blocks.at(-1)).toMatchObject({ kind: "model_switch", costClass: "metered" });
      } finally {
        await model.close();
      }
    });

    it("never starts on the paid route without the recorded approval", async () => {
      const { model, state, calls } = await askSetup();
      try {
        await state.executor.continueRun(state.run.id, "worker");
        Object.assign(state.run, { status: "queued", checkpoint: null });
        await state.executor.continueRun(state.run.id, "worker");
        expect(state.run.status).toBe("failed");
        expect(calls).toHaveBeenCalledTimes(1);
      } finally {
        await model.close();
      }
    });
  });

  it("keeps the error when failover is off", async () => {
    const { model, state } = await setup();
    try {
      state.ownerDefaults.automaticBackup = false;
      await state.executor.continueRun(state.run.id, "worker");
      expect(state.run.status).toBe("failed");
    } finally {
      await model.close();
    }
  });
});

describe("Automatic mode falls back to subscriptions, then Mycellios Free, then Credits", () => {
  const codexLimit = "You have hit your ChatGPT usage limit. Try again in ~3000 min.";

  async function setup(answers: (modelId: string, provider: string) => string | undefined, dailyMicros = 500_000) {
    const model = await startModelEmulator({ steps: [] });
    const runtime = new PiAgentRuntime();
    const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request) {
      const refusal = answers(request.model.id, request.model.provider);
      if (refusal) throw new ModelAccountError(refusal);
      yield { type: "done", text: `Answered on ${request.model.id}.` };
    });
    const state = fixture(model.model, false, "read_file", false, runtime);
    state.account.automatic = true;
    Object.assign(state.run, { routine: { whenLimitReached: "wait" } });
    // The Mico follows the account: it has no model of its own.
    Object.assign(state.botSettings, { modelProvider: null, modelId: null });
    state.ownerDefaults.pendingBackupDailyMicros = dailyMicros;
    // Codex and Go are subscriptions; OpenRouter is a key billed per use.
    state.extraConnections.push(
      { ...state.credentialFixture, id: "codex", provider: "openai-codex", defaultModel: "", secretId: "fixture-included" },
      { ...state.credentialFixture, id: "go", provider: "opencode-go", defaultModel: "", secretId: "fixture-go" },
      { ...state.credentialFixture, id: "mycellios", defaultModel: "", secretId: "fixture-mycellios" },
      { ...state.credentialFixture, id: "metered", provider: "openrouter", defaultModel: "", secretId: "fixture-go" },
    );
    const used = () => calls.mock.calls.map(([request]) => request.model.id.startsWith("mycellios/")
      ? request.model.id : request.model.provider);
    const step = async () => {
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "worker");
    };
    return { model, state, calls, used, step };
  }
  const limited = (_modelId: string, provider: string) =>
    provider === "openai-codex" ? codexLimit : provider === "opencode-go" ? "429 Too many requests" : undefined;

  it("tries the other subscription, the free route and then a capped Credit model, never the metered key", async () => {
    const free = "mycellios/managed/free";
    const paid = "mycellios/managed/antseed/deepseek";
    const test = await setup((modelId, provider) => modelId === paid ? undefined
      : modelId === free ? "This free model is busy right now. Try again in a few minutes or choose another model."
      : limited(modelId, provider) ?? "unexpected route");
    try {
      test.state.run.trigger = "user";
      for (let turn = 0; turn < 4; turn++) await test.step();
      expect(test.used()).toEqual(["openai-codex", "opencode-go", free, paid]);
      expect(test.state.run.status).toBe("completed");
      expect(test.state.pauseRunForInput).not.toHaveBeenCalled();
      expect(test.state.run.modelExecution).toMatchObject({ cappedCredits: true, failover: { costClass: "credits" } });
      expect(test.calls.mock.calls.at(-1)![0].model.reservePendingBackup).toBeTypeOf("function");
      expect(test.calls.mock.calls[2]![0].model.reservePendingBackup).toBeUndefined();
    } finally { await test.model.close(); }
  });

  it("never spends Credits without a daily limit, and asks before the metered key", async () => {
    const test = await setup((modelId, provider) => modelId === "mycellios/managed/free"
      ? "You have used today's free Mycellios messages. They renew at 00:00 UTC, or choose another model."
      : limited(modelId, provider), 0);
    try {
      test.state.run.trigger = "user";
      for (let turn = 0; turn < 3; turn++) await test.step();
      expect(test.used()).toEqual(["openai-codex", "opencode-go", "mycellios/managed/free"]);
      expect(test.state.run.status).toBe("waiting_input");
      expect(test.state.run.modelExecution).toMatchObject({ failover: { costClass: "metered" } });
    } finally { await test.model.close(); }
  });

  it("stops before a chosen Credit model once the daily limit is removed", async () => {
    const test = await setup((modelId, provider) => modelId === "mycellios/managed/free"
      ? "503 Service unavailable" : limited(modelId, provider));
    try {
      test.state.run.trigger = "user";
      for (let turn = 0; turn < 3; turn++) await test.step();
      expect(test.state.run.modelExecution).toMatchObject({ cappedCredits: true });
      test.state.ownerDefaults.pendingBackupDailyMicros = 0;
      await test.step();
      // No call was made on Credits; the only route left asks first.
      expect(test.calls).toHaveBeenCalledTimes(3);
      expect(test.state.run.status).toBe("waiting_input");
      expect(test.state.run.modelExecution).toMatchObject({ failover: { costClass: "metered" } });
    } finally { await test.model.close(); }
  });

  it("moves a routine to the next route instead of waiting for the reset", async () => {
    const test = await setup((_modelId, provider) => provider === "openai-codex" ? codexLimit : undefined);
    try {
      await test.step();
      expect(test.state.run).not.toHaveProperty("limitResetAt");
      expect(test.state.run.modelExecution).toMatchObject({ provider: "opencode-go", failover: { costClass: "included" } });
      await test.step();
      expect(test.state.run.status).toBe("completed");
    } finally { await test.model.close(); }
  });

  it("makes a routine wait for the reset only when no route answers", async () => {
    const test = await setup((modelId, provider) => limited(modelId, provider) ?? "503 Service unavailable", 0);
    try {
      // Without a key billed per use to ask about.
      test.state.extraConnections.pop();
      for (let turn = 0; turn < 3; turn++) await test.step();
      expect(test.used()).toEqual(["openai-codex", "opencode-go", "mycellios/managed/free"]);
      expect(test.state.run.status).toBe("queued");
      expect((test.state.run as { limitResetAt?: Date }).limitResetAt!.getTime()).toBeGreaterThan(Date.now() + 2 * 24 * 3600_000);
      // It resolves its model again when it wakes.
      expect(test.state.run.modelExecution).not.toMatchObject({ provider: expect.anything() });
    } finally { await test.model.close(); }
  });

  it("waits for the reset when the backup picked during the turn does not answer either", async () => {
    const test = await setup(() => undefined, 0);
    const resetAt = Date.now() + 3 * 24 * 3600_000;
    try {
      test.calls.mockImplementation(async function* (request) {
        if (request.model.provider === "openai-codex") {
          const choice = request.fallbackModels!.find((entry) => entry.provider === "opencode-go")!;
          await request.resolveFallbackModel!(choice.provider, choice.id, choice.connectionId);
          await request.onModelChange!(choice.provider, choice.id, choice.connectionId,
            JSON.stringify({ version: 1, restartInterrupted: true, provider: "openai-codex", model: request.model.id,
              systemPrompt: "fixture", pendingToolCallId: "", historyMessageIds: [],
              messages: [{ role: "user", content: "fixture", timestamp: 1 }] }), resetAt);
        }
        throw new ModelAccountError("503 Service unavailable");
      });
      test.state.extraConnections.splice(2);
      await test.step();
      expect(test.state.run.status).toBe("queued");
      expect((test.state.run as { limitResetAt?: Date }).limitResetAt).toEqual(new Date(resetAt));
      expect(test.state.effects).toEqual([]);
    } finally { await test.model.close(); }
  });
});

describe("Automatic mode uses the Claude and Codex sign-ins of the Mico's own PC", () => {
  const codexLimit = "You have hit your ChatGPT usage limit. Try again in ~3000 min.";
  const signedIn = (...engines: Array<"claude" | "codex">): NativeEngineState =>
    ({ engines, signedOut: [], signedIn: engines, desktopQuotaContinuation: true });

  /** A This PC Mico whose pi turns run on that PC, with an image in the chat. */
  async function setup(answers: (request: { agentEngine?: string; model: { id: string; provider: string } }) => string | Error | undefined,
    options: { subscriptions?: boolean; partial?: boolean; engines?: NativeEngineState } = {}) {
    const model = await startModelEmulator({ steps: [] });
    const runtime = new PiAgentRuntime();
    const segments: Array<string | undefined> = [];
    const refusedSwitches: string[] = [];
    const calls = vi.spyOn(runtime, "run").mockImplementation(async function* (request, context) {
      segments.push(desktopAgentSegmentId(request));
      context?.onDesktopRunDispatched?.();
      const answer = answers(request);
      if (answer === undefined) {
        yield { type: "done", text: `Answered on ${request.model.provider}.` };
        return;
      }
      // What Pi does before giving up: it asks for each of its own backups in order.
      if (request.agentEngine === "pi") {
        for (const choice of request.fallbackModels ?? []) {
          await request.resolveFallbackModel!(choice.provider, choice.id, choice.connectionId)
            .then(() => undefined, () => { refusedSwitches.push(choice.provider); });
        }
      }
      if (options.partial && request.agentEngine === "claude") yield { type: "text", text: "Started." };
      // A CLI on the PC reports that its model started before it fails.
      if (request.agentEngine !== "pi") {
        yield { type: "usage", provider: request.model.provider, model: request.model.id,
          inputTokens: null, outputTokens: null, costUsd: null, usageSource: "native-cli" };
      }
      throw typeof answer === "string" ? new ModelAccountError(answer) : answer;
    });
    const state = fixture(model.model, false, "read_file", false, runtime, false, true);
    state.account.automatic = true;
    state.pc.computerKind = "desktop";
    state.pc.engines = options.engines ?? signedIn("claude");
    state.pc.image = true;
    Object.assign(state.run, { trigger: "user", sourceMessageId: "fixture-source" });
    Object.assign(state.botSettings, { modelProvider: null, modelId: null });
    state.ownerDefaults.pendingBackupDailyMicros = 0;
    if (options.subscriptions !== false) state.extraConnections.push(
      { ...state.credentialFixture, id: "codex", provider: "openai-codex", defaultModel: "", secretId: "fixture-included" },
      { ...state.credentialFixture, id: "go", provider: "opencode-go", defaultModel: "", secretId: "fixture-go" },
    );
    state.extraConnections.push({ ...state.credentialFixture, id: "mycellios", defaultModel: "", secretId: "fixture-mycellios" });
    const used = () => calls.mock.calls.map(([request]) => request.agentEngine !== "pi"
      ? request.model.provider : request.model.id.startsWith("mycellios/") ? request.model.id : request.model.provider);
    const step = async () => {
      state.run.status = "queued";
      await state.executor.continueRun(state.run.id, "worker");
    };
    return { model, state, calls, used, step, segments, refusedSwitches };
  }
  const exhausted = (request: { agentEngine?: string; model: { id: string; provider: string } }) =>
    request.model.provider === "openai-codex" && request.agentEngine === "pi" ? codexLimit
    : request.model.provider === "opencode-go" ? "429 Too many requests" : undefined;

  it.each(["codex", "claude"] as const)("recovers once after a subscription and PC quota refusal (%s)", async engine => {
    const test = await setup(request => request.agentEngine === engine
      ? nativeAgentProtocolError({ message: engine === "claude" ? "You've hit your limit" : codexLimit })
      : exhausted(request), { engines: signedIn(engine) });
    try {
      // Without a Go connection, only the included subscription, PC and free route remain.
      test.state.extraConnections.splice(1, 1);
      await test.step();
      await test.step();
      expect(test.state.run.status).toBe("queued");
      const persisted = JSON.stringify(test.state.run.modelExecution);
      test.state.run.modelExecution = JSON.parse(persisted);
      await test.state.executor.continueRun(test.state.run.id, "replacement-worker");
      expect(test.state.run.status).toBe("completed");
      await test.state.executor.continueRun(test.state.run.id, "duplicate-worker");
      expect(test.used()).toEqual(["openai-codex", "native-" + engine, "mycellios/managed/free"]);
      expect(new Set(test.segments).size).toBe(3);
      expect(test.calls.mock.calls.map(([r]) => r.runId)).toEqual(Array(3).fill(test.state.run.id));
      expect(test.state.effects).toEqual([]);
      expect(test.state.pauseRunForInput).not.toHaveBeenCalled();
    } finally { await test.model.close(); }
  });

  it.each(["codex", "claude"] as const)("ends after the next subscription also refuses (%s)", async engine => {
    const test = await setup(request => request.agentEngine === engine
      ? nativeAgentProtocolError({ message: engine === "claude" ? "You've hit your limit" : codexLimit })
      : exhausted(request), { engines: signedIn(engine) });
    try {
      await test.step();
      await test.step();
      expect(test.state.run.status).toBe("queued");
      await test.step();
      expect(test.state.run.status).toBe("failed");
      expect(test.used()).toEqual(["openai-codex", "native-" + engine, "opencode-go"]);
      expect(test.calls.mock.calls[2]![0].fallbackModels ?? []).toEqual([]);
      expect(test.state.effects).toEqual([]);
    } finally { await test.model.close(); }
  });

  it.each(["legacy", "downgrade", "hold", "resume", "transient", "offline", "cancel while offline", "downgrade while offline",
    "relay changed", "body disconnected", "worker shutdown", "denied"] as const)(
    "checks Desktop capability and route holds at the right boundary (%s)", async scenario => {
      const test = await setup(request => request.agentEngine === "claude"
        ? nativeAgentProtocolError({ message: "You've hit your limit" }) : exhausted(request));
      try {
        const { pc, run, effects, routeHolds } = test.state;
        const disconnected = scenario === "offline" || scenario === "cancel while offline" || scenario === "downgrade while offline";
        const interrupted = scenario === "relay changed" || scenario === "body disconnected" || scenario === "worker shutdown";
        const succeeds = scenario === "resume" || scenario === "transient" || scenario === "offline";
        let checks = 0;
        const legacy = { ...signedIn("claude") };
        delete legacy.desktopQuotaContinuation;
        test.state.extraConnections.splice(1, 1);
        if (scenario === "legacy") pc.engines = legacy;
        await test.step();
        await test.step();
        if (scenario !== "legacy") {
          expect(run.status).toBe("queued");
          if (scenario === "downgrade") pc.engines = legacy;
          else {
            const route = run.modelExecution as { provider: string; modelId: string };
            routeHolds.push({ userId: run.userId, provider: route.provider, credentialId: "", modelId: route.modelId,
              cause: "usage", until: new Date(Date.now() + 60_000), failures: 1, updatedAt: new Date() });
            if (succeeds || disconnected || interrupted || scenario === "denied") {
              if (scenario !== "resume") {
                Object.defineProperty(pc, "engines", { configurable: true, get() {
                  checks++;
                  if (scenario === "worker shutdown") test.state.shutdown.abort();
                  if (scenario === "relay changed") throw new Error("The PC connection changed during this run. Check existing results before starting a new request.");
                  if (scenario === "body disconnected") throw new TypeError("terminated");
                  if (scenario === "denied") throw new Error("Local computer access is unavailable: the Desktop session or computer permission was refused. Check Mycellios Desktop.");
                  if (checks === 1 || disconnected) throw new Error("Desktop temporarily unavailable");
                  return signedIn("claude");
                } });
              }
              effects.push({ kind: "runtime_checkpoint", status: "runtime_checkpoint", spaceId: run.spaceId,
                runId: run.id, idempotencyKey: JSON.stringify(["runtime_checkpoint", run.id]),
                result: JSON.stringify({ version: 1, provider: route.provider, model: route.modelId, systemPrompt: "",
                  restartInterrupted: true, pendingToolCallId: "", messages: [{ role: "toolResult", toolCallId: "original",
                    content: [{ type: "text", text: "saved result" }] }] }) });
            }
          }
          await test.step();
        }
        if (scenario === "relay changed") {
          expect(test.state.quotaProbes.slice(-2)).toEqual([false, true]);
          expect(test.state.quotaProbes.slice(0, -2)).not.toContain(true);
        }
        if (interrupted) {
          expect(run.status).toBe("queued");
          expect(effects.find(e => e.kind === "runtime_checkpoint")?.result).toContain("saved result");
          expect(test.calls).toHaveBeenCalledTimes(2);
          expect(test.state.enqueue).toHaveBeenCalledWith(expect.objectContaining({ name: "run.continue", availableAt: expect.any(Date) }));
          return;
        }
        if (scenario === "denied") expect(checks).toBe(1);
        if (disconnected) {
          const savedId = run.id;
          for (let outage = 0; outage < 4; outage++) {
            expect(run.status).toBe("queued");
            expect(test.calls).toHaveBeenCalledTimes(2);
            expect(effects.filter(e => e.kind === "runtime_checkpoint")).toHaveLength(1);
            expect(effects.find(e => e.kind === "runtime_checkpoint")?.result).toContain("saved result");
            const delayed = test.state.enqueue.mock.calls.filter(([job]) => job.name === "run.continue" && job.availableAt);
            expect(delayed.length).toBeGreaterThanOrEqual(outage + 1);
            if (outage === 3) {
              if (scenario === "cancel while offline") run.status = "cancelled";
              Object.defineProperty(pc, "engines", {
                value: scenario === "downgrade while offline" ? legacy : signedIn("claude"),
              });
            }
            await test.state.executor.continueRun(savedId, "replacement-" + outage);
          }
          expect(run.id).toBe(savedId);
          expect(checks).toBe(8);
        }
        expect(run.status).toBe(scenario === "cancel while offline" ? "cancelled" : succeeds ? "completed" : "failed");
        expect(test.calls).toHaveBeenCalledTimes(succeeds ? 3 : 2);
        if (scenario === "transient") expect(checks).toBe(2);
        if (succeeds) expect(test.calls.mock.calls[2]![0].turnCheckpoint).toContain("saved result");
      } finally { await test.model.close(); }
    },
  );

  it("respects cancellation before the final authorized segment starts", async () => {
    const test = await setup(request => request.agentEngine === "claude"
      ? nativeAgentProtocolError({ message: "You've hit your limit" }) : exhausted(request));
    try {
      test.state.extraConnections.splice(1, 1);
      await test.step();
      await test.step();
      expect(test.state.run.status).toBe("queued");
      test.state.run.status = "cancelled";
      await test.state.executor.continueRun(test.state.run.id, "replacement-worker");
      expect(test.state.run.status).toBe("cancelled");
      expect(test.used()).toEqual(["openai-codex", "native-claude"]);
    } finally { await test.model.close(); }
  });

  it.each(["partial", "ambiguous", "pending", "revoked", "last refusal"] as const)(
    "does not replay a refused PC segment (%s)", async scenario => {
      const test = await setup(request => request.agentEngine === "claude"
        ? nativeAgentProtocolError({ message: scenario === "ambiguous" ? "Connection closed" : "You've hit your limit" })
        : codexLimit, { partial: scenario === "partial" });
      try {
        test.state.extraConnections.splice(1, 1);
        await test.step();
        if (scenario === "pending") {
          const execution = test.state.run.modelExecution as { failover: { pendingCharge?: true } };
          execution.failover.pendingCharge = true;
        }
        if (scenario === "revoked") test.state.extraConnections.splice(1);
        await test.step();
        if (scenario === "last refusal") {
          expect(test.state.run.status).toBe("queued");
          await test.step();
        }
        expect(test.used()).toEqual(["openai-codex", ...(scenario === "pending" ? [] : ["native-claude"]),
          ...(scenario === "last refusal" ? ["mycellios/managed/free"] : [])]);
        expect(test.state.run.status).toBe("failed");
        expect(test.state.effects).toEqual([]);
      } finally { await test.model.close(); }
    },
  );

  it("takes an exhausted subscription's turn to Claude on the Mico's PC, with its image", async () => {
    const test = await setup(exhausted);
    try {
      await test.step();
      await test.step();
      expect(test.used()).toEqual(["openai-codex", "native-claude"]);
      expect(test.state.run.status, JSON.stringify(test.state.finalizeRun.mock.calls)).toBe("completed");
      // Pi never switched by itself before the PC had its turn, and never received the PC route.
      expect(test.refusedSwitches).not.toHaveLength(0);
      expect(test.calls.mock.calls[0]![0].fallbackModels!.map((choice) => choice.provider)).not.toContain("native-claude");
      expect(test.calls.mock.calls[1]![0].agentEngine).toBe("claude");
      expect(test.calls.mock.calls[1]![0].currentTurnImages).toHaveLength(1);
      // The PC's start was spent by Pi, so Claude takes the one spare start there.
      expect(test.segments).toEqual([undefined, desktopAgentSegmentId({ nativeSignInBackup: true })]);
      expect(test.state.run.modelExecution).toMatchObject({ agentEngine: "claude", pcSession: true, failover: { costClass: "included" } });
      expect(test.state.pauseRunForInput).not.toHaveBeenCalled();
      expect(test.state.finalizeRun.mock.calls.at(-1)![0].blocks.at(-1))
        .toMatchObject({ kind: "model_switch", toModel: "Claude Code (PC)" });
    } finally { await test.model.close(); }
  });

  it.each([
    ["offline", undefined],
    ["signed out", { engines: ["claude"], signedOut: ["claude"], signedIn: [] } as NativeEngineState],
  ] as const)("falls through to the next route while the PC is %s", async (_name, engines) => {
    const test = await setup(exhausted);
    test.state.pc.engines = engines as NativeEngineState | undefined;
    try {
      await test.step();
      expect(test.used()).toEqual(["openai-codex"]);
      // Without a PC route Pi switches by itself, as before.
      expect(test.refusedSwitches).not.toContain("opencode-go");
      expect(test.calls.mock.calls[0]![0].fallbackModels!.map((choice) => choice.provider)).toContain("opencode-go");
      expect(test.state.run.modelExecution).toMatchObject({ agentEngine: "pi", provider: "opencode-go" });
    } finally { await test.model.close(); }
  });

  it("moves on when the PC leaves after it was chosen, without starting there", async () => {
    const test = await setup(exhausted);
    try {
      await test.step();
      expect(test.state.run.modelExecution).toMatchObject({ agentEngine: "claude", pcSession: true });
      test.state.pc.engines = undefined;
      await test.step();
      expect(test.calls).toHaveBeenCalledTimes(1);
      expect(test.state.run.status).toBe("queued");
      expect(test.state.run.modelExecution).toMatchObject({ agentEngine: "pi", provider: "opencode-go", failover: { desktopBackup: true } });
    } finally { await test.model.close(); }
  });

  it("goes to Mycellios Free when the PC's own limit is reached before it did anything", async () => {
    const test = await setup((request) => request.agentEngine === "claude" ? nativeAgentProtocolError({ message: "You've hit your limit" })
      : request.model.id === "mycellios/managed/free" ? undefined : codexLimit, { subscriptions: false });
    try {
      // No subscription on the account: the PC goes first, before Mycellios.
      await test.step();
      expect(test.calls).not.toHaveBeenCalled();
      expect(test.state.run.modelExecution).toMatchObject({ agentEngine: "claude", pcSession: true });
      await test.step();
      await test.step();
      expect(test.used()).toEqual(["native-claude", "mycellios/managed/free"]);
      expect(test.state.run.status, JSON.stringify(test.state.finalizeRun.mock.calls)).toBe("completed");
      expect(test.state.routeHolds).toEqual([expect.objectContaining({ provider: "native-claude", cause: "usage" })]);
    } finally { await test.model.close(); }
  });

  it("leaves a PC whose CLI fails to sign in without resting it", async () => {
    const test = await setup((request) => request.agentEngine === "claude"
      ? new Error("Install and sign in to claude on the computer running this server first.")
      : request.model.id === "mycellios/managed/free" ? undefined : codexLimit, { subscriptions: false });
    try {
      await test.step();
      await test.step();
      await test.step();
      expect(test.used()).toEqual(["native-claude", "mycellios/managed/free"]);
      expect(test.state.run.status).toBe("completed");
      expect(test.state.routeHolds).toEqual([]);
    } finally { await test.model.close(); }
  });

  it("does not use the PC outside Automatic", async () => {
    const test = await setup(exhausted);
    test.state.account.automatic = false;
    try {
      await test.step();
      expect(test.used()).not.toContain("native-claude");
      expect(test.state.run.modelExecution).not.toMatchObject({ pcSession: true });
    } finally { await test.model.close(); }
  });
});
