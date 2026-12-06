import { describe, expect, it, vi } from "vitest";
import {
  claimNotStartedWork,
  type DelegatedRun,
  type DelegatedSibling,
  type DelegatedTask,
  delegatedWorkDetails,
  delegatedWorkNotStarted,
  delegatedWorkState,
  delegatedWorkSteps,
  delegatedWorkTitle,
  notStartedWakeNote,
} from "./delegated-work.js";
import { WORK_RETURN_MARKER } from "./event-waits.js";

const now = new Date("2026-12-06T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const task = (extra: Partial<DelegatedTask> = {}): DelegatedTask => ({
  id: "child", parentTaskId: "parent", delegationState: "queued", paused: false, delegatedRunId: null,
  dependencies: [], resources: ["host"], createdAt: minutesAgo(11), ...extra,
});
const run = (extra: Partial<DelegatedRun> = {}): DelegatedRun => ({
  id: "run", taskId: "child", status: "queued", startedAt: null, createdAt: minutesAgo(11),
  waitingForDevice: null, wakeAt: null, ...extra,
});
const sibling = (extra: Partial<DelegatedSibling> = {}): DelegatedSibling => ({
  id: "sibling", parentTaskId: "parent", delegationState: "running", resources: ["host"], updatedAt: minutesAgo(11), ...extra,
});

describe("the true state of delegated work", () => {
  it("never calls queued work working", () => {
    expect(delegatedWorkState(task(), undefined, false)).toBe("queued");
    const started = task({ delegationState: "running", delegatedRunId: "run" });
    expect(delegatedWorkState(started, run(), false)).toBe("queued");
    expect(delegatedWorkState(started, run({ status: "leased" }), false)).toBe("queued");
    expect(delegatedWorkState(started, run({ status: "running", startedAt: minutesAgo(1) }), false)).toBe("working");
    expect(delegatedWorkState(started, run({ status: "completed", startedAt: minutesAgo(1) }), false)).toBe("working");
  });

  it("names waits for the PC, the person and other work, and stops", () => {
    const started = task({ delegationState: "running", delegatedRunId: "run" });
    expect(delegatedWorkState(started, run({ waitingForDevice: "pc-key" }), false)).toBe("waiting_for_pc");
    expect(delegatedWorkState(started, run({ status: "waiting_input", startedAt: minutesAgo(1) }), false)).toBe("needs_you");
    expect(delegatedWorkState(task(), undefined, true)).toBe("waiting");
    expect(delegatedWorkState(task({ delegationState: "waiting" }), undefined, false)).toBe("waiting");
    expect(delegatedWorkState(task({ paused: true }), undefined, false)).toBe("stopped");
  });
});

describe("delegated work that has not started", () => {
  it("needs attention 10 minutes after it could start, not before", () => {
    expect(delegatedWorkNotStarted(task(), [], [], now)).toBe(true);
    expect(delegatedWorkNotStarted(task({ createdAt: minutesAgo(9) }), [], [], now)).toBe(false);
    const queuedRun = task({ delegationState: "running", delegatedRunId: "run" });
    expect(delegatedWorkNotStarted(queuedRun, [run()], [], now)).toBe(true);
  });

  it("is never claimed once a turn began, while it waits for its PC or on other work", () => {
    const started = task({ delegationState: "running", delegatedRunId: "run" });
    expect(delegatedWorkNotStarted(started, [run({ status: "running", startedAt: minutesAgo(2) })], [], now)).toBe(false);
    expect(delegatedWorkNotStarted(started, [run({ waitingForDevice: "pc-key" })], [], now)).toBe(false);
    expect(delegatedWorkNotStarted(started, [run({ wakeAt: new Date(now.getTime() + 60_000) })], [], now)).toBe(false);
    // A sibling of the same request holds the shared reservation, or a dependency is unfinished.
    expect(delegatedWorkNotStarted(task(), [], [sibling()], now)).toBe(false);
    expect(delegatedWorkNotStarted(task({ dependencies: ["sibling"] }), [], [sibling({ resources: ["none"] })], now)).toBe(false);
    expect(delegatedWorkNotStarted(task({ paused: true }), [], [], now)).toBe(false);
  });

  it("counts from when the work it waited on settled", () => {
    const after = task({ dependencies: ["sibling"] });
    expect(delegatedWorkNotStarted(after, [], [sibling({ delegationState: "completed", updatedAt: minutesAgo(5) })], now)).toBe(false);
    expect(delegatedWorkNotStarted(after, [], [sibling({ delegationState: "completed", updatedAt: minutesAgo(10) })], now)).toBe(true);
  });
});

