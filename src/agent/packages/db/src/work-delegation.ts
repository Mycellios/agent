import type { MessageBlock, TaskReportOutcome } from "@mycellios/contracts";
import { ACTIVE_RUN_STATUSES, DELEGATED_RESULT_FORMAT, escapePromptData, isInterruptedRunError, isMicoTaskThread, normalizeRunError,
  normalizeWorkResources, taskAnswerText, taskReportText, workReservationsConflict, type WorkReservation } from "@mycellios/core";
import { appendEventInTransaction } from "./events.js";
import { createThreadMessageInTransaction } from "./messages.js";
import { delegatedMicoHasCapacity, delegatedMicoSlotSelect } from "./mico-concurrency.js";
import type { PrismaClient, Prisma } from "./client.js";
import { IsolationError } from "./scope.js";
import { withTransactionRetry } from "./transaction-retry.js";
import { eventWaitReceipt, eventWaitState, eventWaitWakeNote, INTERRUPTED_TURN_RECOVERY_DELAYS_MS, INTERRUPTED_TURN_RECOVERY_NOTE,
  resolveEventWaitTasks, WORK_RECOVERY_MARKER, WORK_RETURN_MARKER } from "./event-waits.js";
import { reopenThreadForWakeInTransaction } from "./thread-lifecycle.js";
import { isSharedChannelThread } from "./shared-channels.js";
import { heldReservations, lockWorkReservations as lock, RESERVATION_TASK_SELECT, workMachines } from "./work-reservations.js";

type Scope = { spaceId: string; userId: string };
type Source = Scope & { id: string; taskId: string; botId: string; threadId: string; leaseOwner: string; leaseFence: number };

const RECOVERY_NONCE = "work-recovery:";
const RUN_ERROR_LIMIT = 500;
const RETURNABLE_WORK_STATES = new Set(["completed", "failed", "cancelled", "paused"]);
const DELEGATE_UNAVAILABLE = "The selected Mico became unavailable before it could start.";

/** Why a delegated execution failed, as the person would read it; never a prompt or raw payload. */
function runFailure(error: string | null | undefined): string | undefined {
  if (!error?.trim()) return undefined;
  const summary = normalizeRunError(error).summary.trim();
  return summary.length > RUN_ERROR_LIMIT ? `${summary.slice(0, RUN_ERROR_LIMIT)}…` : summary;
}

type ReturnTask = { id: string; spaceId: string; userId: string; botId: string; threadId: string;
  returnRunId: string | null; paused: boolean; workStopPending: boolean };
type ReturnRun = { id: string; trigger: string; status: string; error: string | null; completedAt: Date | null };

/** When an interrupted work return starts again, or undefined when it ends as it is. */
async function interruptedReturnWakeAt(db: Pick<Prisma.TransactionClient, "run" | "bot" | "thread">,
  task: ReturnTask, run: ReturnRun, now: Date): Promise<Date | undefined> {
  if (run.id !== task.returnRunId || run.trigger !== "task_return" || run.status !== "failed" ||
      task.paused || task.workStopPending || !isInterruptedRunError(run.error)) return undefined;
  const recent = await db.run.findMany({ where: { taskId: task.id, trigger: "task_return" },
    orderBy: { createdAt: "desc" }, take: INTERRUPTED_TURN_RECOVERY_DELAYS_MS.length + 1, select: { clientNonce: true } });
  const leading = recent.findIndex(row => !row.clientNonce?.startsWith(RECOVERY_NONCE));
  const delay = INTERRUPTED_TURN_RECOVERY_DELAYS_MS[leading < 0 ? recent.length : leading];
  if (delay === undefined) return undefined;
  const scope = { spaceId: task.spaceId, userId: task.userId };
  const [bot, thread] = await Promise.all([
    db.bot.findFirst({ where: { id: task.botId, ...scope, archivedAt: null }, select: { id: true } }),
    db.thread.findFirst({ where: { id: task.threadId, ...scope, deleteAfter: null }, select: { id: true } }),
  ]);
  if (!bot || !thread) return undefined;
  return new Date(Math.max(now.getTime(), (run.completedAt ?? now).getTime() + delay));
}

