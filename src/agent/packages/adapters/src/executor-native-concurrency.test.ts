import type { AgentRunRequest } from "@mycellios/adapter-kit";
import type { AppendEventInput, Prisma } from "@mycellios/db";
import { appendEventInTransaction } from "@mycellios/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import { DEMO_VIDEO_APP_ID, resolveAppLaunchOffer } from "./app-launch-offers.js";
import * as botMessages from "./bot-messages.js";
import { createRunExecutor } from "./executor.js";

// Lease rules of native turns (specs/native-engines/spec.md phase 4): with native concurrency
// on, a native side conversation reserves the Mico's computer only before a computer, file or
// command tool, as private Pi tasks do; everything else still reserves it before the turn.
vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
}));

afterEach(() => vi.unstubAllEnvs());

type ThreadShape = { id: string; botId: string | null; taskBotId: string | null; startedBy: string | null; projectKey: string | null; taskKey: string | null; groupId?: string; externalConversationId?: string };
const MAIN: ThreadShape = { id: "main", botId: "bot-1", taskBotId: null, startedBy: null, projectKey: null, taskKey: null };
const SIDE: ThreadShape = { id: "side", botId: null, taskBotId: "bot-1", startedBy: "user", projectKey: "mico:bot-1", taskKey: "mico-task:bot-1:side" };
const GROUP: ThreadShape = { id: "group-thread", botId: null, taskBotId: null, startedBy: null, projectKey: null, taskKey: null, groupId: "group-1" };
const EXTERNAL: ThreadShape = { id: "external-thread", botId: null, taskBotId: null, startedBy: null, projectKey: null, taskKey: null, externalConversationId: "external-1" };