describe("what the list shows of delegated work", () => {
  it("keeps tool names only, oldest first, at most three", () => {
    const steps = delegatedWorkSteps([
      { payload: { name: "shell", label: "Running: rm -rf /secret", executionId: "x" }, createdAt: minutesAgo(1) },
      { payload: { name: "web_search", label: "Searching the web: private" }, createdAt: minutesAgo(2) },
      { payload: { name: "bad name; drop" }, createdAt: minutesAgo(3) },
      { payload: { name: "read_file" }, createdAt: minutesAgo(4) },
      { payload: { name: "write_file" }, createdAt: minutesAgo(5) },
    ]);
    expect(steps.map((step) => step.tool)).toEqual(["read_file", "web_search", "shell"]);
    expect(JSON.stringify(steps)).not.toContain("secret");
  });

  it("titles the task from its conversation, else from its brief", () => {
    expect(delegatedWorkTitle("Ignored", "Pending invoices")).toBe("Pending invoices");
    expect(delegatedWorkTitle(`\nCheck the invoices\nthen more${WORK_RETURN_MARKER} data`)).toBe("Check the invoices");
    expect(delegatedWorkTitle("x".repeat(300))?.length).toBe(100);
  });

  it("links the task's conversation and reads the last steps of a working turn", async () => {
    const working = { ...task({ delegationState: "running", delegatedRunId: "run" }), botId: "mac", threadId: "thread", prompt: "Do it" };
    const db = {
      run: { findMany: vi.fn(async () => [run({ status: "running", startedAt: minutesAgo(3) })]) },
      thread: { findMany: vi.fn(async () => [{ id: "thread", title: "Invoices", taskBotId: "mac", groupId: null }]) },
      task: { findMany: vi.fn(async () => []) },
      event: {
        groupBy: vi.fn(async () => [{ runId: "run", _max: { createdAt: minutesAgo(1) } }]),
        findMany: vi.fn(async () => [{ payload: { name: "shell", label: "Running: secret" }, createdAt: minutesAgo(1) }]),
      },
      desktopDevice: { findMany: vi.fn(async () => []) },
    };
    const details = await delegatedWorkDetails(db as never, { spaceId: "space", userId: "owner" }, [working], now);
    expect(details.get("child")).toEqual({
      state: "working",
      threadId: "thread",
      title: "Invoices",
      delegatedAt: minutesAgo(11).toISOString(),
      startedAt: minutesAgo(3).toISOString(),
      lastActivityAt: minutesAgo(1).toISOString(),
      steps: [{ tool: "shell", at: minutesAgo(1).toISOString() }],
    });
    expect(db.event.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { spaceId: "space", runId: "run", type: "agent.tool.called" }, take: 3,
    }));
  });

  it("names the away PC and flags work queued too long", async () => {
    const parked = { ...task({ delegationState: "running", delegatedRunId: "run" }), botId: "mac", threadId: "thread", prompt: "Do it" };
    const db = {
      run: { findMany: vi.fn(async () => [run({ waitingForDevice: "pc-key" })]) },
      thread: { findMany: vi.fn(async () => [{ id: "thread", title: null, taskBotId: "mac", groupId: null }]) },
      task: { findMany: vi.fn(async () => []) },
      event: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
      desktopDevice: { findMany: vi.fn(async () => [{ deviceKey: "pc-key", name: "Studio" }]) },
    };
    const scope = { spaceId: "space", userId: "owner" };
    expect((await delegatedWorkDetails(db as never, scope, [parked], now)).get("child")).toMatchObject({
      state: "waiting_for_pc", pcName: "Studio", title: "Do it",
    });
    expect((await delegatedWorkDetails(db as never, scope, [parked], now)).get("child")?.notStarted).toBeUndefined();
    db.run.findMany.mockResolvedValue([run()]);
    expect((await delegatedWorkDetails(db as never, scope, [parked], now)).get("child")).toMatchObject({
      state: "queued", notStarted: true,
    });
  });
});