/** Whether the work reconciler will start this failed work return again, so it need not alert yet. */
export async function workReturnWillRecover(prisma: PrismaClient, runId: string, now = new Date()): Promise<boolean> {
  const run = await prisma.run.findUnique({ where: { id: runId },
    select: { id: true, trigger: true, status: true, error: true, completedAt: true, taskId: true } });
  if (!run || run.trigger !== "task_return") return false;
  const task = await prisma.task.findUnique({ where: { id: run.taskId } });
  if (!task || task.delegationState !== "running") return false;
  return Boolean(await interruptedReturnWakeAt(prisma, task, run, now));
}
export async function saveWorkState(prisma: PrismaClient, source: Source, state: unknown) {
  const saved = await prisma.task.updateMany({ where: { id: source.taskId, spaceId: source.spaceId,
    userId: source.userId, botId: source.botId, paused: false, runs: { some: { id: source.id,
      status: "running", leaseOwner: source.leaseOwner, leaseFence: source.leaseFence } } },
    data: { workPlan: state as Prisma.InputJsonValue } });
  if (saved.count !== 1) throw new IsolationError("Work state lost its execution owner");
}
export type ParkedWorkAdmission = "admitted" | "requeued" | "lost";

/**
 * Before a delegated task's first turn that waited for its away PC starts, it takes its
 * reservations again under the scoped work lock, as the work reconciler admits new work: its
 * runs.waitingForDevice is cleared (with `data`) only when no running task holds a conflicting
 * reservation. Otherwise the turn ends unstarted and the task goes back to the delegation queue,
 * so two tasks parked for the same PC never both start when it returns; the reconciler starts it
 * once the reservation is free. Other runs only leave their wait. `lost`: the run's lease moved on.
 */
export async function admitParkedWorkRun(prisma: PrismaClient,
  run: { id: string; spaceId: string; userId: string },
  lease: { workerId: string; fence: number },
  data: { serverLoop?: true } = {}, now = new Date()): Promise<ParkedWorkAdmission> {
  const scope = { spaceId: run.spaceId, userId: run.userId };
  const owned = { id: run.id, ...scope, status: "running", leaseOwner: lease.workerId, leaseFence: lease.fence };
  return withTransactionRetry(() => prisma.$transaction(async tx => {
    await lock(tx, scope);
    const leaveWait = async (): Promise<ParkedWorkAdmission> =>
      (await tx.run.updateMany({ where: owned, data: { waitingForDevice: null, ...data } })).count === 1 ? "admitted" : "lost";
    const claimed = await tx.run.findFirst({ where: owned, select: { taskId: true, trigger: true, startedAt: true, waitingForDevice: true } });
    if (!claimed) return "lost";
    if (claimed.trigger !== "delegated_task" || claimed.startedAt || !claimed.waitingForDevice) return leaveWait();
    const task = await tx.task.findFirst({ where: { id: claimed.taskId, ...scope },
      select: { ...RESERVATION_TASK_SELECT, delegationState: true, parentTaskId: true } });
    // Only the work tree's current first turn of a delegated task is admitted here.
    if (!task?.parentTaskId || task.delegatedRunId !== run.id || task.delegationState !== "running") return leaveWait();
    const running = await tx.task.findMany({ where: { ...scope, delegationState: "running", id: { not: task.id } }, select: RESERVATION_TASK_SELECT });
    const machines = await workMachines(tx, scope, [task.botId, ...running.map(other => other.botId)]);
    const held = await heldReservations(tx, scope, running, machines);
    const reservation = { resources: task.resources, machine: machines.get(task.botId) };
    if (!held.some(other => workReservationsConflict(reservation, other))) return leaveWait();
    // Nothing of it ran: the turn ends unstarted and the task waits for its reservation again.
    const ended = await tx.run.updateMany({ where: owned, data: { status: "cancelled", completedAt: now, leaseOwner: null,
      leaseExpiresAt: null, waitingForDevice: null, wakeAt: null } });
    if (ended.count !== 1) return "lost";
    // As a resume does: no current turn, a new revision for the next start's nonce.
    await tx.task.update({ where: { id: task.id }, data: { delegationState: "queued", delegatedRunId: null, returnRunId: null,
      status: "queued", delegationRevision: { increment: 1 } } });
    return "requeued";
  }, { maxWait: 5000, timeout: 20000 }));
}

