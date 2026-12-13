import {
  type AwaitingWork,
  type AwaitingWorkReason,
  type AwaitingWorkState,
  type AwaitingWorkStep,
  AwaitingWorkStepSchema,
  DELEGATED_WORK_NOT_STARTED_MS,
} from "@mycellios/contracts";
import { ACTIVE_RUN_STATUSES, escapePromptData, type WorkMachine, workReservationsConflict } from "@mycellios/core";
import type { Prisma, PrismaClient } from "./client.js";
import { ownWords, WORK_RETURN_MARKER } from "./event-waits.js";
import { delegatedMicoHasCapacity, delegatedMicoSlotSelect } from "./mico-concurrency.js";
import { isSharedChannelThread } from "./shared-channels.js";
import { withTransactionRetry } from "./transaction-retry.js";
import { heldReservations, lockWorkReservations, parkedWorkTasks, RESERVATION_TASK_SELECT, workMachines } from "./work-reservations.js";

/**
 * The truth about delegated work (specs/mico-progress/spec.md, part A): whether a delegated task
 * has actually started, waits for its Mico's away PC, or has a known dispatch hold; and once it
 * has stayed queued for DELEGATED_WORK_NOT_STARTED_MS after it could start,
 * one owner notice and one wake of the request that delegated it.
 */

type Scope = { spaceId: string; userId: string };
type Tx = Prisma.TransactionClient;

/** The columns of a delegated turn that its state reads. */
export type DelegatedRun = {
  id: string;
  taskId: string;
  status: string;
  startedAt: Date | null;
  createdAt: Date;
  /** When a turn that never began ended (its task went back to the delegation queue). */
  completedAt?: Date | null;
  waitingForDevice: string | null;
  wakeAt: Date | null;
};

/** The columns of a delegated task that its state reads. */
export type DelegatedTask = {
  id: string;
  parentTaskId: string | null;
  delegationState: string | null;
  paused: boolean;
  delegatedRunId: string | null;
  dependencies: string[];
  resources: string[];
  createdAt: Date;
  /** The machine it runs on (work-delegation's workMachines); unknown when absent. */
  machine?: WorkMachine;
};

/** Another task of the same request, for dependencies and shared reservations. */
export type DelegatedSibling = {
  id: string;
  parentTaskId: string | null;
  delegationState: string | null;
  resources: string[];
  updatedAt: Date;
  /** The machine it runs on; unknown when absent, which conflicts as before. */
  machine?: WorkMachine;
  /** Its first turn waits for an away PC, or its turn waits for its owner's answer: it holds no reservation. */
  parked?: boolean;
};

const SETTLED_STATES = new Set(["completed", "failed", "cancelled"]);
const RUN_SELECT = {
  id: true, taskId: true, status: true, startedAt: true, createdAt: true, completedAt: true, waitingForDevice: true, wakeAt: true,
} as const;
const SIBLING_SELECT = {
  id: true, parentTaskId: true, delegationState: true, resources: true, updatedAt: true,
  botId: true, delegatedRunId: true, returnRunId: true,
} as const;
const QUEUE_TASK_SELECT = {
  id: true, botId: true, parentTaskId: true, delegationState: true, paused: true,
  delegatedRunId: true, dependencies: true, resources: true, createdAt: true,
} satisfies Prisma.TaskSelect;
/** A Mico without a home waits for any of its PCs (ANY_PC in the adapters' pc-away.ts): no name. */
const ANY_PC = "*";
const TITLE_LIMIT = 100;

function waitsOnDependency(task: DelegatedTask, siblings: readonly DelegatedSibling[]): boolean {
  return task.dependencies.some(id => siblings.find(sibling => sibling.id === id)?.delegationState !== "completed");
}

type DispatchHold = Extract<AwaitingWorkReason, "dependency" | "resource" | "capacity">;
type QueueTask = DelegatedTask & { botId: string };
type QueueReader = Pick<Tx, "task" | "bot" | "run" | "desktopBotDevice">;

