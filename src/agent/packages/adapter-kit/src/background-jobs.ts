import { z } from "zod";
import type {
  BackgroundJob,
  BackgroundJobExecution,
  BackgroundJobHandlers,
  BackgroundJobName,
  BackgroundJobPayloads,
} from "./types.js";

const payloadSchemas = {
  "run.continue": z.object({ runId: z.string().min(1) }),
  "routine.wakeup": z.object({
    routineId: z.string().min(1),
    scheduledFor: z.string().datetime({ offset: true }),
  }),
  "routine.retry": z.object({ runId: z.string().min(1) }),
  "computer.update": z.object({ updateId: z.string().min(1) }),
  "computer.sleep": z.object({ computerId: z.string().min(1) }),
  "computer.checkpoint": z.object({
    computerId: z.string().min(1),
    botId: z.string().min(1),
    runId: z.string().min(1).optional(),
  }),
  "computer.control-expire": z.object({
    computerId: z.string().min(1),
    leaseId: z.string().min(1),
  }),
  "skill.teaching-expire": z.object({ skillId: z.string().min(1) }),
  "call.expire": z.object({ threadId: z.string().min(1), callId: z.string().min(1) }),
  "plan.autostart": z.object({ runId: z.string().min(1) }),
  "history.compact": z.object({
    threadId: z.string().min(1),
    manual: z.object({
      generation: z.number().int().nonnegative(),
      nextSeq: z.number().int().nonnegative(),
      cursor: z.number().int().nullable(),
    }).optional(),
    idle: z.boolean().optional(),
  }),
  "memory.review": z.object({ threadId: z.string().min(1), followUp: z.enum(["review", "alert", "assist"]).optional() }),
  "thread.delete": z.object({ threadId: z.string().min(1) }),
  "messaging.deliver": z.object({ runId: z.string().min(1).optional() }),
  "messaging.credential-cleanup": z.object({
    installationId: z.string().min(1),
    ref: z.string().min(1),
  }),
  "cloud_agent.poll": z.object({ agentId: z.string().min(1) }),
  "t3_code.poll": z.object({ watchId: z.string().min(1) }),
  "webpush.deliver": z.object({ id: z.string().uuid() }),
  "push.receipt": z.object({
    userId: z.string().min(1),
    ticketId: z.string().min(1),
    tokenDigest: z.string().min(1),
  }),
} satisfies { [Name in BackgroundJobName]: z.ZodType<BackgroundJobPayloads[Name]> };

export function parseBackgroundJob(name: string, payload: unknown): BackgroundJob {
  if (!(name in payloadSchemas)) throw new Error(`Unknown background job: ${name}`);
  const typedName = name as BackgroundJobName;
  const parsed = payloadSchemas[typedName].parse(payload);
  return { name: typedName, payload: parsed } as BackgroundJob;
}

export async function dispatchBackgroundJob(
  handlers: BackgroundJobHandlers,
  name: string,
  payload: unknown,
  execution?: BackgroundJobExecution,
): Promise<void> {
  const job = parseBackgroundJob(name, payload);
  const handler = handlers[job.name] as (
    payload: typeof job.payload,
    execution?: BackgroundJobExecution,
  ) => Promise<void>;
  if (execution) await handler(job.payload, execution);
  else await handler(job.payload);
}

export function runJobKey(runId: string): string {
  return `run:${runId}`;
}

export function routineJobKey(routineId: string): string {
  return `routine:${routineId}`;
}

export function computerSleepJobKey(computerId: string): string {
  return `computer.sleep:${computerId}`;
}

export function computerCheckpointJobKey(computerId: string): string {
  return `computer.checkpoint:${computerId}`;
}

export function computerControlExpireJobKey(computerId: string, leaseId?: string): string {
  return leaseId
    ? `computer.control-expire:${computerId}:${leaseId}`
    : `computer.control-expire:${computerId}`;
}

export function skillTeachingExpireJobKey(skillId: string): string {
  return `skill.teaching-expire:${skillId}`;
}

export function runContinueJob(runId: string): BackgroundJob {
  return {
    name: "run.continue",
    payload: { runId },
    replaceKey: runJobKey(runId),
  };
}

export function routineWakeupJob(routineId: string, scheduledFor: Date): BackgroundJob {
  return {
    name: "routine.wakeup",
    payload: { routineId, scheduledFor: scheduledFor.toISOString() },
    availableAt: scheduledFor,
    replaceKey: routineJobKey(routineId),
  };
}

/** Keyed to the failed run, so a repeated enqueue keeps a single retry. */
export function routineRetryJob(runId: string, availableAt: Date): BackgroundJob {
  return {
    name: "routine.retry",
    payload: { runId },
    availableAt,
    replaceKey: `routine.retry:${runId}`,
  };
}

export function computerSleepJob(computerId: string, availableAt: Date): BackgroundJob {
  return {
    name: "computer.sleep",
    payload: { computerId },
    availableAt,
    replaceKey: computerSleepJobKey(computerId),
  };
}

/**
 * One copy per computer. `runId` is the turn that changed the PC: the Desktop only serves
 * unscoped file operations of a Mico running an isolated task for its primary run. A turn
 * queues it with `keepExisting` so a copy already running is never detached by a newer one
 * (the copy checks for newer runs when it ends); the copy itself replaces its own job to ask again.
 */