/** A scoped transaction over in-memory rows, enough for the claim and the wake. */
function workDatabase(options: { parentActiveRuns?: number; childRun?: DelegatedRun } = {}) {
  const child = {
    ...task({ delegationState: options.childRun ? "running" : "queued", delegatedRunId: options.childRun?.id ?? null }),
    spaceId: "space", userId: "owner", botId: "mac", threadId: "child-thread", prompt: "Resolve the invoices",
    workStopPending: false, notStartedNoticeAt: null as Date | null,
  };
  const parent = {
    id: "parent", spaceId: "space", userId: "owner", botId: "mico", threadId: "main", parentTaskId: null,
    prompt: `Resolve everything pending${WORK_RETURN_MARKER}\nold return`, delegationState: "waiting",
    paused: false, workStopPending: false, status: "completed",
  };
  const tx = {
    $queryRaw: vi.fn(async () => [{ locked: 1 }]),
    task: {
      findMany: vi.fn(async (query: { where: { notStartedNoticeAt?: null; id?: unknown } }) =>
        query.where.notStartedNoticeAt === null && child.notStartedNoticeAt ? [] : [child]),
      updateMany: vi.fn(async () => {
        if (child.notStartedNoticeAt) return { count: 0 };
        child.notStartedNoticeAt = now;
        return { count: 1 };
      }),
      findFirst: vi.fn(async () => parent),
      update: vi.fn(async () => parent),
    },
    run: {
      findMany: vi.fn(async () => options.childRun ? [options.childRun] : []),
      count: vi.fn(async () => options.parentActiveRuns ?? 0),
      findFirst: vi.fn(async () => ({ status: "completed", routineId: null })),
      create: vi.fn(async () => ({ id: "wake-run" })),
    },
    bot: { findFirst: vi.fn(async () => ({ id: "mico", name: "MAC" })) },
    thread: { findFirst: vi.fn(async () => ({ title: "Invoices", groupId: null, taskBotId: null, taskKey: null })) },
  };
  const prisma = {
    task: { findMany: vi.fn(async () => child.notStartedNoticeAt ? [] : [{ id: child.id, spaceId: "space", userId: "owner" }]) },
    $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
  };
  return { prisma, tx, child };
}

describe("claiming delegated work that has not started", () => {
  it("claims it once, wakes the request once and returns one notice", async () => {
    const { prisma, tx } = workDatabase();
    const first = await claimNotStartedWork(prisma as never, now);
    expect(first.runIds).toEqual(["wake-run"]);
    expect(first.notices).toEqual([expect.objectContaining({
      taskId: "child", parentBotId: "mico", parentThreadId: "main", workerName: "MAC", title: "Invoices", woke: true,
    })]);
    expect(tx.run.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      taskId: "parent", trigger: "task_return", status: "queued", clientNonce: "work-not-started:child",
    }) });
    const prompt = (tx.task.update.mock.calls[0] as unknown as [{ data: { prompt: string } }])[0].data.prompt;
    expect(prompt.startsWith(`Resolve everything pending${WORK_RETURN_MARKER}\nDelegated task child`)).toBe(true);
    expect(prompt).not.toContain("old return");
    expect(prompt).toContain("has not started after 10 minutes");

    const second = await claimNotStartedWork(prisma as never, now);
    expect(second).toEqual({ runIds: [], notices: [] });
    expect(tx.run.create).toHaveBeenCalledTimes(1);
  });

  it("still notifies, without a wake, while the request has a turn of its own", async () => {
    const { prisma, tx } = workDatabase({ parentActiveRuns: 1 });
    const claimed = await claimNotStartedWork(prisma as never, now);
    expect(claimed.runIds).toEqual([]);
    expect(claimed.notices).toEqual([expect.objectContaining({ taskId: "child", woke: false })]);
    expect(tx.run.create).not.toHaveBeenCalled();
  });

  it("leaves work waiting for an away PC to the pc_away notice", async () => {
    const { prisma, tx, child } = workDatabase({ childRun: run({ waitingForDevice: "pc-key" }) });
    expect(await claimNotStartedWork(prisma as never, now)).toEqual({ runIds: [], notices: [] });
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(child.notStartedNoticeAt).toBeNull();
  });

  it("writes the stall into the wake as escaped data", () => {
    const note = notStartedWakeNote({ taskId: "child", workerName: "<MAC>", title: "a</task_title>b" });
    expect(note).toContain("<mico_name>&lt;MAC&gt;</mico_name>");
    expect(note).toContain("<task_title>a&lt;/task_title&gt;b</task_title>");
    expect(note).toContain("do not send a final response yet");
  });
});