/** Read only hold causes the dispatcher itself can confirm within this owner and Space. */
async function readDispatchHolds(
  db: QueueReader,
  scope: Scope,
  tasks: readonly QueueTask[],
  siblings: readonly DelegatedSibling[],
) {
  const pending = tasks.filter(task => task.delegationState === "queued" && !task.delegatedRunId && !task.paused);
  const holds = new Map<string, DispatchHold>();
  if (!pending.length) return holds;
  const resourceTasks = pending.filter(task => task.resources.length > 0 && !waitsOnDependency(task, siblings));
  const running = resourceTasks.length ? await db.task.findMany({
    where: { ...scope, delegationState: "running" },
    select: RESERVATION_TASK_SELECT,
  }) : [];
  const machines = running.length
    ? await workMachines(db, scope, [...resourceTasks, ...running].map(task => task.botId)) : new Map<string, string>();
  const reservations = running.length ? await heldReservations(db, scope, running, machines) : [];
  for (const task of pending) {
    if (waitsOnDependency(task, siblings)) holds.set(task.id, "dependency");
    else if (reservations.some(other => other.id !== task.id && workReservationsConflict({ resources: task.resources, machine: machines.get(task.botId) }, other)))
      holds.set(task.id, "resource");
  }
  const awaitingCapacity = pending.filter(task => !holds.has(task.id));
  if (!awaitingCapacity.length) return holds;
  const bots = await db.bot.findMany({
    where: { ...scope, archivedAt: null, id: { in: [...new Set(awaitingCapacity.map(task => task.botId))] } },
    select: delegatedMicoSlotSelect,
  });
  const full = new Set((await Promise.all(bots.map(async bot =>
    await delegatedMicoHasCapacity(db, scope, bot) ? null : bot.id))).filter(id => id !== null));
  for (const task of awaitingCapacity) if (full.has(task.botId)) holds.set(task.id, "capacity");
  return holds;
}

/** Whether two tasks' reservations conflict on the machines they run on (work-resources). */
function reservationsMeet(task: DelegatedTask, sibling: DelegatedSibling) {
  return workReservationsConflict(
    { resources: task.resources, machine: task.machine },
    { resources: sibling.resources, machine: sibling.machine },
  );
}

/**
 * Whether a task that has no turn yet waits on other work of its own request: a dependency that
 * has not completed, or a sibling whose running turn holds a reservation it needs on the same
 * machine. A sibling whose first turn waits for an away PC holds none. The work reconciler starts
 * it once that clears, so it is not "not started".
 */
export function waitsOnRequest(task: DelegatedTask, siblings: readonly DelegatedSibling[]): boolean {
  if (waitsOnDependency(task, siblings)) return true;
  return siblings.some((sibling) => sibling.id !== task.id && sibling.parentTaskId === task.parentTaskId &&
    sibling.delegationState === "running" && !sibling.parked && reservationsMeet(task, sibling));
}

type SiblingRow = DelegatedSibling & { botId: string; delegatedRunId: string | null; returnRunId: string | null };

/**
 * Where the tasks and the siblings that can hold them back run, and which running siblings wait
 * for an away PC before their first turn, as the work reconciler reads its reservations. Reads
 * only when another task of the request could hold, or have held, one.
 */
async function placeReservations<T extends DelegatedTask & { botId: string }>(
  db: Pick<Prisma.TransactionClient, "bot" | "desktopBotDevice" | "run">,
  scope: Scope,
  tasks: readonly T[],
  siblings: readonly SiblingRow[],
): Promise<{ tasks: T[]; siblings: DelegatedSibling[] }> {
  const others = siblings.filter((sibling) => sibling.resources.length > 0 &&
    (sibling.delegationState === "running" || SETTLED_STATES.has(sibling.delegationState ?? "")) &&
    tasks.some((task) => task.id !== sibling.id && task.parentTaskId === sibling.parentTaskId));
  if (!others.length) return { tasks: [...tasks], siblings: [...siblings] };
  const [machines, parked] = await Promise.all([
    workMachines(db, scope, [...tasks, ...others].map((row) => row.botId)),
    parkedWorkTasks(db, scope, others.filter((sibling) => sibling.delegationState === "running")),
  ]);
  return {
    tasks: tasks.map((task) => ({ ...task, machine: machines.get(task.botId) ?? null })),
    siblings: siblings.map((sibling) => ({ ...sibling, machine: machines.get(sibling.botId) ?? null, parked: parked.has(sibling.id) })),
  };
}