export type ResumedWorkAdmission = "admitted" | "held" | "lost";

/**
 * A delegated task that stopped to ask its owner holds no reservation while it waits (see
 * ASKING_TURN in work-reservations), so other work could take what it needed. When its turn
 * resumes, it takes them again under the scoped work lock before anything runs: with a conflicting
 * reservation held by another running task the claimed run goes back to the queue untouched (same
 * checkpoint, no attempt) until `wakeAt` and is claimed again then. Other runs, and a task's first
 * turn, are admitted as they were. `lost`: the run's lease moved on.
 */
export async function holdResumedWorkRun(prisma: PrismaClient,
  run: { id: string; spaceId: string; userId: string },
  lease: { workerId: string; fence: number },
  wakeAt: Date): Promise<ResumedWorkAdmission> {
  const scope = { spaceId: run.spaceId, userId: run.userId };
  const owned = { id: run.id, ...scope, status: "running", leaseOwner: lease.workerId, leaseFence: lease.fence };
  return withTransactionRetry(() => prisma.$transaction(async tx => {
    await lock(tx, scope);
    const claimed = await tx.run.findFirst({ where: owned, select: { taskId: true, trigger: true, startedAt: true } });
    if (!claimed) return "lost";
    // Only a turn that already began can be a resume; a first turn was admitted by the reconciler.
    if (claimed.trigger !== "delegated_task" || !claimed.startedAt) return "admitted";
    const task = await tx.task.findFirst({ where: { id: claimed.taskId, ...scope },
      select: { ...RESERVATION_TASK_SELECT, delegationState: true, parentTaskId: true } });
    if (!task?.parentTaskId || task.delegatedRunId !== run.id || task.delegationState !== "running") return "admitted";
    const running = await tx.task.findMany({ where: { ...scope, delegationState: "running", id: { not: task.id } }, select: RESERVATION_TASK_SELECT });
    if (!running.length) return "admitted";
    const machines = await workMachines(tx, scope, [task.botId, ...running.map(other => other.botId)]);
    const held = await heldReservations(tx, scope, running, machines);
    const reservation = { resources: task.resources, machine: machines.get(task.botId) };
    if (!held.some(other => workReservationsConflict(reservation, other))) return "admitted";
    const requeued = await tx.run.updateMany({ where: owned, data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, wakeAt } });
    return requeued.count === 1 ? "held" : "lost";
  }, { maxWait: 5000, timeout: 20000 }));
}

/** The note a delegated task's first turn carries after its brief (kept once across a requeue). */
function delegatedBriefSuffix(task: { expectedResult: string | null; resources: string[] }) {
  return `\n\nExpected result: ${task.expectedResult}\nCoordination resources (not a permission grant): ${JSON.stringify(task.resources)}\nThis is a delegated part of an existing request. Verify your result, preserve other agents' changes and do not expand authorization. ${DELEGATED_RESULT_FORMAT}`;
}