/** One native turn; returns whether the computer lease was taken before the engine started. */
async function turn(thread: ThreadShape, engine: string, options: {
  flag?: string;
  busy?: boolean;
  ask?: boolean;
  overlapWrite?: boolean;
  tool?: string;
  command?: string;
  nextCommand?: string;
  windowsPatch?: boolean;
  nextTool?: "message_bot" | "generate_image";
  busyAfterRelease?: boolean;
  takeover?: "tool" | "event";
  animationCard?: "approved" | "stale";
  taskReturn?: boolean;
  projectPath?: string;
  /** Another run holds this Mico's computer, in that conversation and state. */
  holder?: { threadId: string; status: string; approved?: boolean };
  trigger?: string;
} = {}) {
  vi.stubEnv("MYCELLIOS_NATIVE_CONCURRENCY", options.flag ?? "");
  if (options.nextTool) vi.stubEnv("MEDIA_GENERATION_PROVIDER", "native");
  const animationHostId = "a".repeat(64);
  const appLaunch = options.animationCard && {
    ...resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, {}, {
      id: options.animationCard === "approved" ? animationHostId : "b".repeat(64),
    })!,
    approved: {
      maximumMicrounits: 0,
      values: { topic: "A lighthouse", style: "Noir", seconds: 30, format: "9:16", voice: "Grave", music: false },
    },
  };
  const run = {
    id: "run-1", botId: "bot-1", threadId: thread.id, taskId: "task-1", spaceId: "space-1", userId: "user-1",
    status: "queued", trigger: options.trigger ?? (options.taskReturn ? "task_return" : "user"), sourceMessageId: "source-1", clientNonce: null, leaseFence: 0,
  };
  if (options.holder) Object.assign(run, { thread: { ...thread, memberUserId: null } });
  let fence = 0;
  const leaseTaken = vi.fn(async () => [{ fence: ++fence }]);
  const executions: string[] = [];
  let nextResult: unknown;
  let sideResult: unknown;
  let writeStarted = false;
  let unblockWrite!: () => void;
  const writeGate = new Promise<void>(resolve => { unblockWrite = resolve; });
  const release = vi.fn(async () => ({ count: 1 }));
  let releasedDuringTurn = 0;
  let leasedBeforeTurn: number | undefined;
  let toolResult: unknown;
  let offered: AgentRunRequest | undefined;
  const runtimeRun = vi.fn(async function* (request: AgentRunRequest) {
    offered = request;
    leasedBeforeTurn = leaseTaken.mock.calls.length;
    let writing;
    if (options.overlapWrite) {
      writing = request.executeTool!("write_file", { path: "notes.txt", content: "test" }, "write");
      await vi.waitFor(() => expect(writeStarted).toBe(true));
    }
    if (options.tool)
      toolResult = await request.executeTool!(options.tool, options.command ? { command: options.command } : { path: "notes.txt" }, "call-0").catch((error: unknown) => ({ thrown: String(error) }));
    if (options.ask) {
      // Pi reports completion before yielding the ask event and persisting the pause.
      await request.onToolCompleted?.({ name: "ask_user", executionId: "ask", durationMs: 1, paused: true });
      sideResult = (await turn(SIDE, "pi", {
        tool: "shell", command: "pwd", busy: release.mock.calls.length === 0,
      })).toolResult;
      releasedDuringTurn = release.mock.calls.length;
      unblockWrite();
      await writing;
      yield { type: "ask" as const, text: "Which file?", executionId: "ask" };
      return;
    }
    releasedDuringTurn = release.mock.calls.length;
    if (options.nextTool)
      nextResult = await request.executeTool!(options.nextTool, options.nextTool === "message_bot"
        ? { bot_id: "bot-2", message: "Notes", paths: ["notes.txt"] }
        : { prompt: "Draw a tree" }, "call-1");
    if (options.animationCard)
      nextResult = await request.executeTool!("render_animation", { scenes: [{ title: "A lighthouse", narration: "The light turns on." }] }, "call-1");
    if (options.windowsPatch)
      nextResult = await request.executeTool!("apply_project_patch", {
        cwd: "C:/repo", patch: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n",
      }, "call-1").catch((error: unknown) => ({ thrown: String(error) }));
    if (options.nextCommand)
      nextResult = await request.executeTool!("shell", { command: options.nextCommand }, "call-1");
    if (options.takeover) {
      const reason = "Sign in on the screen.";
      if (options.takeover === "tool")
        nextResult = await request.executeTool!("request_takeover", { reason }, "takeover");
      if (options.takeover === "event" || (nextResult as { ok?: boolean })?.ok) {
        yield { type: "takeover" as const, reason, executionId: "takeover" };
        return;
      }
    }
    yield { type: "text" as const, text: "Done." };
    yield { type: "done" as const, text: "Done." };
  });
  const savedEvents: AppendEventInput[] = [];
  const empty = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, count: async () => 0 };
  const withEmptyModels = <T extends object>(models: T): T =>
    new Proxy(models, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key.startsWith("$") || key === "then" ? Reflect.get(target, key) : empty,
    });
  const bot = {
    id: run.botId, name: "Assistant", title: "Assistant", description: "Test assistant", agentEngine: engine, nativeConfig: null,
    modelProvider: null, modelId: null, thinkingLevel: null, computerId: "computer-1", computerSwitching: false, memoryScope: null,
    userId: options.animationCard ? run.userId : undefined,
    computer: { id: "computer-1", kind: "desktop", scope: "dedicated", providerRef: "desktop-1", homeKey: "home-1" },
  };
  const createEffect = vi.fn(async ({ data }: { data: object }) => ({ ...data, id: "effect-1" }));
  const findArtifact = vi.fn(async () => null);
  const prisma = withEmptyModels({
    artifact: { ...empty, findUnique: findArtifact },
    user: { findUniqueOrThrow: async () => ({ micoDefaults: {} }), findUnique: vi.fn(async () => null) },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => options.holder?.status === "waiting_takeover"
        ? [{ id: "run-other", botId: run.botId, threadId: options.holder.threadId }] : []),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(run, data); return { count: 1 }; }),
    },
    userActionAutoReviewPreference: { findUnique: async () => ({ enabled: false, skipApprovals: true }) },
    externalEffect: {
      ...empty,
      findMany: async ({ where }: { where?: { status?: unknown } } = {}) =>
        options.holder?.approved && where?.status === "approved"
          ? [{ runId: run.id, kind: "shell", request: {}, idempotencyKey: "approved-1" }] : [],
      create: createEffect,
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
    chatGroup: {
      findMany: vi.fn(async () => []),
      // A group with one folder shared on this PC.
      findFirst: vi.fn(async () => ({ folders: [{ folderId: "folder-1", name: "Docs", label: "docs" }] })),
      findUnique: vi.fn(async () => ({ name: "Team", purpose: null, leadBotId: null, members: [] })),
    },
    bot: {
      findUniqueOrThrow: vi.fn(async () => bot),
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => ({ taskConcurrency: 4, agentEngine: engine, thread: { id: MAIN.id } })),
    },
    attempt: { create: vi.fn(async () => ({ id: "attempt-1" })), update: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
    thread: {
      update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: savedEvents.length + 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ groupId: null, externalConversationId: null, ...thread, historyCompactionSummary: null,
        historyCompactedUpToSeq: null, nextMessageSeq: 3, contextStartSeq: 0 })),
      // The side conversation belongs to this Mico; nothing else matches.
      findFirst: vi.fn(async ({ where }: { where: { id?: string; taskBotId?: string } }) =>
        where?.taskBotId === "bot-1" && where.id === SIDE.id && thread.id === SIDE.id ? { id: SIDE.id } : null),
    },
    event: { create: vi.fn(async ({ data }: { data: AppendEventInput }) => { savedEvents.push(data); return { ...data, seq: savedEvents.length }; }) },
    message: {
      create: vi.fn(async ({ data }: { data: unknown }) => ({ ...(data as object), id: "message-1" })),
      findMany: vi.fn(async ({ where } = {} as { where?: { blocks?: unknown } }) =>
        appLaunch && where?.blocks ? [{ blocks: [{ kind: "ask", text: "Make a video?", status: "answered", appLaunch }] }] : []),
      findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null),
    },
    task: { findUniqueOrThrow: vi.fn(async () => ({ id: run.taskId, prompt: "Do the work" })), findMany: vi.fn(async () => []) },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    deploymentSettings: { findUnique: vi.fn(async () => ({ defaultModelProvider: "openrouter", defaultModelId: "fixture-model" })) },
    computerExecutionLease: {
      findFirst: async () => options.holder ? { runId: "run-other" } : null,
      updateManyAndReturn: leaseTaken, updateMany: release,
    },
    // Another run of this Mico holds the computer: its SKIP LOCKED lease reads return nothing.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) =>
      (options.busy || (options.busyAfterRelease && release.mock.calls.length)) && strings.join("?").includes("SKIP LOCKED") ? [] : [{ id: "row-1", scope: "dedicated" }]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  });
  const readFile = vi.fn(async () => ({ content: Buffer.from("fixture notes") }));
  const renderAnimation = vi.fn();
  const finalizeRun = vi.fn(async () => ({ continuationRunId: null }));
  const pauseRunForTakeover = vi.fn(async () => ({ continuationRunId: null }));
  const environment = vi.fn(async (_computer: unknown, _context: { groupFolders?: unknown }) => ({
        platform: options.windowsPatch ? "win32" : "linux", shell: "/bin/bash", home: options.windowsPatch ? "C:/Users/test" : "/home/test", durableCommands: true,
        projectPath: options.projectPath,
        ...(options.animationCard ? { animationVideo: 1, animationHostId } : {}),
  }));
  const executor = createRunExecutor({
    artifacts: options.nextTool || options.animationCard ? {} : undefined,
    deploymentModelKey: "fixture-model-key",
    contextStrategy: "retrieval",
    prisma,
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox: {
      describe: () => ({ capabilities: { graphical: false } }),
      environment,
      async *execute(_computer: unknown, _input: unknown, context: { screenLeaseId: string }) {
        executions.push(context.screenLeaseId);
        yield { type: "exit", code: 0 };
      },
      writeFile: vi.fn(async () => { writeStarted = true; if (options.overlapWrite) await writeGate; }),
      readFile,
      renderAnimation,
      async *exportWorkspace() { yield* []; },
    },
    home: { commit: vi.fn(async () => "fixture-revision") },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: { resolve: async () => null },
    events: {
      append: vi.fn(async (event: AppendEventInput) => appendEventInTransaction(prisma as unknown as Prisma.TransactionClient, event)),
      finalizeRun,
      pauseRunForTakeover,
      pauseRunForInput: vi.fn(async () => ({ continuationRunId: null })),
      notify: vi.fn(async () => undefined),
    },
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun(run.id, "worker-1");
  return { environment, run, savedEvents, finalizeRun, pauseRunForTakeover, createEffect, readFile, findArtifact, renderAnimation, runtimeRun, leasedBeforeTurn, leaseTaken, toolResult, offered, releasedDuringTurn, release, executions, nextResult, sideResult };
}

describe("computer lease of native turns", () => {
  const inspection = "ls -d . *[Aa]pp* ~/one/docs ~/two/docs; grep -i 'A\\|B' notes.txt | tail -20 |cut -c1-100; test ! -f ~/one/notes || grep -i '^word .*end' ~/one/notes";

  it.each(["tool", "event"] as const)("keeps the Pi main turn alive when takeover via %s finds the desktop busy after pwd", async takeover => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", takeover, busyAfterRelease: true });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.executions).toHaveLength(1);
    if (takeover === "tool") expect(result.nextResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.finalizeRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      outcome: "completed",
      ...(takeover === "event" ? { blocks: expect.arrayContaining([
        expect.objectContaining({ kind: "text", text: expect.stringContaining("retry after that task releases it") }),
      ]) } : {}),
    }));
    expect(result.pauseRunForTakeover).not.toHaveBeenCalled();
    expect(result.savedEvents).not.toContainEqual(expect.objectContaining({
      type: "thread.message.created",
      payload: expect.objectContaining({ blocks: expect.arrayContaining([expect.objectContaining({ kind: "computer" })]) }),
    }));
  });

  it.each(["tool", "event"] as const)("reacquires the desktop for takeover via %s after pwd", async takeover => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", takeover });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.executions).toHaveLength(1);
    expect(result.leaseTaken).toHaveBeenCalledTimes(2);
    if (takeover === "tool") expect(result.nextResult).toMatchObject({ ok: true });
    expect(result.release).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ fence: 2 }),
    }));
    expect(result.pauseRunForTakeover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      reason: "Sign in on the screen.",
    }));
    expect(result.savedEvents).toContainEqual(expect.objectContaining({
      type: "thread.message.created",
      payload: expect.objectContaining({ blocks: expect.arrayContaining([
        expect.objectContaining({ kind: "computer", text: "Sign in on the screen." }),
      ]) }),
    }));
    expect(result.finalizeRun).not.toHaveBeenCalled();
  });

  it.each(["message_bot", "generate_image"] as const)("reports contention before %s uses the released desktop", async (nextTool) => {
    const send = vi.spyOn(botMessages, "messageBot");
    try {
      const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", nextTool, busyAfterRelease: true });
      expect(result.releasedDuringTurn).toBe(1);
      expect(result.executions).toHaveLength(1);
      expect(result.readFile).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(result.createEffect).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ kind: "media_generation_job" }),
      }));
      expect(result.nextResult).toMatchObject({ code: "COMPUTER_BUSY" });
    } finally {
      send.mockRestore();
    }
  });

  it("runs a Windows patch once with a fresh lease when the desktop is available", async () => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", windowsPatch: true });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.nextResult).toMatchObject({ code: 0 });
    expect(result.executions).toHaveLength(2);
    expect(result.executions[1]).not.toBe(result.executions[0]);
  });

  it("rejects a Windows patch before publishing a command or recording an effect when busy", async () => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", windowsPatch: true, busyAfterRelease: true });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.nextResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.executions).toHaveLength(1);
    const commands = result.savedEvents.filter(event => event.type === "computer.command");
    expect(commands.length).toBeGreaterThan(0);
    for (const event of commands) expect(event.payload).toMatchObject({ executionId: "call-0" });
    expect(result.createEffect).toHaveBeenCalledTimes(1);
  });

  it("reports contention before dispatching an approved animation", async () => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", animationCard: "approved", busyAfterRelease: true });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.findArtifact).toHaveBeenCalledTimes(1);
    expect(result.renderAnimation).not.toHaveBeenCalled();
    expect(result.nextResult).toMatchObject({ code: "COMPUTER_BUSY", error: expect.stringContaining("No computer action was executed") });
  });

  it("rejects a stale animation card without reacquiring the desktop", async () => {
    const result = await turn(MAIN, "pi", { tool: "shell", command: "pwd", animationCard: "stale" });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.nextResult).toEqual({ error: "The approved card is out of date. Offer the app again." });
    expect(result.leaseTaken).toHaveBeenCalledTimes(1);
    expect(result.findArtifact).not.toHaveBeenCalled();
    expect(result.renderAnimation).not.toHaveBeenCalled();
  });

  it("admits a side shell during a main task return question before pause persistence", async () => {
    const result = await turn(MAIN, "pi", { taskReturn: true, tool: "shell", command: inspection, ask: true });
    expect(result.toolResult).toMatchObject({ code: 0 });
    expect(result.sideResult).toMatchObject({ code: 0 });
    expect(result.release).toHaveBeenCalledTimes(1);
  });

  it("holds the computer through a question while a write overlaps the inspection", async () => {
    const result = await turn(MAIN, "pi", { taskReturn: true, tool: "shell", command: inspection, ask: true, overlapWrite: true });
    expect(result.toolResult).toMatchObject({ code: 0 });
    expect(result.sideResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.releasedDuringTurn).toBe(0);
  });

  it("releases a completed desktop inspection before the Pi turn continues", async () => {
    const result = await turn(SIDE, "pi", { tool: "shell", command: "pwd" });
    expect(result.toolResult).toMatchObject({ code: 0 });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.release).toHaveBeenCalledTimes(1);
  });

  it("reacquires a newer fence after a main Pi task return inspects its desktop", async () => {
    const result = await turn(MAIN, "pi", { taskReturn: true, tool: "shell", command: "pwd", nextCommand: "ls" });
    expect(result.releasedDuringTurn).toBe(1);
    expect(result.nextResult).toMatchObject({ code: 0 });
    expect(result.leaseTaken).toHaveBeenCalledTimes(2);
    expect(new Set(result.executions).size).toBe(2);
    expect(result.release).toHaveBeenCalledTimes(2);
  });

  it("does not dispatch or replay when another turn takes the released lease", async () => {
    const result = await turn(SIDE, "pi", { tool: "shell", command: "pwd", nextCommand: "ls", busyAfterRelease: true });
    expect(result.nextResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.executions).toHaveLength(1);
  });

  it("retains the lease for a project or a previous file operation", async () => {
    for (const options of [{ tool: "shell", command: "pwd", projectPath: "/home/test/project" }, { tool: "read_file" }]) {
      const result = await turn(SIDE, "pi", { ...options, nextCommand: "ls" });
      expect(result.nextResult).toMatchObject({ code: 0 });
      expect(result.releasedDuringTurn).toBe(0);
      expect(result.leaseTaken).toHaveBeenCalledTimes(1);
      expect(result.release).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["sleep 10 &", "ls > output", "node worker.js", "pwd; touch file", "ls | node worker.js", "ls; sleep 1 &", 'grep "$(touch file)" notes', "ls || grep foo &", "ls >file | tail"])(
    "keeps the fence after %s even when the parent shell exits", async (command) => {
      const result = await turn(SIDE, "pi", { tool: "shell", command, nextCommand: "pwd" });
      expect(result.toolResult).toMatchObject({ code: 0 });
      expect(result.releasedDuringTurn).toBe(0);
      expect(result.leaseTaken).toHaveBeenCalledTimes(1);
      expect(result.release).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps reserving the computer before every native turn while native concurrency is off", async () => {
    for (const thread of [MAIN, SIDE]) {
      const { runtimeRun, leasedBeforeTurn } = await turn(thread, "codex", { flag: "0" });
      expect(runtimeRun).toHaveBeenCalled();
      expect(leasedBeforeTurn).toBe(1);
    }
  });

  it("reserves it only before a computer tool in a native side conversation once enabled", async () => {
    for (const engine of ["codex", "claude", "opencode"]) {
      const { leasedBeforeTurn, leaseTaken, toolResult } = await turn(SIDE, engine, { flag: "1", tool: "read_file" });
      expect(leasedBeforeTurn).toBe(0);
      expect(leaseTaken).toHaveBeenCalledTimes(1);
      expect(toolResult).not.toEqual(expect.objectContaining({ code: "COMPUTER_BUSY" }));
    }
  });

  it("tells a native side conversation the computer is busy instead of running the action", async () => {
    const { leasedBeforeTurn, toolResult, runtimeRun } = await turn(SIDE, "claude", { flag: "1", busy: true, tool: "read_file" });
    expect(runtimeRun).toHaveBeenCalled();
    expect(leasedBeforeTurn).toBe(0);
    expect(toolResult).toEqual(expect.objectContaining({
      code: "COMPUTER_BUSY",
      error: expect.stringContaining("No computer action was executed"),
    }));
  });

  it("still reserves it before the turn in the main chat and for a generic ACP agent", async () => {
    expect((await turn(MAIN, "codex", { flag: "1" })).leasedBeforeTurn).toBe(1);
    expect((await turn(SIDE, "acp", { flag: "1" })).leasedBeforeTurn).toBe(1);
  });
});