/** The tasks that can hold a delegated task back: its siblings and its dependencies. */
function relatedTasksWhere(tasks: readonly DelegatedTask[]): Prisma.TaskWhereInput[] {
  const parents = [...new Set(tasks.flatMap((task) => task.parentTaskId ? [task.parentTaskId] : []))];
  const dependencies = [...new Set(tasks.flatMap((task) => task.dependencies))];
  return [
    ...(parents.length ? [{ parentTaskId: { in: parents } }] : []),
    ...(dependencies.length ? [{ id: { in: dependencies } }] : []),
  ];
}

/** The task's current turn: the one the work tree points at, or none yet. */
export function currentDelegatedRun(task: DelegatedTask, runs: readonly DelegatedRun[]): DelegatedRun | undefined {
  return task.delegatedRunId ? runs.find((run) => run.id === task.delegatedRunId) : undefined;
}

/**
 * Where the task stands. Queued work is never "working": a turn that exists but has not begun
 * (no free slot, no worker yet) is still queued, and one parked for an away PC says so.
 */
export function delegatedWorkState(
  task: DelegatedTask,
  run: DelegatedRun | undefined,
  waitsOnOtherWork: boolean,
): AwaitingWorkState {
  if (task.paused || task.delegationState === "paused") return "stopped";
  if (task.delegationState === "waiting" || task.delegationState === "waiting_event") return "waiting";
  if (!run || task.delegationState === "queued") return waitsOnOtherWork ? "waiting" : "queued";
  switch (run.status) {
    case "queued":
      return run.waitingForDevice ? "waiting_for_pc" : "queued";
    case "leased":
    case "running":
      return run.startedAt ? "working" : "queued";
    case "waiting_input":
    case "waiting_takeover":
      return "needs_you";
    default:
      return SETTLED_STATES.has(run.status) ? "waiting" : "queued";
  }
}

function turnReason(task: DelegatedTask, run: DelegatedRun | undefined, state: AwaitingWorkState, now: Date): AwaitingWorkReason | undefined {
  if (!run) return undefined;
  if (task.delegationState === "running" && state === "waiting" && SETTLED_STATES.has(run.status)) return "returning";
  if (state !== "queued") return undefined;
  if (run.wakeAt && run.wakeAt > now) return "scheduled";
  if (run.status === "leased" || run.status === "running") return "starting";
}

/**
 * From when queued work could have started and has not: never once any turn of it began, while
 * it has a known dispatch hold, waits for an away PC or until a deliberate later time. It counts
 * from the delegation, from its latest turn (a resume or a reassignment queues a new one), or from
 * when the dependencies and reservations it shared settled.
 */
export function notStartedSince(
  task: DelegatedTask,
  runs: readonly DelegatedRun[],
  siblings: readonly DelegatedSibling[],
  now: Date,
  hold?: DispatchHold,
): Date | null {
  if (task.paused || !["queued", "running"].includes(task.delegationState ?? "")) return null;
  if (runs.some((run) => run.startedAt)) return null;
  const run = currentDelegatedRun(task, runs);
  if (delegatedWorkState(task, run, Boolean(hold) || waitsOnRequest(task, siblings)) !== "queued") return null;
  if (run?.wakeAt && run.wakeAt > now) return null;
  let since = task.createdAt;
  for (const own of runs) {
    if (own.taskId !== task.id) continue;
    // A turn that ended before it began (its PC returned while its reservation was taken) counts
    // from its end: the task went back to the delegation queue then.
    const at = own.completedAt && own.completedAt > own.createdAt ? own.completedAt : own.createdAt;
    if (at > since) since = at;
  }
  if (run?.wakeAt && run.wakeAt > since) since = run.wakeAt;
  for (const sibling of siblings) {
    if (sibling.id === task.id || !SETTLED_STATES.has(sibling.delegationState ?? "")) continue;
    const related = task.dependencies.includes(sibling.id) ||
      (sibling.parentTaskId === task.parentTaskId && reservationsMeet(task, sibling));
    if (related && sibling.updatedAt > since) since = sibling.updatedAt;
  }
  return since;
}

/** Queued longer than DELEGATED_WORK_NOT_STARTED_MS after it could start. */
export function delegatedWorkNotStarted(
  task: DelegatedTask,
  runs: readonly DelegatedRun[],
  siblings: readonly DelegatedSibling[],
  now: Date,
  hold?: DispatchHold,
): boolean {
  return queueIsOverdue(notStartedSince(task, runs, siblings, now, hold), now);
}