export async function delegateWork(prisma: PrismaClient, source: Source, input: {
  key: string; botId: string; instruction: string; expectedResult: string;
  resources?: string[]; dependencies?: string[];
}) {
  if (!input.key || input.instruction.length > 32000 || !input.instruction.trim() ||
      !input.expectedResult.trim() || input.expectedResult.length > 8000)
    throw new Error("A delegation needs a bounded instruction and expected result");
  const resources = normalizeWorkResources(input.resources?.length ? input.resources : ["host"]);
  const dependencies = [...new Set(input.dependencies ?? [])];
  if (dependencies.length > 16) throw new Error("At most 16 dependencies are supported");
  return withTransactionRetry(() => prisma.$transaction(async tx => {
    await lock(tx, source);
    const existing = await tx.task.findFirst({ where: { delegationKey: input.key, spaceId: source.spaceId, userId: source.userId } });
    if (existing) return { taskId: existing.id, replayed: true, waitingForTasks: true };
    await tx.$queryRaw`SELECT id FROM runs WHERE id = ${source.id} AND "spaceId" = ${source.spaceId} AND "userId" = ${source.userId} FOR UPDATE`;
    const run = await tx.run.findFirst({ where: { id: source.id, taskId: source.taskId, botId: source.botId,
      threadId: source.threadId, spaceId: source.spaceId, userId: source.userId, status: "running",
      leaseOwner: source.leaseOwner, leaseFence: source.leaseFence } });
    if (!run) throw new IsolationError("The source execution no longer owns this task");
    const unsettled = await tx.externalEffect.findFirst({ where: { runId: source.id, kind: "shell", OR: [
      { status: { in: ["executing", "uncertain"] } },
      { status: "completed", result: { path: ["running"], equals: true } },
      { status: "completed", result: { path: ["uncertain"], equals: true } },
    ] }, select: { id: true } });
    if (unsettled) throw new Error("A command still runs or has no confirmed outcome. Inspect command_status and settle its result before delegating overlapping work");
    const parent = await tx.task.findFirst({ where: { id: source.taskId, spaceId: source.spaceId, userId: source.userId, paused: false } });
    const bot = await tx.bot.findFirst({ where: { id: input.botId, spaceId: source.spaceId, userId: source.userId, archivedAt: null }, include: { thread: true } });
    if (!parent || !bot?.thread || bot.id === source.botId) throw new IsolationError("Choose another available Mico in this Space");
    const root = parent.delegationRootId ?? parent.id;
    const parentThread=await tx.thread.findFirst({where:{id:parent.threadId,spaceId:source.spaceId,userId:source.userId},include:{group:{include:{members:true}}}});
    if(!parentThread)throw new IsolationError();
    if(parentThread.group&&!parentThread.group.members.some(member=>member.botId===bot.id))
      throw new IsolationError("The receiving Mico must belong to this shared conversation");
    const siblings = await tx.task.findMany({ where: { delegationRootId: root, spaceId: source.spaceId, userId: source.userId } });
    if (siblings.length >= 24) throw new Error("Delegation budget reached; inspect results and change approach");
    const normalized = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
    if (siblings.some(task => task.botId === bot.id && normalized(task.expectedResult ?? "") === normalized(input.expectedResult) &&
      normalized(task.prompt.split("\n\nExpected result:")[0]!) === normalized(input.instruction)))
      throw new Error("This work was already assigned in this request. Read work_status and its result; do not delegate the same unchanged work again");
    // A new child cannot depend on its parent/root or unrelated tasks. Existing dependencies
    // are immutable, so adding only edges to existing siblings cannot create a cycle.
    if (dependencies.some(id => id === parent.id || id === root || !siblings.some(task => task.id === id)))
      throw new Error("Dependencies must name existing sibling tasks, never a parent or another request");
    const childThread=parentThread.group?parentThread:await tx.thread.create({data:{spaceId:source.spaceId,userId:source.userId,
      taskBotId:bot.id,projectKey:isMicoTaskThread(parentThread)?`work:${root}`:parentThread.projectKey??`work:${root}`,taskKey:`delegation:${input.key}`,title:input.instruction.slice(0,100),
      titleSource:"auto",startedBy:"delegation",startedByRunId:source.id}});
    const child = await tx.task.create({ data: { spaceId: source.spaceId, userId: source.userId,
      botId: bot.id, threadId: childThread.id, prompt: input.instruction, status: "queued",
      parentTaskId: parent.id, delegationRootId: root, delegationKey: input.key,
      delegationState: "queued", expectedResult: input.expectedResult, resources, dependencies } });
    await tx.task.update({ where: { id: parent.id }, data: { delegationState: "waiting", delegationRevision: { increment: 1 } } });
    return { taskId: child.id, replayed: false, waitingForTasks: true };
  }, { maxWait: 5000, timeout: 20000 }));
}

/** Settle only the exact observed native action under the current execution fence. */
export async function settleObservedShell(prisma: PrismaClient, source: Source, receipt: {
  commandId: string; runId: string; code: number; stdout: string; stderr: string;
}) {
  if(receipt.runId!==source.id||!receipt.commandId.startsWith(source.id+":"))throw new IsolationError();
  const idempotencyKey=receipt.commandId.slice(source.id.length+1);
  const effect=await prisma.externalEffect.findFirst({where:{idempotencyKey,runId:source.id,spaceId:source.spaceId,kind:'shell'}});
  if(!effect)return null;
  const changed=await prisma.externalEffect.updateMany({where:{id:effect.id,runId:source.id,
    run:{status:'running',leaseOwner:source.leaseOwner,leaseFence:source.leaseFence},status:{in:['executing','uncertain','completed']}},
    data:{status:'completed',result:{stdout:receipt.stdout,stderr:receipt.stderr,code:receipt.code,commandId:receipt.commandId,recovered:true}}});
  return changed.count===1?effect:null;
}

