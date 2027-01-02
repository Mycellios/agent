import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import type { AppendEventInput, Prisma } from "@mycellios/db";
import { appendEventInTransaction } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import {
  createRunExecutor,
  ROUTINE_FAILURE_SURFACE_ERROR,
  ROUTINE_SILENT_REPLY_GUIDANCE,
} from "./executor.js";
import { reviewChanges } from "./proactive-event-check.js";
import { ROUTINE_RUN_SCHEDULE_UPDATE_ERROR } from "./schedule-tools.js";

vi.mock("./proactive-event-check.js", async (original) => ({
  ...(await original<typeof import("./proactive-event-check.js")>()),
  reviewChanges: vi.fn(),
}));

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  provisionComputer: async (_deps: unknown, _id: string, context: { isolatedWorkspace?: boolean }) =>
    ({ id: "computer-1", kind: context.isolatedWorkspace ? "boat" : "desktop" }),
}));

type ThreadShape = {
  id: string;
  botId: string | null;
  taskBotId: string | null;
  startedBy: string | null;
  projectKey: string | null;
  taskKey: string | null;
};


const MAIN: ThreadShape = {
  id: "main",
  botId: "bot-1",
  taskBotId: null,
  startedBy: null,
  projectKey: null,
  taskKey: null,
};
const ROUTINE: ThreadShape = {
  id: "routine-thread",
  botId: null,
  taskBotId: "bot-1",
  startedBy: "routine",
  projectKey: "routine:routine-1",
  taskKey: "routine:routine-1",
};
const routineRow = {
  id: "routine-1",
  spaceId: "space-1",
  botId: "bot-1",
  userId: "user-1",
  threadId: "routine-thread",
  name: "Price watch",
  prompt: "Check the prices",
  crons: ["0 8 * * *"],
  timezone: "UTC",
  active: true,
  watch: null,
  lastRunAt: null,
  nextRunAt: new Date("2026-11-23T08:00:00.000Z"),
};
const finalized = (finalizeRun: ReturnType<typeof vi.fn>) =>
  (finalizeRun.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];