function queueIsOverdue(since: Date | null, now: Date): boolean {
  return since !== null && now.getTime() - since.getTime() >= DELEGATED_WORK_NOT_STARTED_MS;
}

/** The task's short title: its conversation's, else the start of its brief. */
export function delegatedWorkTitle(prompt: string, threadTitle?: string | null): string | undefined {
  const source = threadTitle?.trim() || ownWords(prompt).split("\n").find((line) => line.trim()) || "";
  const flat = source.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  const characters = Array.from(flat);
  return characters.length > TITLE_LIMIT ? `${characters.slice(0, TITLE_LIMIT - 1).join("")}…` : flat;
}

/** Tool names only, oldest first; any payload, path or command stays in the event. */
export function delegatedWorkSteps(events: ReadonlyArray<{ payload: unknown; createdAt: Date }>): AwaitingWorkStep[] {
  const steps: AwaitingWorkStep[] = [];
  for (const event of events) {
    const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? event.payload as Record<string, unknown> : {};
    const step = AwaitingWorkStepSchema.safeParse({ tool: payload.name, at: event.createdAt.toISOString() });
    if (step.success) steps.push(step.data);
  }
  return steps.sort((a, b) => a.at.localeCompare(b.at)).slice(-3);
}

type ListedTask = DelegatedTask & { botId: string; threadId: string; prompt: string };
export type DelegatedWorkDetails = Omit<AwaitingWork, "taskId" | "botId" | "name" | "delegationState" | "revision" | "paused" | "stopping">;

/**
 * What the "Waiting for replies" list shows of each delegated task beside its controls: its true
 * state, a link to its conversation, its title and times, the away PC's name and the last steps
 * of a turn that works. A few bounded reads per list; a failed one leaves the list as it was.
 */