export function computerCheckpointJob(
  computerId: string,
  botId: string,
  availableAt: Date,
  options: { runId?: string; keepExisting?: boolean; replaceLockedBefore?: Date } = {},
): BackgroundJob {
  return {
    name: "computer.checkpoint",
    payload: { computerId, botId, ...(options.runId ? { runId: options.runId } : {}) },
    availableAt,
    replaceKey: computerCheckpointJobKey(computerId),
    ...(options.keepExisting ? { keepExisting: true } : {}),
    ...(options.replaceLockedBefore ? { replaceLockedBefore: options.replaceLockedBefore } : {}),
  };
}

export function computerControlExpireJob(
  computerId: string,
  leaseId: string,
  availableAt: Date,
): BackgroundJob {
  return {
    name: "computer.control-expire",
    payload: { computerId, leaseId },
    availableAt,
    replaceKey: computerControlExpireJobKey(computerId, leaseId),
  };
}

export function skillTeachingExpireJob(skillId: string, availableAt: Date): BackgroundJob {
  return {
    name: "skill.teaching-expire",
    payload: { skillId },
    availableAt,
    replaceKey: skillTeachingExpireJobKey(skillId),
  };
}

export function callExpireJob(threadId: string, callId: string, availableAt: Date): BackgroundJob {
  return {
    name: "call.expire",
    payload: { threadId, callId },
    availableAt,
    replaceKey: `call.expire:${callId}`,
  };
}

/** Presses Start on a run's plan card once its wait has passed, if nobody answered first. */
export function planAutoStartJob(runId: string, availableAt: Date): BackgroundJob {
  return {
    name: "plan.autostart",
    payload: { runId },
    availableAt,
    replaceKey: `plan.autostart:${runId}`,
  };
}

export function historyCompactJobKey(threadId: string): string {
  return `history.compact:${threadId}`;
}

/**
 * Each attempt runs a summarizer completion that can take up to the summarizer
 * timeout, so the job queue's default attempt count turns one permanently
 * failing thread into hours of paid retries. A few tries ride out transient
 * provider errors without storming.
 */
export const HISTORY_COMPACT_MAX_ATTEMPTS = 4;

export function messagingDeliverJob(runId?: string, availableAt?: Date): BackgroundJob {
  return {
    name: "messaging.deliver",
    payload: runId ? { runId } : {},
    replaceKey: `messaging.deliver:${runId ?? "drain"}`,
    ...(availableAt ? { availableAt } : {}),
  };
}

export function historyCompactJob(threadId: string, manual?: BackgroundJobPayloads["history.compact"]["manual"]): BackgroundJob {
  return {
    name: "history.compact",
    payload: { threadId, ...(manual ? { manual } : {}) },
    replaceKey: historyCompactJobKey(threadId),
    maxAttempts: manual ? 1 : HISTORY_COMPACT_MAX_ATTEMPTS,
  };
}

export function historyIdleCompactJobKey(threadId: string): string {
  return `history.compact.idle:${threadId}`;
}

/**
 * Compacts a large thread once it has stayed idle until `availableAt`
 * (specs/capacity-and-idle-compaction/spec.md). Its own key keeps it from delaying or replacing
 * a due compaction; every finished turn replaces it with a fresh snapshot, so a busy thread keeps
 * pushing it out. One attempt: the next idle period schedules another.
 */
export function historyIdleCompactJob(
  threadId: string,
  snapshot: NonNullable<BackgroundJobPayloads["history.compact"]["manual"]>,
  availableAt: Date,
): BackgroundJob {
  return {
    name: "history.compact",
    payload: { threadId, manual: snapshot, idle: true },
    replaceKey: historyIdleCompactJobKey(threadId),
    availableAt,
    maxAttempts: 1,
  };
}

/** A few tries ride out an Expo outage well inside the day it keeps receipts. */
export function pushReceiptJob(
  payload: BackgroundJobPayloads["push.receipt"],
  availableAt: Date,
): BackgroundJob {
  return { name: "push.receipt", payload, availableAt, maxAttempts: 8 };
}

export function cloudAgentPollJobKey(agentId: string): string {
  return `cloud_agent.poll:${agentId}`;
}

/** One pending check per watched T3 Code thread; a new send replaces its time. */
export function t3CodePollJob(watchId: string, availableAt?: Date): BackgroundJob {
  return {
    name: "t3_code.poll",
    payload: { watchId },
    replaceKey: `t3_code.poll:${watchId}`,
    maxAttempts: 1,
    ...(availableAt ? { availableAt } : {}),
  };
}

export function cloudAgentPollJob(
  payload: BackgroundJobPayloads["cloud_agent.poll"],
  availableAt?: Date,
): BackgroundJob {
  return {
    name: "cloud_agent.poll",
    payload,
    replaceKey: cloudAgentPollJobKey(payload.agentId),
    ...(availableAt ? { availableAt } : {}),
  };
}

/** One pending removal per thread; deleting again after an undo replaces its time. */
export function threadDeleteJob(threadId: string, availableAt: Date): BackgroundJob {
  return {
    name: "thread.delete",
    payload: { threadId },
    availableAt,
    replaceKey: `thread.delete:${threadId}`,
  };
}

export function followUpJob(threadId: string, followUp: "review" | "alert" | "assist", availableAt: Date): BackgroundJob {
  return { name: "memory.review", payload: { threadId, followUp }, availableAt,
    replaceKey: `follow-up:${followUp}:${threadId}`, maxAttempts: 3 };
}
export function memoryReviewJob(threadId:string,availableAt?:Date):BackgroundJob{return {name:"memory.review",payload:{threadId},replaceKey:`memory.review:${threadId}`,maxAttempts:1,...(availableAt?{availableAt}:{})};}