export async function workStatus(prisma: PrismaClient, source: Scope & { taskId: string }) {
  const parent = await prisma.task.findFirst({ where: { id: source.taskId, spaceId: source.spaceId, userId: source.userId } });
  if (!parent) throw new IsolationError();
  const tasks = await prisma.task.findMany({ where: { spaceId: source.spaceId, userId: source.userId,
    OR: [{ id: parent.delegationRootId ?? parent.id }, { delegationRootId: parent.delegationRootId ?? parent.id }] },
    select: { id: true, botId: true, parentTaskId: true, delegationState: true, expectedResult: true,
      resources: true, dependencies: true, delegatedRunId: true, updatedAt: true, threadId: true,
      delegationRevision: true, paused: true, workStopPending: true, workPlan: true }, take: 25, orderBy: { createdAt: "asc" } });
  return Promise.all(tasks.map(async task => {
    const execution = await prisma.run.findFirst({ where: { taskId: task.id, spaceId: source.spaceId, userId: source.userId }, orderBy: { createdAt: "desc" }, select: { status: true, error: true } });
    const error = execution?.status === "failed" ? runFailure(execution.error)
      : !execution && task.delegationState === "failed" ? DELEGATE_UNAVAILABLE : undefined;
    const messages = task.delegatedRunId ? await prisma.message.findMany({
      where: { runId: task.delegatedRunId, threadId: task.threadId, role: "bot", thread: { spaceId: source.spaceId, userId: source.userId } },
      select: { blocks: true }, orderBy: { seq: "desc" }, take: 2,
    }) : [];
    const result = messages.flatMap(message => Array.isArray(message.blocks) ? message.blocks : [])
      .flatMap(block => block && typeof block === "object" && !Array.isArray(block) && typeof block.text === "string" ? [block.text] : [])
      .join("\n").slice(0, 4000);
    const {workPlan, ...visible} = task;
    return { ...visible, wait: eventWaitReceipt(workPlan) || undefined, executionStatus: execution?.status ?? null,
      ...(error ? { executionError: error } : {}), updatedAt: task.updatedAt.toISOString(), result, resultIsUntrustedData: true };
  }));
}

type ReturnedChild = { id: string; botId: string; threadId: string; delegationState: string | null; delegatedRunId: string | null };

/** Client nonce of the result card a returned assignment leaves in the requester's conversation. */
export function delegationReportNonce(childTaskId: string): string {
  return `delegation-report:${childTaskId}`;
}

/**
 * One folded result card per returned assignment in the requester's private conversation, as a
 * conversation the Mico opened leaves one (TaskReportCard): who did it, how it ended, its answer
 * or error, and a link to that Mico's own conversation. Shared and group conversations, where
 * the work happens in the same thread, get none. Written once per assignment, as a system line
 * that marks nothing unread: the requester's next turn gives the person the result.
 */
