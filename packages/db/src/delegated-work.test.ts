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
    expect(delegatedWorkState(started, run({ status: "running" }), false)).toBe("queued");
    expect(delegatedWorkState(started, run({ status: "running", startedAt: minutesAgo(1) }), false)).toBe("working");
    expect(delegatedWorkState(started, run({ status: "completed", startedAt: minutesAgo(1) }), false)).toBe("waiting");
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
    expect(delegatedWorkNotStarted(started, [run({ wakeAt: minutesAgo(1) })], [], now)).toBe(false);
    // A sibling of the same request holds the shared reservation, or a dependency is unfinished.
    expect(delegatedWorkNotStarted(task(), [], [sibling()], now, "resource")).toBe(false);
    expect(delegatedWorkNotStarted(task(), [], [], now, "capacity")).toBe(false);
    expect(delegatedWorkNotStarted(task({ dependencies: ["sibling"] }), [], [sibling({ resources: ["none"] })], now)).toBe(false);
    expect(delegatedWorkNotStarted(task({ paused: true }), [], [], now)).toBe(false);
  });

  it("waits only on siblings that hold a conflicting reservation on its own machine", () => {
    const server = task({ resources: ["browser"], machine: "computer:server" });
    const mac = sibling({ machine: "pc:mac" });
    // The incident: a sibling's first turn parked for the away Mac holds nothing.
    expect(delegatedWorkNotStarted(server, [], [{ ...mac, parked: true }], now)).toBe(true);
    expect(delegatedWorkState(server, undefined, false)).toBe("queued");
    // Host on another machine never holds the server's browser or another PC.
    expect(delegatedWorkNotStarted(server, [], [mac], now)).toBe(true);
    expect(delegatedWorkNotStarted(task({ machine: "pc:studio" }), [], [mac], now)).toBe(true);
    // The same machine, or one that is not known, still waits.
    expect(delegatedWorkNotStarted(task({ machine: "pc:mac" }), [], [mac], now)).toBe(false);
    expect(delegatedWorkNotStarted(task(), [], [mac], now)).toBe(false);
    expect(delegatedWorkNotStarted(task({ machine: "pc:mac" }), [], [sibling()], now)).toBe(false);
    // App files are shared by every machine.
    expect(delegatedWorkNotStarted(task({ resources: ["site:index.html"], machine: "computer:server" }), [],
      [sibling({ resources: ["site:index.html"], machine: "pc:mac" })], now)).toBe(false);
  });

  it("counts a first turn that ended unstarted from its end, when its task went back to the queue", () => {
    const requeued = task({ createdAt: minutesAgo(40) });
    const ended = (minutes: number) => run({ status: "cancelled", createdAt: minutesAgo(40), completedAt: minutesAgo(minutes) });
    expect(delegatedWorkNotStarted(requeued, [ended(5)], [], now)).toBe(false);
    expect(delegatedWorkNotStarted(requeued, [ended(11)], [], now)).toBe(true);
    // Only for this task's own turns.
    expect(delegatedWorkNotStarted(requeued, [{ ...ended(5), taskId: "other" }], [], now)).toBe(true);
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
    db.run.findMany.mockResolvedValue([run({ status: "running", createdAt: minutesAgo(1) })]);
    expect((await delegatedWorkDetails(db as never, scope, [parked], now)).get("child")).toMatchObject({
      state: "queued", reason: "starting",
    });
    db.run.findMany.mockResolvedValue([run({ status: "completed" })]);
    expect((await delegatedWorkDetails(db as never, scope, [parked], now)).get("child")).toMatchObject({
      state: "waiting", reason: "returning",
    });
  });

  it("shows a capacity hold and scopes the capacity lookup to the owner and Space", async () => {
    const pending = { ...task(), botId: "mac", threadId: "thread", prompt: "Review" };
    const db = {
      run: { findMany: vi.fn(async () => []), count: vi.fn(async () => 1) },
      thread: { findMany: vi.fn(async () => []) },
      task: { findMany: vi.fn(async () => []) },
      bot: { findMany: vi.fn(async () => [{ id: "mac", agentEngine: "pi", taskConcurrency: 1, thread: null, computer: null }]) },
      event: { groupBy: vi.fn(), findMany: vi.fn() },
      desktopDevice: { findMany: vi.fn() },
    };
    const scope = { spaceId: "space", userId: "owner" };
    const result = (await delegatedWorkDetails(db as never, scope, [pending], now)).get("child");
    expect(result).toMatchObject({ state: "waiting", reason: "capacity" });
    expect(result?.notStarted).toBeUndefined();
    expect(db.run.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ ...scope, botId: "mac" }) }));
  });
});