describe("main chat while another conversation waits for a takeover", () => {
  const takeover = { threadId: "ventas", status: "waiting_takeover" };

  it.each(["pi", "codex", "claude", "opencode"])("answers a %s turn without reserving the held computer and refuses its tools", async (engine) => {
    const result = await turn(MAIN, engine, { busy: true, holder: takeover, tool: "shell", command: "pwd" });
    expect(result.leasedBeforeTurn).toBe(0);
    expect(result.toolResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.executions).toHaveLength(0);
    expect(result.release).not.toHaveBeenCalled();
    expect(result.finalizeRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "completed" }));
  });

  it.each<[string, string, { threadId: string; status: string; approved?: boolean }, string?]>([
    ["this same conversation waits", "pi", { threadId: MAIN.id, status: "waiting_takeover" }],
    ["the holder is still working", "pi", { threadId: "ventas", status: "running" }],
    ["an approved action must be replayed", "pi", { ...takeover, approved: true }],
    ["native concurrency is off", "claude", takeover, "0"],
    ["the engine is a generic ACP agent", "acp", takeover],
  ])("keeps waiting when %s", async (_case, engine, holder, flag) => {
    const result = await turn(MAIN, engine, { busy: true, holder, flag });
    expect(result.runtimeRun).not.toHaveBeenCalled();
    expect(result.run.status).toBe("queued");
  });
});