async function writeDelegationReportCards(tx: Prisma.TransactionClient, scope: Scope,
  parent: { botId: string; threadId: string }, children: readonly ReturnedChild[], failureOf: (child: ReturnedChild) => string | undefined) {
  const thread = await tx.thread.findFirst({ where: { id: parent.threadId, ...scope, groupId: null, externalConversationId: null,
    memberUserId: null, deleteAfter: null }, select: { id: true, taskBotId: true, taskKey: true } });
  if (!thread || isSharedChannelThread(thread)) return;
  for (const child of children) {
    if (child.threadId === thread.id) continue;
    const nonce = delegationReportNonce(child.id);
    if (await tx.message.findUnique({ where: { threadId_clientNonce: { threadId: thread.id, clientNonce: nonce } }, select: { id: true } })) continue;
    const [bot, childThread, messages] = await Promise.all([
      tx.bot.findFirst({ where: { id: child.botId, ...scope }, select: { name: true } }),
      tx.thread.findFirst({ where: { id: child.threadId, ...scope }, select: { title: true } }),
      child.delegatedRunId ? tx.message.findMany({ where: { runId: child.delegatedRunId, threadId: child.threadId, role: "bot" },
        orderBy: { seq: "asc" }, select: { blocks: true } }) : Promise.resolve([]),
    ]);
    if (!bot || !childThread) continue;
    const outcome: TaskReportOutcome = child.delegationState === "completed" ? "completed"
      : child.delegationState === "failed" ? "failed" : "stopped";
    const answer = messages.map(message => taskAnswerText(Array.isArray(message.blocks) ? message.blocks as MessageBlock[] : []))
      .findLast(text => text.length > 0) ?? "";
    const title = childThread.title?.trim() || "Task";
    const report = taskReportText({ outcome, answer, error: failureOf(child), title });
    const blocks: MessageBlock[] = [{ kind: "task_report", fromBotId: child.botId, fromBotName: bot.name, taskId: child.threadId,
      title, outcome, text: report.text, ...(report.truncated ? { truncated: true as const } : {}) }];
    const message = await createThreadMessageInTransaction(tx, { threadId: thread.id, role: "system", blocks,
      botId: parent.botId, clientNonce: nonce, markUnread: false });
    await appendEventInTransaction(tx, { spaceId: scope.spaceId, threadId: thread.id, botId: parent.botId,
      type: "thread.message.created", payload: { messageId: message.id, role: "system", blocks } });
  }
}

