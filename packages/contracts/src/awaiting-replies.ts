import * as z from "zod";
import { Id, IsoDate } from "./ids.js";

/**
 * Where one recipient of a Mico's request stands, as the "Waiting for replies" list shows it:
 * asked (its turn has not started), working, needs_you (it waits on the person), replied,
 * failed or stopped. The last three are settled.
 */
export const AwaitingReplyStateSchema = z.enum([
  "asked",
  "working",
  "needs_you",
  "replied",
  "failed",
  "stopped",
]);
export type AwaitingReplyState = z.infer<typeof AwaitingReplyStateSchema>;

export const AwaitingReplyRecipientSchema = z.object({
  botId: Id,
  name: z.string(),
  state: AwaitingReplyStateSchema,
});
export type AwaitingReplyRecipient = z.infer<typeof AwaitingReplyRecipientSchema>;

/** One request of a Mico's main chat that waits (or waited) for answers from other Micos. */
export const AwaitingReplyRequestSchema = z.object({
  requestId: Id,
  /** A group the request was sent to with send_to_group; absent for a direct message. */
  groupId: Id.optional(),
  groupName: z.string().optional(),
  createdAt: IsoDate,
  /** Every recipient answered, failed or was stopped. */
  settled: z.boolean(),
  recipients: z.array(AwaitingReplyRecipientSchema),
});
export type AwaitingReplyRequest = z.infer<typeof AwaitingReplyRequestSchema>;

/**
 * Where delegated work stands: queued for start or retry, waiting for its PC,
 * working, awaiting the person, held by work or capacity, or stopped.
 */
export const AwaitingWorkStateSchema = z.enum([
  "queued",
  "waiting_for_pc",
  "working",
  "needs_you",
  "waiting",
  "stopped",
]);
export type AwaitingWorkState = z.infer<typeof AwaitingWorkStateSchema>;

export const AwaitingWorkReasonSchema = z.enum([
  "dependency",
  "resource",
  "capacity",
  "scheduled",
  "starting",
  "returning",
]);
export type AwaitingWorkReason = z.infer<typeof AwaitingWorkReasonSchema>;

/** How long delegated work may stay queued before it needs attention (one notice and one wake). */
export const DELEGATED_WORK_NOT_STARTED_MS = 10 * 60_000;

/**
 * One step of a delegated turn for the live task card: the tool's name only, never its
 * arguments, output, paths or commands. The client turns it into a content-free label.
 */
export const AwaitingWorkStepSchema = z.object({
  tool: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  at: IsoDate,
});
export type AwaitingWorkStep = z.infer<typeof AwaitingWorkStepSchema>;

/**
 * A task this conversation delegated (delegate_task) that has not finished, with what the
 * revisioned work controls need. A paused one is the "stopped" task the card offers to continue.
 * The optional fields come from newer servers; older ones send only the first seven.
 */
export const AwaitingWorkSchema = z.object({
  taskId: Id,
  botId: Id,
  name: z.string(),
  delegationState: z.string(),
  revision: z.number().int().nonnegative(),
  paused: z.boolean(),
  stopping: z.boolean(),
  /** The true state; absent from older servers, where delegationState is all there is. */
  state: AwaitingWorkStateSchema.optional(),
  /** A known reason for the current wait or transition. No resource names or task contents. */
  reason: AwaitingWorkReasonSchema.optional(),
  /** The delegated task's own conversation of that Mico, when it has one (not a group). */
  threadId: Id.optional(),
  /** A short title from the delegation brief. */
  title: z.string().max(120).optional(),
  /** The away PC's name while the state is waiting_for_pc and the PC is known. */
  pcName: z.string().max(128).optional(),
  delegatedAt: IsoDate.optional(),
  /** When the latest turn became eligible to start, when that time can be measured. */
  queuedSince: IsoDate.optional(),
  /** When the current turn of the task began. */
  startedAt: IsoDate.optional(),
  /** The latest recorded event of the current turn. */
  lastActivityAt: IsoDate.optional(),
  /** Still queued DELEGATED_WORK_NOT_STARTED_MS after it could start: it needs attention. */
  notStarted: z.literal(true).optional(),
  /** The last steps (at most three, oldest first) of a turn that is working. */
  steps: z.array(AwaitingWorkStepSchema).max(3).optional(),
});
export type AwaitingWork = z.infer<typeof AwaitingWorkSchema>;

export const AwaitingRepliesSchema = z.object({
  requests: z.array(AwaitingReplyRequestSchema),
  work: z.array(AwaitingWorkSchema),
});
export type AwaitingReplies = z.infer<typeof AwaitingRepliesSchema>;

export const StopAwaitingReplyInputSchema = z.object({ requestId: Id, botId: Id });
export const HideAwaitingRepliesInputSchema = z.object({
  requestIds: z.array(Id).min(1).max(20),
});