describe("group and external chats while another conversation waits for a takeover", () => {
  const takeover = { threadId: "ventas", status: "waiting_takeover" };
  const chats = [
    ["group", GROUP, "user"],
    ["external", EXTERNAL, "messaging"],
  ] as const;

  it.each(chats.flatMap(([kind, thread, trigger]) => ["pi", "claude"].map((engine) => [kind, engine, thread, trigger] as const)))(
    "answers a %s chat on %s without reserving the held computer or touching its files",
    async (_kind, engine, thread, trigger) => {
      const result = await turn(thread, engine, { busy: true, holder: takeover, trigger, tool: "read_file" });
      expect(result.leasedBeforeTurn).toBe(0);
      expect(result.toolResult).toMatchObject({ code: "COMPUTER_BUSY" });
      expect(result.readFile).not.toHaveBeenCalled();
      expect(result.executions).toHaveLength(0);
      expect(result.release).not.toHaveBeenCalled();
      expect(result.finalizeRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "completed" }));
    },
  );

  it("names the group's shared folders to the PC without reserving it", async () => {
    const result = await turn(GROUP, "pi", { busy: true, holder: takeover, tool: "shell", command: "ls group/docs" });
    expect(result.environment.mock.calls[0]?.[1]).toMatchObject({
      groupFolders: { groupId: "group-1", folders: [{ folderId: "folder-1", label: "docs" }] },
    });
    expect(result.toolResult).toMatchObject({ code: "COMPUTER_BUSY" });
    expect(result.executions).toHaveLength(0);
  });

  it.each(chats)("keeps waiting when the same %s chat holds the takeover", async (_kind, thread, trigger) => {
    const result = await turn(thread, "pi", {
      busy: true, trigger, holder: { threadId: thread.id, status: "waiting_takeover" },
    });
    expect(result.runtimeRun).not.toHaveBeenCalled();
    expect(result.run.status).toBe("queued");
  });
});

describe("approved local video while another conversation waits for a takeover", () => {
  const takeover = { threadId: "ventas", status: "waiting_takeover" };

  it.each(["pi", "claude"])("keeps the %s turn queued while held and renders once after release", async (engine) => {
    const held = await turn(MAIN, engine, { busy: true, holder: takeover, animationCard: "approved" });
    expect(held.runtimeRun).not.toHaveBeenCalled();
    expect(held.renderAnimation).not.toHaveBeenCalled();
    expect(held.finalizeRun).not.toHaveBeenCalled();
    expect(held.run.status).toBe("queued");

    const released = await turn(MAIN, engine, { animationCard: "approved" });
    expect(released.leasedBeforeTurn).toBe(1);
    expect(released.renderAnimation).toHaveBeenCalledTimes(1);
  });
});
