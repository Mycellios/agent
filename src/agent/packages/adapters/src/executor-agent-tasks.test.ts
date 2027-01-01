import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { runContinueJob } from "@mycellios/adapter-kit";
import {
  AGENT_TASK_SURFACE_ERROR,
  AGENT_TASK_WAIT_REFUSAL,
  EVENT_WAIT_GUIDANCE,
  HISTORY_ACROSS_GUIDANCE,
  HISTORY_CONVERSATION_NOT_AVAILABLE_ERROR,
  openLoopsInstruction,
  PIN_MESSAGE_GUIDANCE,
} from "@mycellios/core";
import type { AppendEventInput, Prisma } from "@mycellios/db";
import { appendEventInTransaction } from "@mycellios/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { createRunExecutor } from "./executor.js";
import { AGENT_TASK_GUIDANCE, TASK_CONVERSATION_INSTRUCTIONS } from "./mico-behavior.js";
import { WarmTurnContext } from "./warm-turn-context.js";

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
}));

type ThreadShape = {
  id: string;
  botId: string | null;
  taskBotId: string | null;
  startedBy: string | null;
  projectKey: string | null;
  taskKey: string | null;
  /** The chat's owner (the run's user unless a test says otherwise) and its kind. */
  userId?: string;
  groupId?: string | null;
  memberUserId?: string | null;
  archivedAt?: Date | null;
  deleteAfter?: Date | null;
};

const MAIN: ThreadShape = { id: "main", botId: "bot-1", taskBotId: null, startedBy: null, projectKey: null, taskKey: null };
const AGENT_TASK: ThreadShape = {
  id: "task-thread",
  botId: null,
  taskBotId: "bot-1",
  startedBy: "agent",
  projectKey: "mico:bot-1",
  taskKey: "mico-task:bot-1:agent:key",
};