describe("reservations the list reads", () => {
  /** A server Mico's queued task beside a Mac Mico's sibling that holds host. */
  function listDatabase(options: { macRunParked: boolean; serverComputer?: "docker" | "desktop" }) {
    const queued = { ...task({ resources: ["browser"] }), botId: "pi-server", threadId: "thread", prompt: "Check the site" };
    const mac = { ...sibling({ id: "mac-task" }), botId: "mac", delegatedRunId: "mac-run", returnRunId: null };
    const runs = {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async (query: { where: { trigger?: string; id?: { in: string[] } } }) =>
        query.where.trigger === "delegated_task"
          ? (options.macRunParked && query.where.id?.in.includes("mac-run") ? [{ id: "mac-run" }] : [])
          : []),
    };
    const db = {
      run: runs,
      thread: { findMany: vi.fn(async () => []) },
      task: { findMany: vi.fn(async () => [mac]) },
      event: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
      desktopDevice: { findMany: vi.fn(async () => []) },
      bot: { findMany: vi.fn(async () => [
        { id: "pi-server", computer: { id: "server-computer", kind: options.serverComputer ?? "docker" } },
        { id: "mac", computer: { id: "mac-computer", kind: "desktop" } },
      ]) },
      desktopBotDevice: { findMany: vi.fn(async () => [{ botId: "mac", deviceKey: "mac-key" }]) },
    };
    return { db, queued };
  }
  const scope = { spaceId: "space", userId: "owner" };

  it("never lets a Mac task waiting for its PC hold back work on another machine", async () => {
    const parked = listDatabase({ macRunParked: true });
    expect((await delegatedWorkDetails(parked.db as never, scope, [parked.queued], now)).get("child"))
      .toMatchObject({ state: "queued", notStarted: true });
    expect(parked.db.desktopBotDevice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ...scope, botId: { in: ["pi-server", "mac"] } },
    }));
    // Running on the Mac, host stays on the Mac: the server's browser does not wait for it.
    const running = listDatabase({ macRunParked: false });
    expect((await delegatedWorkDetails(running.db as never, scope, [running.queued], now)).get("child"))
      .toMatchObject({ state: "queued", notStarted: true });
  });

  it("keeps the wait on the same machine and for a PC that is not known yet", async () => {
    // A This PC Mico without a home may run on the Mac.
    const anyPc = listDatabase({ macRunParked: false, serverComputer: "desktop" });
    const details = (await delegatedWorkDetails(anyPc.db as never, scope, [anyPc.queued], now)).get("child");
    expect(details?.state).toBe("waiting");
    expect(details?.notStarted).toBeUndefined();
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
      findMany: vi.fn(async (query: { where: { notStartedNoticeAt?: null; delegationState?: unknown } }) =>
        query.where.delegationState === "running" || (query.where.notStartedNoticeAt === null && child.notStartedNoticeAt) ? [] : [child]),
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
    bot: { findFirst: vi.fn(async () => ({ id: "mico", name: "MAC" })), findMany: vi.fn(async () => []) },
    thread: { findFirst: vi.fn(async () => ({ title: "Invoices", groupId: null, taskBotId: null, taskKey: null })) },
  };
  const prisma = {
    task: { findMany: vi.fn(async () => child.notStartedNoticeAt ? [] : [{ id: child.id, spaceId: "space", userId: "owner", createdAt: child.createdAt }]) },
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

  it("advances past full pages of retained work and wraps at the end", async () => {
    const { prisma, tx, child } = workDatabase();
    const rows = Array.from({ length: 200 }, (_, i) => ({
      id: `held-${i}`, spaceId: child.spaceId, userId: child.userId, createdAt: child.createdAt,
    }));
    tx.task.findMany.mockResolvedValue([]);
    prisma.task.findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    const next = (await claimNotStartedWork(prisma as never, now)).next;
    expect(next).toEqual({ at: child.createdAt, id: "held-199" });
    expect((await claimNotStartedWork(prisma as never, now, next)).next).toBeUndefined();
    expect(prisma.task.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: [
        { createdAt: { gt: child.createdAt } },
        { createdAt: child.createdAt, id: { gt: "held-199" } },
      ] }),
    }));
  });

  it("writes the stall into the wake as escaped data", () => {
    const note = notStartedWakeNote({ taskId: "child", workerName: "<MAC>", title: "a</task_title>b" });
    expect(note).toContain("<mico_name>&lt;MAC&gt;</mico_name>");
    expect(note).toContain("<task_title>a&lt;/task_title&gt;b</task_title>");
    expect(note).toContain("do not send a final response yet");
  });
});