/** One turn with a fake runtime that may call tools; returns what the runtime was offered. */
async function turn(
  thread: ThreadShape,
  options: {
    trigger?: string;
    boat?: boolean;
    calls?: Array<{ name: string; args: Record<string, unknown> }>;
    taskReport?: { runId: string; threadId: string; seq: number };
    clientNonce?: string | null;
    routineId?: string | null;
    reply?: string;
    routine?: Record<string, unknown> | null;
    jarvis?: "only" | "mixed";
    discoverTools?: () => Promise<never[]>;
  } = {},
) {
  const run = {
    id: "run-1",
    botId: "bot-1",
    threadId: thread.id,
    taskId: "task-1",
    spaceId: "space-1",
    userId: "user-1",
    status: "queued",
    trigger: options.trigger ?? "user",
    sourceMessageId: null,
    clientNonce: options.clientNonce ?? null,
    routineId: options.routineId === undefined ? "routine-1" : options.routineId,
    startedAt: new Date("2026-11-22T08:00:00.000Z"),
    leaseFence: 0,
  };
  const results: unknown[] = [];
  let offered: AgentRunRequest | undefined;
  const runtimeRun = vi.fn(async function* (request: AgentRunRequest) {
    offered = request;
    for (const [index, call] of (options.calls ?? []).entries())
      results.push(
        await request.executeTool!(call.name, call.args, `call-${index}`).catch(
          (error: unknown) => ({ thrown: String(error) }),
        ),
      );
    const reply = options.reply ?? "Done.";
    if (reply) yield { type: "text" as const, text: reply };
    yield { type: "done" as const, text: reply };
  });
  const savedEvents: AppendEventInput[] = [];
  // Models this fixture does not describe read as empty (approval rules, preferences, ...).
  const empty = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
  };
  const withEmptyModels = <T extends object>(models: T): T =>
    new Proxy(models, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key.startsWith("$") || key === "then"
          ? Reflect.get(target, key)
          : empty,
    });
  const prisma = withEmptyModels({
    user: {
      findUniqueOrThrow: async () => ({ micoDefaults: {} }),
      findUnique: vi.fn(async () => ({
        automaticModel: false,
        micoDefaults: { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, startHour: 0, endHour: 24 } },
        timezone: "UTC",
      })),
    },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async ({select}: {select?:{bot?:unknown}}) => select?.bot ? {bot:{notifyOnFinish:true},thread:{groupId:null,nextMessageSeq:3}}:null),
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
        name: "Assistant",
        ...(options.jarvis ? {
          micoPreferences: { proactive: { enabled: true, every: "daily", jarvisSources: ["jmail"],
            ...(options.jarvis === "mixed" ? { eventAccounts: [{ source: "outlook_mail", accountId: "a".repeat(128) }] } : {}),
          } },
        } : {}),
        title: "Assistant",
        description: "Test assistant",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        computerId: "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: { id: "computer-1", scope: options.boat ? "isolated" : "dedicated", kind: options.boat ? "boat" : "desktop" },
      })),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => ({ taskConcurrency: 4, agentEngine: "pi" })),
    },
    attempt: {
      create: vi.fn(async () => ({ id: "attempt-1" })),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: savedEvents.length + 1 })),
      findUniqueOrThrow: vi.fn(async () => ({
        ...thread,
        userId: run.userId,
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
      create: vi.fn(async ({ data }: { data: unknown }) => ({
        ...(data as object),
        id: "message-1",
      })),
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
    },
    task: { findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Do the work" })) },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    connection: { findMany: vi.fn(async () => []) },
    userModelPreference: { findFirst: vi.fn(async () => null) },
    secret: { findFirst: vi.fn(async () => null) },
    userModelCredential: { findFirst: vi.fn(async () => null) },
    spaceSettingOverride: { findUnique: vi.fn(async () => null) },
    userModelRoleChoice: { findMany: vi.fn(async () => []) },
    deploymentSettings: {
      findUnique: vi.fn(async () => ({
        defaultModelProvider: "openrouter",
        defaultModelId: options.boat ? "openai/gpt-4o" : "fixture-model",
      })),
    },
    taughtSkill: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    agentSecret: { findMany: vi.fn(async () => []) },
    botSecret: { findMany: vi.fn(async () => []) },
    agentSkill: { findMany: vi.fn(async () => []) },
    botSkillPin: { findMany: vi.fn(async () => []) },
    scratchpadItem: { findMany: vi.fn(async () => []), create: async ({data}:{data:object})=>({...data,id:"pad",createdAt:new Date(),updatedAt:new Date()}) },
    externalEffect: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "effect-1",
        ...data,
      })),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    routine: {
      // A routine thread is the routine's own conversation (isOwnedRoutineThread).
      findFirst: vi.fn(async () => (options.routine === undefined ? routineRow : options.routine)),
      findUnique: vi.fn(async () => (options.routine === undefined ? routineRow : options.routine)),
      updateMany: vi.fn(async () => ({ count: 1 })),
      count: vi.fn(async () => 0),
    },
    computerExecutionLease: {
      updateManyAndReturn: vi.fn(async () => [{ fence: 1 }]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $queryRaw: vi.fn(async () => [{ id: "row-1", scope: options.boat ? "isolated" : "dedicated", kind: options.boat ? "boat" : "desktop" }]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  });
  const finalizeRun = vi.fn(async () => ({
    continuationRunId: null,
    ...(options.taskReport ? { taskReport: options.taskReport } : {}),
  }));
  const enqueue = vi.fn(async () => undefined);
  const observe = vi.fn(async () => { throw new Error("capture interrupted"); });
  const act = vi.fn(async () => ({ completed: 1 }));
  const releaseScreen = vi.fn(async () => undefined);
  const send=vi.fn(async()=>undefined);
  const executor = createRunExecutor({
    notifications: {send},
    ...(options.discoverTools ? { connector: { discoverTools: options.discoverTools } } : {}),
    deploymentModelKey: "fixture-model-key",
    contextStrategy: "retrieval",
    prisma,
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox: {
      describe: () => ({ id: options.boat ? "boat" : "desktop", capabilities: { graphical: !!options.boat } }),
      observe, act, releaseScreen,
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
      notify: vi.fn(async () => undefined),
    },
    jobs: { enqueue, cancel: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun(run.id, "worker-1");
  expect(runtimeRun).toHaveBeenCalled();
  const toolNames = (offered?.tools ?? []).map((tool) => tool.name);
  return { send, observe, act, releaseScreen, offered: offered!, toolNames, results, enqueue, finalizeRun, prisma };
}

describe("routine runs in their own conversation", () => {
  it.each([[ROUTINE, "routine"], [MAIN, "webhook"]] as const)(
    "offers only temporary Boat screen controls for %o via %s", async (thread, trigger) => {
      const { toolNames, offered, prisma } = await turn(thread, {
        trigger, boat: true, routine: { ...routineRow, threadId: thread.id },
      });
      expect(toolNames).toEqual(expect.arrayContaining(["computer_observe", "computer_act"]));
      for (const name of ["request_takeover", "open_path", "launch_app"]) expect(toolNames).not.toContain(name);
      expect(offered.instructions).toContain("temporary Boat display");
      expect(prisma.routine.findFirst).toHaveBeenCalledWith({
        where: { id: routineRow.id, threadId: thread.id, botId: "bot-1", userId: "user-1", spaceId: "space-1" },
        select: { id: true },
      });
    },
  );

  it("acts on a private display and closes it after a successful scheduled run", async () => {
    const { act, releaseScreen, results } = await turn(ROUTINE, {
      trigger: "routine", boat: true,
      calls: [{ name: "computer_act", args: { actions: [{ kind: "click", x: 10, y: 20 }], observe: false } }],
    });
    const display = expect.objectContaining({ routineDesktopId: "routine:bot-1", botId: "bot-1" });
    expect(act, JSON.stringify(results)).toHaveBeenCalledWith(expect.anything(), expect.anything(), display);
    expect(releaseScreen).toHaveBeenCalledWith(expect.anything(), display);
  });

  it("releases the same fenced routine display after a failed capture", async () => {
    const { observe, releaseScreen, results } = await turn(ROUTINE, {
      trigger: "routine", boat: true, calls: [{ name: "computer_observe", args: {} }],
    });
    expect(observe, JSON.stringify(results)).toHaveBeenCalledWith(expect.objectContaining({ kind: "boat" }),
      expect.objectContaining({ routineDesktopId: "routine:bot-1", screenLeaseId: expect.stringMatching(/^run-1:/), botId: "bot-1" }));
    const [, display] = observe.mock.calls[0] as unknown as [unknown, { routineDesktopId: string }];
    expect(releaseScreen).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ routineDesktopId: display.routineDesktopId, signal: expect.any(AbortSignal) }));
  });

  it("denies screen actions for an unbound routine even when Boat supports vision", async () => {
    const { toolNames, results } = await turn(MAIN, {
      trigger: "routine", boat: true, routine: null, calls: [{ name: "computer_observe", args: {} }],
    });
    expect(toolNames).not.toContain("computer_act");
    expect(toolNames).not.toContain("computer_observe");
    expect(results[0]).toHaveProperty("error");
  });

  it("offers routine_report_failure to a routine run and ends it failed with the reason, keeping the reply", async () => {
    const reason = "The supplier site asked for a new login, so no price was checked.";
    const { toolNames, offered, results, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      clientNonce: "routine-timer:routine-1:2026-11-22T08:00:00.000Z",
      calls: [{ name: "routine_report_failure", args: { reason } }],
      reply: "I could not check the prices today.",
    });
    expect(toolNames).toContain("routine_report_failure");
    expect(offered.instructions).toContain("routine_report_failure");
    expect(results[0]).toEqual(expect.objectContaining({ ok: true }));
    expect(finalized(finalizeRun)).toEqual(
      expect.objectContaining({ outcome: "completed", reportedFailure: reason, quiet: false }),
    );
    expect((finalized(finalizeRun).blocks as unknown[]).length).toBeGreaterThan(0);
  });

  it("writes the failure notice itself for a dropped connection, so no tool or vendor name reaches the person", async () => {
    const { results, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      clientNonce: "routine-timer:routine-1:2026-11-22T08:00:00.000Z",
      calls: [
        {
          name: "routine_report_failure",
          args: { cause: "connection", service: "Google Calendar", reason: "Composio retired the shared connection" },
        },
      ],
      reply: "I could not read your calendar today.",
    });
    expect(results[0]).toEqual(expect.objectContaining({ ok: true }));
    expect(finalized(finalizeRun)).toEqual(
      expect.objectContaining({
        reportedFailure: "Google Calendar needs to be connected again. Open Integrations and reconnect it.",
      }),
    );
  });

  it("sends the model back to rewrite a reason that names servers or error codes", async () => {
    const { results, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      calls: [
        { name: "routine_report_failure", args: { reason: "SSH to nc-agents-01 timed out (code 124)." } },
      ],
    });
    expect(results[0]).toEqual(expect.objectContaining({ error: expect.stringContaining("not technical") }));
    expect(finalized(finalizeRun)).not.toHaveProperty("reportedFailure");
  });

  it("refuses an empty or over-long failure reason", async () => {
    const { results, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      calls: [
        { name: "routine_report_failure", args: { reason: "  " } },
        { name: "routine_report_failure", args: { reason: "x".repeat(501) } },
      ],
    });
    expect(results).toEqual([
      expect.objectContaining({ error: expect.any(String) }),
      expect.objectContaining({ error: expect.stringContaining("500") }),
    ]);
    expect(finalized(finalizeRun)).not.toHaveProperty("reportedFailure");
  });

  it("keeps routine_report_failure out of every other run and refuses it there", async () => {
    const { toolNames, offered, results } = await turn(MAIN, {
      routineId: null,
      calls: [{ name: "routine_report_failure", args: { reason: "Not a routine" } }],
    });
    expect(toolNames).not.toContain("routine_report_failure");
    expect(offered.instructions).not.toContain("routine_report_failure");
    expect(results[0]).toEqual(expect.objectContaining({ error: ROUTINE_FAILURE_SURFACE_ERROR }));
  });

  it.each(["immediate_risk","today","decision"])("routes a scheduled look with %s attention", async attention=>{
    const {send,finalizeRun,results}=await turn(MAIN,{
      trigger:"routine", routine:{...routineRow,threadId:MAIN.id,notify:true,createdByTokenId:null,createdByTokenName:PROACTIVE_LOOK_SOURCE},
      calls:[{name:"scratchpad_add",args:{title:"Decide on the invitation",attention}}],
      reply:"Eva has invited you to the meeting. Can you attend?",
    });
    expect(results[0]).toHaveProperty("item");
    const now=attention==="immediate_risk";
    expect(finalized(finalizeRun).proactiveNotice).toMatchObject({notice:now?"look:now:mico":"look:today:mico",interrupt:now});
    if(now) expect(send).toHaveBeenCalledWith(expect.objectContaining({lookRunId:"run-1",title:"Assistant"}),expect.anything());
    else expect(send).not.toHaveBeenCalled();
  });

  it.each(["jmail", "jchat", "gmail"] as const)(
    "only interrupts on a verified personal decision from Jarvis (%s)",
    async (source) => {
      const allowed = source !== "gmail";
      vi.mocked(reviewChanges).mockResolvedValueOnce({
        source, hasJarvisMessages: allowed, stillAuthorized: async () => true, prompt: "One desk remains. Can you confirm?",
      });
      const discoverTools = vi.fn(async () => []);
      const { offered, send, finalizeRun } = await turn(MAIN, {
        trigger: "routine", discoverTools,
        clientNonce: "look-event:routine-1:2026-11-22T08:00:00.000Z",
        routine: {
          ...routineRow, threadId: MAIN.id, notify: true,
          createdByTokenId: null, createdByTokenName: PROACTIVE_LOOK_SOURCE,
        },
        calls: [{ name: "scratchpad_add", args: { title: "Confirm desk", attention: "decision" } }],
        reply: "Ana has one desk left. Ask her to hold it while you confirm the terms.",
      });
      expect(discoverTools).not.toHaveBeenCalled();
      expect(offered.prompt.includes("Use attention decision")).toBe(allowed);
      for (const name of ["scratchpad_add", "scratchpad_update"]) {
        const schema = offered.tools?.find((tool) => tool.name === name)?.inputSchema;
        expect(JSON.stringify(schema)?.includes('"decision"')).toBe(allowed);
      }
      expect(finalized(finalizeRun).proactiveNotice).toMatchObject({
        interrupt: allowed, notice: `look:${allowed ? "now" : "today"}:${source}`,
      });
      if (allowed) {
        expect(send).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            lookRunId: "run-1", title: "Assistant", body: expect.stringContaining("Ana has one desk left"),
          }), expect.anything(),
        );
      } else expect(send).not.toHaveBeenCalled();
    },
  );

  it("retains periodic connector discovery when a pinned account accompanies Jarvis", async () => {
    const discoverTools = vi.fn(async () => []);
    await turn(MAIN, {
      trigger: "routine", discoverTools, jarvis: "mixed", reply: "NO_RESPONSE",
      routine: {
        ...routineRow, threadId: MAIN.id, notify: true,
        createdByTokenId: null, createdByTokenName: PROACTIVE_LOOK_SOURCE,
      },
    });
    expect(discoverTools).toHaveBeenCalledOnce();
  });

  it("does not discover other inboxes in a periodic Jarvis-only look", async () => {
    const discoverTools = vi.fn(async () => []);
    const { send } = await turn(MAIN, {
      trigger: "routine", discoverTools, jarvis: "only", reply: "NO_RESPONSE",
      routine: {
        ...routineRow, threadId: MAIN.id, notify: true,
        createdByTokenId: null, createdByTokenName: PROACTIVE_LOOK_SOURCE,
      },
    });
    expect(discoverTools).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("checks for new actionable information before interrupting on a proactive look", async () => {
    const { offered } = await turn(MAIN, {
      trigger: "routine",
      routine: {
        ...routineRow,
        threadId: MAIN.id,
        createdByTokenId: null,
        createdByTokenName: PROACTIVE_LOOK_SOURCE,
      },
    });
    expect(offered.prompt).toContain("already raised");
    expect(offered.prompt).toContain("lead with who did what");
  });

  it.each(["Sin novedades.", "NO CHANGES", "No hay novedades"])("keeps %s in chat without an alert", async reply => {
    const { send, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine", clientNonce: "routine-timer:routine-1:2026-11-22T08:00:00.000Z", reply,
    });
    expect(finalized(finalizeRun)).toMatchObject({ routineNotice: "none", quiet: false, blocks: [{ kind: "text", text: reply }] });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["routine-test:abc", "Sin novedades.", false],
    ["routine-timer:routine-1:2026-11-22T08:00:00.000Z", "ℹ️ Falló la conexión.", false],
    ["routine-timer:routine-1:2026-11-22T08:00:00.000Z", "ℹ️ ¿Lo autorizas?", false],
    ["routine-timer:routine-1:2026-11-22T08:00:00.000Z", "Sin novedades. Falló la conexión.", false],
    ["routine-timer:routine-1:2026-11-22T08:00:00.000Z", "Sin novedades. ¿Puedes aprobar el pago?", false],
    ["routine-timer:routine-1:2026-11-22T08:00:00.000Z", "Hay dos resultados nuevos.", true],
  ] as const)("delivers %s: %s", async (clientNonce, reply, silent) => {
    const { send } = await turn(ROUTINE, { trigger: "routine", clientNonce, reply });
    expect(send).toHaveBeenCalledOnce();
    expect(Boolean((send.mock.calls[0] as unknown as [{ silent?: boolean }])[0].silent)).toBe(silent);
  });

  it("finishes a scheduled run with nothing new as a quiet run", async () => {
    const { offered, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      clientNonce: "routine-timer:routine-1:2026-11-22T08:00:00.000Z",
      reply: "NO_RESPONSE",
    });
    expect(offered.instructions).toContain(ROUTINE_SILENT_REPLY_GUIDANCE.slice(0, 60));
    expect(offered.prompt).toContain("Group related changes");
    expect(offered.prompt).not.toContain("already raised");
    expect(finalized(finalizeRun)).toEqual(
      expect.objectContaining({ outcome: "completed", blocks: [], quiet: true }),
    );
  });

  it.each([
    ["a Test or Run", "routine-test:abc"],
    ["a mention in chat", "routine-test:routine-mention:n1:routine-1"],
  ])("never lets %s end quiet", async (_label, clientNonce) => {
    const { offered, finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      clientNonce,
      reply: "NO_RESPONSE",
    });
    expect(offered.instructions).not.toContain(ROUTINE_SILENT_REPLY_GUIDANCE.slice(0, 60));
    expect(offered.prompt).not.toContain("phone preview");
    expect(finalized(finalizeRun)).toEqual(expect.objectContaining({ quiet: false }));
    expect((finalized(finalizeRun).blocks as unknown[]).length).toBeGreaterThan(0);
  });

  it("lets a local script run stay quiet", async () => {
    const { finalizeRun } = await turn(ROUTINE, {
      trigger: "routine",
      clientNonce: "routine-test:local:n2",
      reply: "NO_RESPONSE",
    });
    expect(finalized(finalizeRun)).toEqual(expect.objectContaining({ quiet: true }));
  });

  it("lets a run pause its own routine, records which run did, and never ends that run quiet", async () => {
    const { results, finalizeRun, prisma } = await turn(ROUTINE, {
      trigger: "routine",
      routine: routineRow,
      calls: [{ name: "schedule_update", args: { routineId: "routine-1", active: false } }],
      reply: "NO_RESPONSE",
    });
    expect(results[0]).toEqual(
      expect.objectContaining({ ok: true, active: false, pausedByThisRun: true }),
    );
    expect(prisma.routine.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          active: false,
          pausedByRunId: "run-1",
          pausedByRunAt: new Date("2026-11-22T08:00:00.000Z"),
        }),
      }),
    );
    expect(finalized(finalizeRun)).toEqual(expect.objectContaining({ quiet: false }));
  });

  it("allows a scheduled run to only pause its own routine with schedule_update", async () => {
    const { results, prisma } = await turn(ROUTINE, {
      trigger: "routine",
      routine: routineRow,
      calls: [
        { name: "schedule_update", args: { routineId: "routine-2", active: false } },
        { name: "schedule_update", args: { routineId: "routine-1", prompt: "Do something else" } },
        { name: "schedule_update", args: { routineId: "routine-1", active: true } },
      ],
    });
    expect(results).toEqual([
      expect.objectContaining({ error: ROUTINE_RUN_SCHEDULE_UPDATE_ERROR }),
      expect.objectContaining({ error: ROUTINE_RUN_SCHEDULE_UPDATE_ERROR }),
      expect.objectContaining({ error: ROUTINE_RUN_SCHEDULE_UPDATE_ERROR }),
    ]);
    expect(prisma.routine.updateMany).not.toHaveBeenCalled();
  });

  it("tells a scheduled run which routine it belongs to", async () => {
    const { offered } = await turn(ROUTINE, { trigger: "routine", routine: routineRow });
    expect(offered.prompt).toContain('routine "Price watch" (routineId routine-1)');
  });
});