export async function delegatedWorkDetails(
  prisma: Pick<PrismaClient, "run" | "thread" | "task" | "event" | "desktopDevice" | "bot" | "desktopBotDevice">,
  scope: Scope,
  listed: readonly ListedTask[],
  now = new Date(),
): Promise<Map<string, DelegatedWorkDetails>> {
  if (!listed.length) return new Map();
  const ids = listed.map((task) => task.id);
  const related = relatedTasksWhere(listed);
  const [runs, threads, siblingRows] = await Promise.all([
    prisma.run.findMany({
      where: { ...scope, taskId: { in: ids } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
      select: RUN_SELECT,
    }),
    prisma.thread.findMany({
      where: { ...scope, id: { in: [...new Set(listed.map((task) => task.threadId))] } },
      select: { id: true, title: true, taskBotId: true, groupId: true },
    }),
    related.length ? prisma.task.findMany({
      where: { ...scope, OR: related },
      take: 100,
      select: SIBLING_SELECT,
    }) : Promise.resolve([]),
  ]);
  const { tasks, siblings } = await placeReservations(prisma, scope, listed, siblingRows);
  const current = new Map(tasks.flatMap((task) => {
    const run = currentDelegatedRun(task, runs);
    return run ? [[task.id, run] as const] : [];
  }));
  const holds = await readDispatchHolds(prisma, scope, tasks, siblings);
  const states = new Map(tasks.map(task =>
    [task.id, delegatedWorkState(task, current.get(task.id), holds.has(task.id))] as const));
  const currentRunIds = [...current.values()].map((run) => run.id);
  const workingRunIds = tasks.flatMap((task) =>
    states.get(task.id) === "working" && current.get(task.id) ? [current.get(task.id)!.id] : []);
  const deviceKeys = [...new Set([...current.values()].flatMap((run) =>
    run.status === "queued" && run.waitingForDevice && run.waitingForDevice !== ANY_PC ? [run.waitingForDevice] : []))];
  const [activity, steps, devices] = await Promise.all([
    currentRunIds.length ? prisma.event.groupBy({
      by: ["runId"],
      where: { spaceId: scope.spaceId, runId: { in: currentRunIds } },
      _max: { createdAt: true },
    }) : Promise.resolve([]),
    Promise.all(workingRunIds.map(async (runId) => [runId, await prisma.event.findMany({
      where: { spaceId: scope.spaceId, runId, type: "agent.tool.called" },
      orderBy: { seq: "desc" },
      take: 3,
      select: { payload: true, createdAt: true },
    })] as const)),
    deviceKeys.length ? prisma.desktopDevice.findMany({
      where: { ...scope, deviceKey: { in: deviceKeys } },
      select: { deviceKey: true, name: true },
    }) : Promise.resolve([]),
  ]);
  const lastEvent = new Map(activity.flatMap((row) => row.runId && row._max.createdAt ? [[row.runId, row._max.createdAt] as const] : []));
  const stepsByRun = new Map(steps);
  const names = new Map(devices.map((device) => [device.deviceKey, device.name]));
  const threadById = new Map(threads.map((thread) => [thread.id, thread]));
  return new Map(tasks.map((task) => {
    const run = current.get(task.id);
    const state = states.get(task.id)!;
    const hold = holds.get(task.id);
    const reason = hold ?? turnReason(task, run, state, now);
    const thread = threadById.get(task.threadId);
    const title = delegatedWorkTitle(task.prompt, thread?.title);
    const taskRuns = runs.filter((row) => row.taskId === task.id);
    const queuedSince = notStartedSince(task, taskRuns, siblings, now, hold);
    const pcName = state === "waiting_for_pc" && run?.waitingForDevice ? names.get(run.waitingForDevice)?.trim().slice(0, 128) : undefined;
    const lastActivity = run ? lastEvent.get(run.id) ?? run.startedAt : undefined;
    const taskSteps = run ? delegatedWorkSteps(stepsByRun.get(run.id) ?? []) : [];
    const details: DelegatedWorkDetails = {
      state,
      ...(reason ? { reason } : {}),
      // Only the Mico's own task conversation opens from the list; a group keeps its own route.
      ...(thread && !thread.groupId && thread.taskBotId === task.botId ? { threadId: thread.id } : {}),
      ...(title ? { title } : {}),
      ...(pcName ? { pcName } : {}),
      delegatedAt: task.createdAt.toISOString(),
      ...(queuedSince ? { queuedSince: queuedSince.toISOString() } : {}),
      ...(run?.startedAt ? { startedAt: run.startedAt.toISOString() } : {}),
      ...(lastActivity ? { lastActivityAt: lastActivity.toISOString() } : {}),
      ...(queueIsOverdue(queuedSince, now) ? { notStarted: true as const } : {}),
      ...(state === "working" && taskSteps.length ? { steps: taskSteps } : {}),
    };
    return [task.id, details] as const;
  }));
}

/** Delegated work that has not started, as its owner notice needs it. */
export type NotStartedNotice = Scope & {
  taskId: string;
  /** The Mico that delegated the work, and the conversation the request lives in. */
  parentBotId: string;
  parentThreadId: string;
  /** The conversation is a group's, or that Mico's own task conversation. */
  groupId?: string;
  taskConversation?: true;
  workerName: string;
  title?: string;
  /** The request was woken to decide what to do. */
  woke: boolean;
};

/** Candidates looked at per pass. */
const NOT_STARTED_SWEEP_LIMIT = 200;
export type NotStartedCursor = { at: Date; id: string };

/**
 * The job reconciler's pass: delegated work still queued DELEGATED_WORK_NOT_STARTED_MS after it
 * could start is claimed once (tasks.notStartedNoticeAt, under the scoped work lock, so two
 * workers never both claim it) and the request that delegated it wakes once, when it can, with
 * a note as data. Work waiting for an away PC is left to the pc_away notice. Returns the runs to
 * enqueue and the notices to send.
 */
export async function claimNotStartedWork(
  prisma: PrismaClient,
  now = new Date(),
  cursor?: NotStartedCursor,
): Promise<{ runIds: string[]; notices: NotStartedNotice[]; next?: NotStartedCursor }> {
  const cutoff = new Date(now.getTime() - DELEGATED_WORK_NOT_STARTED_MS);
  const candidates = await prisma.task.findMany({
    where: {
      parentTaskId: { not: null },
      delegationState: { in: ["queued", "running"] },
      paused: false,
      workStopPending: false,
      notStartedNoticeAt: null,
      createdAt: { lte: cutoff },
      ...(cursor ? { OR: [
        { createdAt: { gt: cursor.at } },
        { createdAt: cursor.at, id: { gt: cursor.id } },
      ] } : {}),
      // Work that started, or waits for an away PC, never qualifies: leaving it out keeps it from
      // crowding newer candidates out of the pass.
      runs: { none: { OR: [{ startedAt: { not: null } }, { status: "queued", waitingForDevice: { not: null } }] } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: NOT_STARTED_SWEEP_LIMIT,
    select: { id: true, spaceId: true, userId: true, createdAt: true },
  });
  const scopes = new Map<string, Scope & { ids: string[] }>();
  for (const candidate of candidates) {
    const key = `${candidate.spaceId}:${candidate.userId}`;
    const entry = scopes.get(key) ?? { spaceId: candidate.spaceId, userId: candidate.userId, ids: [] };
    entry.ids.push(candidate.id);
    scopes.set(key, entry);
  }
  const runIds: string[] = [];
  const notices: NotStartedNotice[] = [];
  for (const { ids, ...scope } of scopes.values()) {
    const claimed = await withTransactionRetry(() => prisma.$transaction(
      (tx) => claimNotStartedInScope(tx, scope, ids, now),
      { maxWait: 5000, timeout: 20000 },
    ));
    runIds.push(...claimed.runIds);
    notices.push(...claimed.notices);
  }
  const last = candidates.length === NOT_STARTED_SWEEP_LIMIT ? candidates.at(-1) : undefined;
  return { runIds, notices, ...(last ? { next: { at: last.createdAt, id: last.id } } : {}) };
}

async function claimNotStartedInScope(tx: Tx, scope: Scope, ids: string[], now: Date) {
  // The same scoped lock as delegation and the work reconciler: a turn cannot start, and the
  // request cannot wake, between this read and the claim.
  await lockWorkReservations(tx, scope);
  const candidates = await tx.task.findMany({
    where: { ...scope, id: { in: ids }, paused: false, workStopPending: false, notStartedNoticeAt: null,
      delegationState: { in: ["queued", "running"] } },
  });
  const runIds: string[] = [];
  const notices: NotStartedNotice[] = [];
  if (!candidates.length) return { runIds, notices };
  const [runs, siblingRows] = await Promise.all([
    tx.run.findMany({ where: { ...scope, taskId: { in: candidates.map((task) => task.id) } }, take: 500, select: RUN_SELECT }),
    tx.task.findMany({ where: { ...scope, OR: relatedTasksWhere(candidates) }, take: 500, select: SIBLING_SELECT }),
  ]);
  const { tasks, siblings } = await placeReservations(tx, scope, candidates, siblingRows);
  const holds = await readDispatchHolds(tx, scope, tasks, siblings);
  for (const task of tasks) {
    const taskRuns = runs.filter((run) => run.taskId === task.id);
    if (!task.parentTaskId || !delegatedWorkNotStarted(task, taskRuns, siblings, now, holds.get(task.id))) continue;
    const claim = await tx.task.updateMany({
      where: { id: task.id, ...scope, notStartedNoticeAt: null, paused: false, workStopPending: false },
      data: { notStartedNoticeAt: now },
    });
    if (claim.count !== 1) continue;
    const [parent, worker, workThread] = await Promise.all([
      tx.task.findFirst({ where: { id: task.parentTaskId, ...scope } }),
      tx.bot.findFirst({ where: { id: task.botId, ...scope }, select: { name: true } }),
      tx.thread.findFirst({ where: { id: task.threadId, ...scope }, select: { title: true } }),
    ]);
    if (!parent) continue;
    const parentThread = await tx.thread.findFirst({
      where: { id: parent.threadId, ...scope },
      select: { groupId: true, taskBotId: true },
    });
    const title = delegatedWorkTitle(task.prompt, workThread?.title);
    const workerName = worker?.name ?? "A Mico";
    const wakeRun = await wakeParentInTransaction(tx, scope, parent, { taskId: task.id, workerName, title });
    if (wakeRun) runIds.push(wakeRun);
    notices.push({
      ...scope,
      taskId: task.id,
      parentBotId: parent.botId,
      parentThreadId: parent.threadId,
      ...(parentThread?.groupId ? { groupId: parentThread.groupId }
        : parentThread?.taskBotId === parent.botId ? { taskConversation: true as const } : {}),
      workerName,
      ...(title ? { title } : {}),
      woke: Boolean(wakeRun),
    });
  }
  return { runIds, notices };
}

/** What the woken request reads after WORK_RETURN_MARKER: data about the stall, not new authorization. */
export function notStartedWakeNote(input: { taskId: string; workerName: string; title?: string }): string {
  const task = input.title ? ` (<task_title>${escapePromptData(input.title)}</task_title>)` : "";
  return `Delegated task ${input.taskId}${task} for <mico_name>${escapePromptData(input.workerName)}</mico_name> ` +
    "has not started after 10 minutes: no turn of it has begun, and it is not waiting for an away PC. " +
    "It stays queued and may still start. Do not wait silently: tell the person now, briefly, what has not " +
    "started and offer to do it yourself or to give it to another Mico. The person can stop, reassign or " +
    "cancel it under Waiting for replies; once it is cancelled it comes back to you. Read work_status before " +
    "acting and do not repeat finished work. Other assignments may still be on their way, so do not send a " +
    "final response yet.";
}

/**
 * Wakes the request that delegated the work once, through the work return it already uses, when
 * nothing else runs for it and it lives in the person's private conversation (the same rule as
 * a return while other work is pending). Returns the queued turn.
 */
async function wakeParentInTransaction(
  tx: Tx,
  scope: Scope,
  parent: { id: string; botId: string; threadId: string; prompt: string; parentTaskId: string | null;
    delegationState: string | null; paused: boolean; workStopPending: boolean; status: string },
  input: { taskId: string; workerName: string; title?: string },
): Promise<string | undefined> {
  if (parent.delegationState !== "waiting" || parent.paused || parent.workStopPending) return undefined;
  const [active, last, bot, thread] = await Promise.all([
    tx.run.count({ where: { taskId: parent.id, OR: [
      { status: { in: [...ACTIVE_RUN_STATUSES] } }, { leaseOwner: { not: null }, leaseExpiresAt: { gt: new Date() } },
    ] } }),
    tx.run.findFirst({ where: { taskId: parent.id }, orderBy: { createdAt: "desc" }, select: { status: true, routineId: true } }),
    tx.bot.findFirst({ where: { id: parent.botId, ...scope, archivedAt: null }, select: { id: true } }),
    tx.thread.findFirst({
      where: { id: parent.threadId, ...scope, groupId: null, externalConversationId: null, memberUserId: null, deleteAfter: null },
      select: { taskBotId: true, taskKey: true },
    }),
  ]);
  if (active || !bot || !thread || isSharedChannelThread(thread) || last?.routineId ||
      (last?.status === "cancelled" && parent.status !== "queued")) return undefined;
  const request = parent.prompt.split(WORK_RETURN_MARKER, 1)[0]!;
  const run = await tx.run.create({ data: { ...scope, botId: parent.botId, threadId: parent.threadId, taskId: parent.id,
    status: "queued", trigger: "task_return", clientNonce: `work-not-started:${input.taskId}` } });
  await tx.task.update({ where: { id: parent.id }, data: {
    status: "queued", delegationState: "running", returnRunId: run.id,
    ...(parent.parentTaskId ? { delegatedRunId: run.id } : {}),
    prompt: `${request}${WORK_RETURN_MARKER}\n${notStartedWakeNote(input)}`,
  } });
  return run.id;
}

/**
 * Whether a not-started notice is still true when its push goes out: claimed, still queued and no
 * turn of it has begun. The bot and thread are the request's, which the notice opens.
 */
export async function notStartedNoticeOpen(
  prisma: QueueReader,
  target: Scope & { taskId: string },
): Promise<boolean> {
  const task = await prisma.task.findFirst({
    where: { id: target.taskId, spaceId: target.spaceId, userId: target.userId, notStartedNoticeAt: { not: null },
      paused: false, workStopPending: false, delegationState: { in: ["queued", "running"] },
      runs: { none: { startedAt: { not: null } } } },
    select: QUEUE_TASK_SELECT,
  });
  if (!task) return false;
  const scope = { spaceId: target.spaceId, userId: target.userId };
  const related = relatedTasksWhere([task]);
  const [runs, siblingRows] = await Promise.all([
    prisma.run.findMany({ where: { ...scope, taskId: task.id }, orderBy: { createdAt: "desc" }, take: 200, select: RUN_SELECT }),
    related.length ? prisma.task.findMany({ where: { ...scope, OR: related }, take: 100, select: SIBLING_SELECT }) : [],
  ]);
  const { tasks, siblings } = await placeReservations(prisma, scope, [task], siblingRows);
  const placed = tasks[0]!;
  const holds = await readDispatchHolds(prisma, scope, tasks, siblings);
  return delegatedWorkNotStarted(placed, runs, siblings, new Date(), holds.get(placed.id));
}