/** One turn with a fake runtime that may call tools; returns what the runtime was offered. */
async function turn(
  thread: ThreadShape,
  options: {
    trigger?: string;
    defaultContinuation?: boolean;
    botContinuation?: boolean;
    fromPeer?: "request" | "question" | "fyi" | "status";
    calls?: Array<{ name: string; args: Record<string, unknown> }>;
    taskReport?: { runId: string; threadId: string; seq: number };
    /** Rows the wait list reads. */
    waits?: unknown[];
    /** Shared between turns to see what the previous turn left warm. */
    warmTurnContext?: WarmTurnContext;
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
    routineId: options.trigger === "routine" ? "routine-1" : null,
    trigger: options.trigger ?? "user",
    sourceMessageId: "source-1",
    clientNonce: null,
    leaseFence: 0,
  };
  const results: unknown[] = [];
  let offered: AgentRunRequest | undefined;
  const runtimeRun = vi.fn(async function* (request: AgentRunRequest) {
    offered = request;
    for (const [index, call] of (options.calls ?? []).entries())
      results.push(await request.executeTool!(call.name, call.args, `call-${index}`).catch((error: unknown) => ({ thrown: String(error) })));
    yield { type: "text" as const, text: "Done." };
    yield { type: "done" as const, text: "Done." };
  });
  const savedEvents: AppendEventInput[] = [];
  // Models this fixture does not describe read as empty (approval rules, preferences, ...).
  const empty = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, count: async () => 0 };
  const withEmptyModels = <T extends object>(models: T): T =>
    new Proxy(models, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key.startsWith("$") || key === "then"
          ? Reflect.get(target, key)
          : empty,
    });
  const prisma = withEmptyModels({
    user: { findUniqueOrThrow: async () => ({ micoDefaults: {}, autoContinue: options.defaultContinuation ?? true }), findUnique: vi.fn(async () => null) },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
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
        name: "Assistant",
        title: "Assistant",
        description: "Test assistant",
        micoPreferences: {},
        autoContinue: options.botContinuation ?? null,
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        computerId: "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: { id: "computer-1", scope: "dedicated" },
      })),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => ({ taskConcurrency: 4, agentEngine: "pi" })),
    },
    attempt: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "attempt-1" })),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: savedEvents.length + 1 })),
      findUniqueOrThrow: vi.fn(async () => ({
        groupId: null,
        ...thread,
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
      create: vi.fn(async ({ data }: { data: unknown }) => ({ ...(data as object), id: "message-1" })),
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => options.fromPeer ? {
        id: run.sourceMessageId, role: "system", blocks: [{
          kind: "bot_message_received", fromBotId: "bot-2", fromBotName: "Teammate", text: "Send the findings",
          intent: options.fromPeer, returnToMessageId: "outbound",
        }],
      } : null),
      findFirst: vi.fn(async () => null),
    },
    task: {
      findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Do the work" })),
      findMany: vi.fn(async () => options.waits ?? []),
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
    routine: {
      count: vi.fn(async () => 0),
      findUnique: vi.fn(async () => ({
        spaceId: run.spaceId, userId: run.userId, botId: run.botId,
        createdByTokenName: null, createdByTokenId: null,
      })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => [{ id: "routine-1", name: "Nightly report" }]),
    },
    computerExecutionLease: {
      updateManyAndReturn: vi.fn(async () => [{ fence: 1 }]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    // A conversation outside this Mico's fence ("someone-elses") matches no rows.
    $queryRaw: vi.fn(async (_strings: unknown, ...values: unknown[]) =>
      values.includes("someone-elses") ? [] : [{ id: "row-1", scope: "dedicated" }],
    ),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  });
  const finalizeRun = vi.fn(async () => ({
    continuationRunId: null,
    ...(options.taskReport ? { taskReport: options.taskReport } : {}),
  }));
  const enqueue = vi.fn(async () => undefined);
  const executor = createRunExecutor({
    deploymentModelKey: "fixture-model-key",
    contextStrategy: "retrieval",
    prisma,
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
    ...(options.warmTurnContext ? { warmTurnContext: options.warmTurnContext } : {}),
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun(run.id, "worker-1");
  expect(runtimeRun).toHaveBeenCalled();
  const toolNames = (offered?.tools ?? []).map((tool) => tool.name);
  return { offered: offered!, toolNames, results, enqueue, finalizeRun, prisma };
}

describe("warm turn shape", () => {
  it("logs whether a turn's tools and stable instructions match the conversation's previous turn", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    try {
      const warmTurnContext = new WarmTurnContext();
      const first = await turn(MAIN, { warmTurnContext });
      const second = await turn(MAIN, { warmTurnContext });
      // Built for each turn: the second turn gets its own tool objects, equal to the first's.
      expect(second.toolNames).toEqual(first.toolNames);
      expect(second.offered.tools).not.toBe(first.offered.tools);
      const prepared = sink.events.filter((event) => event.message === "run.prepared");
      expect(prepared.map((event) => [event["run.warm_tools"], event["run.warm_instructions"]]))
        .toEqual([["cold", "cold"], ["same", "same"]]);
      // A different conversation starts cold.
      await turn(AGENT_TASK, { warmTurnContext });
      expect(sink.events.filter((event) => event.message === "run.prepared").at(-1)?.["run.warm_tools"]).toBe("cold");
    } finally {
      installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
    }
  });
});

describe("tasks a Mico opens itself", () => {
  it("dispatches the owner's opt-out while preserving a Mico's explicit choice", async () => {
    const account = await turn(MAIN, { defaultContinuation: false });
    expect(account.offered.autoContinue).toBe(false);
    const individual = await turn(MAIN, { defaultContinuation: false, botContinuation: true });
    expect(individual.offered.autoContinue).not.toBe(false);
    const disabled = await turn(MAIN, { defaultContinuation: true, botContinuation: false });
    expect(disabled.offered.autoContinue).toBe(false);
  });
  it("offers start_task, message_task and close_task with their guidance in the Mico's main chat", async () => {
    const { toolNames, offered } = await turn(MAIN);
    expect(toolNames).toEqual(expect.arrayContaining(["start_task", "message_task", "close_task"]));
    expect(offered.instructions).toContain(AGENT_TASK_GUIDANCE);
    expect(offered.finishCheck).toBe("interactive");
    expect(offered.instructions).not.toContain(TASK_CONVERSATION_INSTRUCTIONS);
  });

  it.each(["request", "question", "fyi", "status"] as const)(
    "only checks bare acknowledgements for a teammate's actual request (%s)", async fromPeer => {
      const { offered } = await turn(MAIN, { trigger: "bot_message", fromPeer });
      expect(offered.finishCheck).toBe(fromPeer === "request" ? "peer-request" : undefined);
    },
  );

  it("keeps task tools and waits out of a conversation the Mico opened and refuses them clearly", async () => {
    const { toolNames, offered, results } = await turn(AGENT_TASK, {
      trigger: "agent_task",
      calls: [
        { name: "start_task", args: { title: "Nested", brief: "Do more" } },
        { name: "close_task", args: { taskId: "task-thread" } },
        { name: "await_event", args: { note: "later", resume_at: "2099-01-01T00:00:00Z" } },
      ],
    });
    expect(toolNames).not.toContain("start_task");
    expect(toolNames).not.toContain("message_task");
    expect(toolNames).not.toContain("close_task");
    expect(toolNames).not.toContain("await_event");
    expect(offered.instructions).toContain(TASK_CONVERSATION_INSTRUCTIONS);
    expect(offered.finishCheck).toBe("task");
    expect(offered.instructions).not.toContain(AGENT_TASK_GUIDANCE);
    expect(results).toEqual([
      expect.objectContaining({ error: AGENT_TASK_SURFACE_ERROR }),
      expect.objectContaining({ error: AGENT_TASK_SURFACE_ERROR }),
      expect.objectContaining({ error: AGENT_TASK_WAIT_REFUSAL }),
    ]);
  });

  it("gives every side conversation the shared-files rules", async () => {
    const person = { ...AGENT_TASK, id: "person-thread", startedBy: "user", taskKey: "mico-task:bot-1:person" };
    const { toolNames, offered } = await turn(person);
    expect(toolNames).not.toContain("start_task");
    expect(toolNames).toContain("await_event");
    expect(offered.instructions).toContain("read a file again right before you change it");
  });

  it("refuses to read a conversation outside this Mico's own by taskId", async () => {
    const { results } = await turn(MAIN, { calls: [{ name: "read_history", args: { taskId: "someone-elses" } }] });
    expect(results[0]).toEqual(expect.objectContaining({ error: HISTORY_CONVERSATION_NOT_AVAILABLE_ERROR }));
  });

  it("reaches across the Mico's conversations and offers pins from its main chat and ordinary side conversations", async () => {
    const person = { ...AGENT_TASK, id: "person-thread", startedBy: "user", taskKey: "mico-task:bot-1:person" };
    for (const thread of [MAIN, AGENT_TASK, person]) {
      const { toolNames, offered } = await turn(thread, thread === AGENT_TASK ? { trigger: "agent_task" } : {});
      expect(toolNames).toEqual(expect.arrayContaining(["search_history", "read_history", "pin_message"]));
      expect(offered.instructions).toContain(HISTORY_ACROSS_GUIDANCE);
      expect(offered.instructions).toContain(PIN_MESSAGE_GUIDANCE);
    }
  });

  it("starts the report turn a finished task turn queued in the main chat", async () => {
    const { enqueue } = await turn(AGENT_TASK, {
      trigger: "agent_task",
      taskReport: { runId: "report-run", threadId: "main", seq: 4 },
    });
    expect(enqueue).toHaveBeenCalledWith(runContinueJob("report-run"));
  });

  it("offers list_waits and close_wait with the long-job guidance wherever await_event is offered", async () => {
    const person = { ...AGENT_TASK, id: "person-thread", startedBy: "user", taskKey: "mico-task:bot-1:person" };
    for (const thread of [MAIN, person]) {
      const { toolNames, offered } = await turn(thread);
      expect(offered.finishCheck).toBe(thread === MAIN ? "interactive" : "task");
      expect(toolNames).toEqual(expect.arrayContaining(["await_event", "list_waits", "close_wait"]));
      expect(offered.instructions).toContain(EVENT_WAIT_GUIDANCE);
    }
    const { toolNames, offered, results } = await turn(AGENT_TASK, {
      trigger: "agent_task",
      calls: [{ name: "list_waits", args: {} }, { name: "close_wait", args: { wait_id: "wait-1" } }],
    });
    expect(toolNames).not.toContain("list_waits");
    expect(toolNames).not.toContain("close_wait");
    expect(offered.instructions).not.toContain(EVENT_WAIT_GUIDANCE);
    expect(results).toEqual([
      expect.objectContaining({ error: AGENT_TASK_WAIT_REFUSAL }),
      expect.objectContaining({ error: AGENT_TASK_WAIT_REFUSAL }),
    ]);
  });

  it("lists the Mico's own waits across its conversations from the main chat, without the parked request text", async () => {
    const plan = { version: 1, kind: "event-wait", openedAt: "2026-11-22T10:00:00.000Z", expiresAt: "2026-11-23T10:00:00.000Z", routineId: "routine-1" };
    const row = (id: string, threadId: string, botId: string | null) => ({
      id, threadId, prompt: `Note for ${id}`, workPlan: plan, delegationState: "waiting_event", paused: false, returnedToParentAt: null,
      workParent: { prompt: "Summarise the report", delegationState: "waiting", paused: false },
      thread: { title: threadId === "main" ? null : "Report", botId, archivedAt: null },
    });
    const main = await turn(MAIN, { calls: [{ name: "list_waits", args: {} }], waits: [row("wait-main", "main", "bot-1"), row("wait-side", "side", null)] });
    const where = (call: unknown) => (call as [{ where: Record<string, unknown> }])[0].where;
    const reads = (main.prisma.task.findMany as ReturnType<typeof vi.fn>).mock.calls.map(where)
      .filter(filter => filter.delegationKey);
    expect(reads).toEqual([expect.objectContaining({ spaceId: "space-1", userId: "user-1", botId: "bot-1", delegationKey: { startsWith: "event-wait:" } })]);
    expect(reads[0]).not.toHaveProperty("threadId");
    expect(main.results[0]).toEqual(expect.objectContaining({ waits: [
      expect.objectContaining({ waitId: "wait-main", status: "waiting", note: "Note for wait-main", conversation: { current: true },
        waitsFor: { routineId: "routine-1", routineName: "Nightly report" } }),
      expect.objectContaining({ waitId: "wait-side", conversation: { taskId: "side", title: "Report" } }),
    ] }));
    expect(JSON.stringify(main.results[0])).not.toContain("Summarise the report");
  });
});

describe("the standing rule to write open loops down (phase 5)", () => {
  const RULE = openLoopsInstruction({ switchOn: true, ownerPrivate: true, scratchpadAddOffered: true });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is given in the owner's own private chats with the Mico while the switch is on", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    const person = { ...AGENT_TASK, id: "person-thread", startedBy: "user", taskKey: "mico-task:bot-1:person" };
    for (const thread of [MAIN, person]) {
      const { toolNames, offered } = await turn({ ...thread, userId: "user-1" });
      expect(toolNames).toContain("scratchpad_add");
      expect(offered.instructions).toContain(RULE);
    }
  });

  it("is given by default, with the switch unset", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", undefined);
    const { offered } = await turn({ ...MAIN, userId: "user-1" });
    expect(offered.instructions).toContain(RULE);
  });

  it("is absent with the switch turned off, leaving the instructions exactly as before", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
    const off = await turn({ ...MAIN, userId: "user-1" });
    expect(off.offered.instructions).not.toContain("Open loops:");
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "0");
    const disabled = await turn({ ...MAIN, userId: "user-1" });
    expect(disabled.offered.instructions).toBe(off.offered.instructions);
  });

  it("is never given in a chat that is not the owner's own private chat", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    // Another person's chat and a Space member's conversation (a group or an outside chat is left out
    // by the same field checks; their turns need fixtures of their own).
    for (const thread of [
      { ...MAIN, userId: "someone-else" },
      { ...AGENT_TASK, id: "member-thread", startedBy: "user", taskKey: "mico-task:bot-1:member", userId: "user-1", memberUserId: "member-1" },
    ]) {
      const { offered } = await turn(thread);
      expect(offered.instructions).not.toContain("Open loops:");
    }
  });

  it("is given only in a turn the owner started themselves, never in an unattended or introduction turn", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    for (const trigger of ["webhook", "routine", "created"]) {
      const { offered } = await turn({ ...MAIN, userId: "user-1" }, { trigger });
      expect(offered.instructions, trigger).not.toContain("Open loops:");
    }
  });

  it("is never given in an archived conversation or one waiting to be deleted", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    for (const thread of [
      { ...MAIN, userId: "user-1", archivedAt: new Date("2026-12-01T00:00:00Z") },
      { ...MAIN, userId: "user-1", deleteAfter: new Date("2026-12-30T00:00:00Z") },
    ]) {
      const { offered } = await turn(thread);
      expect(offered.instructions).not.toContain("Open loops:");
    }
  });
});