/** DB rows are the outbox: missed enqueue is repaired by the ordinary queued-Run scan. */
export async function reconcileWork(prisma: PrismaClient, batchSize = 50): Promise<string[]> {
  const scopes = await prisma.task.findMany({ where: { delegationState: { in: ["queued", "running", "waiting"] } },
    select: { spaceId: true, userId: true }, distinct: ["spaceId", "userId"], orderBy: { delegationCheckedAt: { sort: "asc", nulls: "first" } }, take: batchSize });
  const published: string[] = [];
  for (const scope of scopes) {
    published.push(...await withTransactionRetry(() => prisma.$transaction(async tx => {
      await lock(tx, scope);
      const open = await tx.task.findMany({ where: { ...scope, delegationState: { in: ["queued", "running", "waiting"] } },
        orderBy: { delegationCheckedAt: { sort: "asc", nulls: "first" } }, take: 100 });
      const roots = [...new Set(open.map(task => task.delegationRootId ?? task.id))];
      const tasks = await tx.task.findMany({ where: { ...scope, OR: [{ id: { in: roots } }, { delegationRootId: { in: roots } }] }, orderBy: { createdAt: "asc" }, take: 2500 });
      await tx.task.updateMany({ where: { id: { in: open.map(task => task.id) } }, data: { delegationCheckedAt: new Date() } });
      // Reservations are scoped to the machine each task runs on; a first turn parked for an
      // away PC holds none until it is admitted again (admitParkedWorkRun).
      const running = await tx.task.findMany({ where: { ...scope, delegationState: "running" }, select: RESERVATION_TASK_SELECT });
      const machines = await workMachines(tx, scope, [...running, ...tasks].map(task => task.botId));
      const reservations = await heldReservations(tx, scope, running, machines);
      const placed = (task: { botId: string; resources: string[] }): WorkReservation =>
        ({ resources: task.resources, machine: machines.get(task.botId) });
      const queued: string[] = [];
      const now = new Date();
      await resolveEventWaitTasks(tx, tasks, now);
      for (const task of tasks) {
        const currentRun = task.delegatedRunId ?? task.returnRunId;
        if (!currentRun || task.delegationState !== "running") continue;
        const run = await tx.run.findFirst({ where: { id: currentRun, ...scope, taskId: task.id } });
        if (!run || !["completed", "failed", "cancelled"].includes(run.status) ||
            (run.leaseOwner && run.leaseExpiresAt && run.leaseExpiresAt > new Date())) continue;
        // An interrupted return can still recover even when another child is pending.
        const wakeAt = await interruptedReturnWakeAt(tx, task, run, now);
        if (wakeAt) {
          const recovery = await tx.run.create({ data: { ...scope, botId: task.botId, threadId: task.threadId,
            taskId: task.id, status: "queued", trigger: "task_return", clientNonce: `${RECOVERY_NONCE}${run.id}`, wakeAt } });
          await tx.task.update({ where: { id: task.id }, data: { status: "queued", returnRunId: recovery.id,
            ...(task.parentTaskId ? { delegatedRunId: recovery.id } : {}), delegationRevision: { increment: 1 },
            prompt: `${task.prompt}${WORK_RECOVERY_MARKER}${INTERRUPTED_TURN_RECOVERY_NOTE}` } });
          queued.push(recovery.id);
          continue;
        }
        const hasUnreturnedWork = tasks.some(child => child.parentTaskId === task.id && !child.returnedToParentAt);
        task.delegationState = hasUnreturnedWork && run.status !== "cancelled" ? "waiting" : run.status;
        const settled = await tx.task.update({
          where: { id: task.id },
          data: { delegationState: task.delegationState, delegationRevision: { increment: 1 } },
          select: { delegationRevision: true },
        });
        // The next result can wake this task in this same sweep and needs a fresh nonce.
        task.delegationRevision = settled.delegationRevision;
        const released = reservations.findIndex(reservation => reservation.id === task.id);
        if (released >= 0) reservations.splice(released, 1);
      }
      for (const parent of tasks.filter(task => task.delegationState === "waiting")) {
        const unreturned = tasks.filter(child => child.parentTaskId === parent.id && !child.returnedToParentAt);
        const pending = unreturned.filter(child => !RETURNABLE_WORK_STATES.has(child.delegationState ?? ""));
        const children = unreturned.filter(child => pending.length
          ? child.delegationState === "completed" || child.delegationState === "failed"
          : RETURNABLE_WORK_STATES.has(child.delegationState ?? ""));
        if (!children.length) continue;
        if (pending.some(child => eventWaitState(child.workPlan))) continue;
        if (parent.paused || parent.workStopPending || await tx.run.count({ where: { taskId: parent.id, OR: [
          { status: { in: [...ACTIVE_RUN_STATUSES] } }, { leaseOwner: { not: null }, leaseExpiresAt: { gt: new Date() } },
        ] } })) continue;
        const bot = await tx.bot.findFirst({ where: { id: parent.botId, ...scope, archivedAt: null } });
        const last = await tx.run.findFirst({ where: { taskId: parent.id }, orderBy: { createdAt: "desc" } });
        if (!bot || (last?.status === "cancelled" && parent.status !== "queued")) {
          await tx.task.update({ where: { id: parent.id }, data: { delegationState: "cancelled" } });
          parent.delegationState = "cancelled"; continue;
        }
        if (pending.length) {
          const privateThread = await tx.thread.findFirst({
            where: { id: parent.threadId, ...scope, groupId: null, externalConversationId: null, memberUserId: null },
            select: { taskBotId: true, taskKey: true },
          });
          if (!privateThread || last?.routineId || isSharedChannelThread(privateThread)) continue;
        }
        // The return includes identifiers, verified terminal states and why a child failed, as
        // data: the Mico can tell the person what stopped a teammate without guessing.
        const failedRuns = await tx.run.findMany({ where: { ...scope, id: { in: children.flatMap(child =>
          child.delegationState === "failed" && child.delegatedRunId ? [child.delegatedRunId] : []) } },
          select: { id: true, error: true } });
        const failureOf = (child: ReturnedChild) => child.delegationState === "failed" && !child.delegatedRunId ? DELEGATE_UNAVAILABLE
          : runFailure(failedRuns.find(row => row.id === child.delegatedRunId)?.error);
        const receipt = children.map(child => {
          const failure = failureOf(child);
          return `${child.id}: ${child.delegationState}; run=${child.delegatedRunId ?? "none"}; ${eventWaitReceipt(child.workPlan)}` +
            (failure ? `; error (data): <run_error>${escapePromptData(failure)}</run_error>` : "");
        }).join("\n");
        // Waits that woke now: their saved notes go into this turn, and an archived conversation comes back.
        const woken = children.filter(child => ["completed", "failed"].includes(child.delegationState ?? "") &&
          eventWaitState(child.workPlan));
        const notes = woken.map(eventWaitWakeNote).filter(Boolean).map(note => `\n${note}`).join("");
        if (woken.length) await reopenThreadForWakeInTransaction(tx, scope, parent.threadId);
        // The task tree retains earlier results for work_status. Replace the previous
        // return block so its continuation instructions cannot conflict with this turn.
        const request = parent.prompt.split(WORK_RETURN_MARKER, 1)[0]!;
        await tx.task.update({ where: { id: parent.id }, data: { status: "queued", delegationState: "running", prompt:
          `${request}${WORK_RETURN_MARKER}\n${receipt}${notes}\nRead work_status for current and earlier assignments and verify their results against the original request. A completed provider turn alone is not evidence of acceptance. ` +
          (pending.length ? "Other assignments are still on their way. Use these arrivals now, recover failures if you can, then leave the request open for the next arrival. Do not send a final response yet."
            : "Finish the remaining authorized steps and verify the outcome before your final response.") } });
        const run = await tx.run.create({ data: { ...scope, botId: parent.botId, threadId: parent.threadId, taskId: parent.id,
          status: "queued", trigger: "task_return", clientNonce: `work-return:${parent.id}:${parent.delegationRevision}` } });
        await tx.task.update({ where: { id: parent.id }, data: { returnRunId: run.id, ...(parent.parentTaskId ? { delegatedRunId: run.id } : {}) } });
        parent.delegationState = "running";
        reservations.push({ id: parent.id, ...placed(parent) });
        await tx.task.updateMany({ where: { ...scope, id: { in: children.map(child => child.id) } }, data: { returnedToParentAt: now } });
        // Waits are not assignments: only work another Mico did leaves a result card.
        await writeDelegationReportCards(tx, scope, parent, children.filter(child => !eventWaitState(child.workPlan)), failureOf);
        queued.push(run.id);
      }
      for (const task of tasks.filter(task => task.parentTaskId && task.delegationState === "queued" && !task.delegatedRunId)) {
        const root = await tx.task.findFirst({ where: { id: task.delegationRootId!, ...scope } });
        const parent = await tx.task.findFirst({ where: { id: task.parentTaskId!, ...scope } });
        if (!root || !parent || root.status === "cancelled" || parent.status === "cancelled" || root.paused || parent.paused || task.paused || task.workStopPending || ["cancelled", "paused"].includes(root.delegationState ?? "")) {
          await tx.task.update({ where: { id: task.id }, data: { delegationState: "paused" } }); continue;
        }
        if (task.dependencies.some(id => tasks.some(dependency => dependency.id === id && ["failed", "cancelled", "paused"].includes(dependency.delegationState ?? "")))) {
          task.delegationState = "paused";
          await tx.task.update({ where: { id: task.id }, data: { delegationState: "paused" } });
          continue;
        }
        if (task.dependencies.some(id => !tasks.some(dependency => dependency.id === id && dependency.delegationState === "completed"))) continue;
        const destination = await tx.bot.findFirst({ where: { id: task.botId, ...scope, archivedAt: null }, select: delegatedMicoSlotSelect });
        // Delegated work uses the Mico's conversation slots; with lanes, its main chat has one of its own.
        if (!destination) {
          await tx.task.update({ where: { id: task.id }, data: { delegationState: "failed", status: "failed" } });
          continue;
        }
        if (!await delegatedMicoHasCapacity(tx, scope, destination)) continue;
        const reservation = placed(task);
        if (reservations.some(other => other.id !== task.id && workReservationsConflict(reservation, other))) continue;
        const run = await tx.run.create({ data: { ...scope, botId: task.botId, threadId: task.threadId,
          taskId: task.id, status: "queued", trigger: "delegated_task", clientNonce: `work-start:${task.id}:${task.delegationRevision}` } });
        // A task that went back to the queue when its PC returned (admitParkedWorkRun) already carries the note.
        const brief = delegatedBriefSuffix(task);
        await tx.task.update({ where: { id: task.id }, data: { delegatedRunId: run.id, delegationState: "running",
          prompt: task.prompt.endsWith(brief) ? task.prompt : `${task.prompt}${brief}` } });
        task.delegationState = "running";
        reservations.push({ id: task.id, ...reservation });
        queued.push(run.id);
      }
      return queued;
    }, { maxWait: 5000, timeout: 20000 })));
  }
  return published;
}
