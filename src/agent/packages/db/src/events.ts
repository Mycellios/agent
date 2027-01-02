import type { ProductAnalytics, RealtimeFanout } from "@mycellios/adapter-kit";
import type { BotSecretDestination, MessageBlock, ProductEvent } from "@mycellios/contracts";
import {
  AnalyticsTrigger,
  APP_LAUNCH_DECLINED,
  appLaunchAnswerPrompt,
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_SECRET_VALUE_MAX_LENGTH,
  encodeLoginSecret,
  encodeLocationAnswer,
  LoginSecretValue,
  locationAskOutcome,
  MessageBlock as MessageBlockSchema,
  type MediaApprovalChoice,
  parseLocationAnswer,
  QUESTIONNAIRE_ANSWER_PREFIX,
  QUESTION_SKIPPED,
  readQuestionnaireAnswers,
  resolveAppLaunchAnswer,
  resolveMediaApprovalAnswer,
} from "@mycellios/contracts";
import {
  ACTIVE_RUN_STATUSES,
  agentTaskMessagePrompt,
  blocksToAgentHistoryText,
  callIdFromClientNonce,
  composioBatchActions,
  instructionUpdateDiff,
  isApprovalAskBlock,
  isConversationalRun,
  isLocationAskBlock,
  isSecretAskBlock,
  locationAnswerTaskPrompt,
  messageReaction,
  messagingChannelId,
  planCardResumeText,
  QUEUE_HOLDING_RUN_STATUSES,
  queueHoldingFailure,
  releasedTakeoverComputerBlocks,
  resolveAskChoice,
  STEERING_CONTINUATION_PROMPT,
  sanitizeJsonValue,
  unmanagedRoutineWhere,
} from "@mycellios/core";
import { isSiteFetchTool, urlSite } from "@mycellios/core/egress";
import { approvalEffectKey } from "@mycellios/core/node/approval-effect-key";
import { getLogger } from "@mycellios/logging";
import { saveApprovalRule } from "./approval-settings.js";
import { cancelRunsInTransaction } from "./cancel-runs.js";
import { Prisma, type PrismaClient } from "./client.js";
import { expireComputerExecutionLeases } from "./computers.js";
import {
  CrossSpaceCommunicationBlockedError,
  crossSpaceCommunicationAllowed,
} from "./cross-space-communication.js";
import {
  assertRunCanWriteHistory,
  assertRunIsCancelled,
  createThreadMessageInTransaction,
  partialReplyClientNonce,
  RunHistoryWriteError,
} from "./messages.js";
import { isLeadflowDecisionWait, LEADFLOW_WAIT_CHECKPOINT_PREFIX } from "./mico-script-deliveries.js";
import { deleteRunSecretsInTransaction } from "./run-secrets.js";
import { isRunResponse, readRunTimingFields } from "./run-timing.js";
import { RUN_TURN_CHECKPOINT_KIND } from "./run-turn-checkpoint.js";
import { recordSecurityEvent } from "./security-events.js";
import { recordThreadTurnOutcome } from "./thread-lifecycle.js";
import { type QueuedTaskReport, queueTaskReportInTransaction, queueTaskReportRecoveryInTransaction } from "./agent-tasks.js";
import { queueBotMessageRecoveryInTransaction } from "./bot-message-requests.js";
import { queueUserTurnRecoveryInTransaction } from "./user-turn-recovery.js";
import { type QueuedRoutineRunMarker, queueRoutineRunMarkerInTransaction } from "./routine-run-markers.js";
import { compareQueuedRows } from "./queue-order.js";
import { IsolationError } from "./scope.js";
import { withTransactionRetry } from "./transaction-retry.js";
import {
  admitMicoScriptRun, findMicoScriptDelivery, lockMicoScriptCredential, MICO_SCRIPT_DELIVERY_NONCE,
  currentMicoScriptQuestion, isOrdinaryMicoScriptQuestion,
  type MicoScriptCredentialScope,
} from "./mico-script-deliveries.js";

/** A one-time answer longer than a saved value may be. Nothing is stored or echoed. */
export class AnswerTooLongError extends Error {
  constructor() {
    super("This answer is too long.");
    this.name = "AnswerTooLongError";
  }
}

const EVENT_BATCH_SIZE = 200;
const PUSH_CATCH_UP_MS = 30_000;
const POLL_ONLY_CATCH_UP_MS = 400;

export interface AppendEventInput {
  spaceId: string;
  threadId: string;
  botId: string;
  type: ProductEvent["type"];
  payload: Record<string, unknown>;
  runId?: string;
  /** Terminal echo after the run is already cancelled. Every other event stays rejected. */
  allowCancelledRun?: boolean;
}

export interface ThreadEvents {
  answerRunInput(input: AnswerRunInput): Promise<boolean>;
  append(input: AppendEventInput): Promise<ProductEvent>;
  claimSteering(input: ClaimSteeringInput): Promise<ClaimedSteeringMessage[]>;
  clearThread(input: ClearThreadInput): Promise<ClearThreadResult>;
  finalizeComputerControlRelease(
    input: FinalizeComputerControlReleaseInput,
  ): Promise<FinalizeComputerControlReleaseResult | false>;
  finalizeRun(input: FinalizeRunInput): Promise<FinalizeRunResult | false>;
  notify(threadId: string, seq: number, firstResponseRunId?: string): Promise<void>;
  pauseRunForInput(input: PauseRunForInput): Promise<FinalizeRunResult | false>;
  pauseRunForTakeover(input: PauseRunForTakeover): Promise<boolean>;
  sendUserMessage(input: SendUserMessageInput): Promise<SendUserMessageResult>;
  follow(threadId: string, cursor: number, signal?: AbortSignal): AsyncGenerator<ProductEvent>;
}

export interface ClearThreadInput {
  spaceId: string;
  threadId: string;
  /** Event author and the bot-scoped target for one-to-one chats. */
  botId: string;
  groupId?: string;
}

export interface ClearThreadResult {
  event: ProductEvent;
  cancelledRunIds: string[];
  historyCompactionGeneration: number;
}

export interface FinalizeComputerControlReleaseInput {
  spaceId: string;
  computerId: string;
  botId: string;
  runId: string | null;
  leaseId: string | null;
  holder: "bot" | "none";
  reason: "done" | "expired" | "released" | "skipped";
}

export interface FinalizeComputerControlReleaseResult {
  runId: string | null;
}

export interface ClaimSteeringInput {
  threadId: string;
  botId: string;
  runId: string;
  leaseOwner: string;
  leaseFence: number;
  seenIds: string[];
}

export interface ClaimedSteeringMessage {
  id: string;
  messageId: string;
  text: string;
  blocks: MessageBlock[];
}

export interface FinalizeRunResult {
  continuationRunId: string | null;
  /** A report this turn queued in the Mico's main chat (conversations it opened itself). */
  taskReport?: QueuedTaskReport | null;
  /** The marker a routine run added to the Mico's main chat. */
  routineMarker?: QueuedRoutineRunMarker | null;
  /**
   * A fresh run queued because an update or a lost PC connection cut this one off (a task
   * report or a Mico-to-Mico turn); it carries the turn, so nobody is told it failed yet.
   */
  recoveryRunId?: string | null;
  /**
   * A private run's reply was not posted: its sources changed (or could not be read) when the
   * publication checked them. The run ended quiet; nobody is told anything.
   */
  withheld?: true;
}

/**
 * A run that holds private text from the owner's other chats (the evening check of open loops):
 * its terminal write happens only while this worker's lease is live (the clock read after the
 * locks), and a reply is posted only if `stillCurrent` confirms its sources, read inside the same
 * transaction after the thread lock (it takes its own locks on those sources), so an answer that
 * lands before the commit can never leave a stale reminder behind.
 */
export interface PrivateRunFinalize {
  requireLiveLease: true;
  stillCurrent?: (tx: Prisma.TransactionClient) => Promise<boolean>;
}

interface FinalizeRunBase {
  spaceId: string;
  threadId: string;
  botId: string;
  runId: string;
  taskId: string;
  attemptId: string;
  leaseOwner: string;
  leaseFence: number;
  privateRun?: PrivateRunFinalize;
}

/** A private reply whose sources were no longer current: its transaction is rolled back. */
class PrivatePublicationWithheld extends Error {}

export type FinalizeRunInput = FinalizeRunBase &
  (
    | {
        outcome: "completed";
        blocks: MessageBlock[];
        /** An explicit Mico reaction on the turn's source message. */
        reactionToMessageId?: string;
        markUnread?: boolean;
        /** A provider-native suggested draft, separate from the transcript. Null is an explicit miss. */
        nextPrompt?: string | null;
        /** A detached provider sample is still running; read run.next_prompt when it ends. */
        nextPromptPending?: boolean;
        /** A routine run that finished with nothing new: nothing posted, nobody notified. */
        quiet?: boolean;
        routineNotice?: "none" | "silent";
        /** Routing only. The digest stays inside the encrypted event. */
        lookUnavailable?: boolean;
        proactiveNotice?: { notice: string; lookFingerprint: string; interrupt: boolean };
        /**
         * The run reported its own failure (routine_report_failure). It ends failed with this
         * reason and its answer is kept as an ordinary reply.
         */
        reportedFailure?: string;
      }
    | {
        outcome: "failed";
        error: string;
        /** Reply text the user saw streaming before the failure, kept as a bot message. */
        partialReply?: MessageBlock[];
      }
  );

export interface PauseRunForInput {
  spaceId: string;
  threadId: string;
  botId: string;
  runId: string;
  attemptId: string;
  leaseOwner: string;
  leaseFence: number;
  blocks: MessageBlock[];
  /**
   * Unredacted choice actions for resume. Persisted only on the run checkpoint
   * (not in message blocks) so clients still see redacted labels.
   */
  offeredActions?: Array<{ id: string; label: string }>;
  modelSwitchApproval?: string;
  /** A confirmed Claude quota refusal before any turn output or tools. */
  nativeClaudeQuotaApproval?: boolean;
}

const CHOICE_ASK_CHECKPOINT_KIND = "choice_ask_v1";

function choiceAskCheckpoint(actions: Array<{ id: string; label: string }>): string {
  return JSON.stringify({ kind: CHOICE_ASK_CHECKPOINT_KIND, actions });
}

function resumeChoiceLabel(
  selected: { id: string; label: string },
  checkpoint: string | null | undefined,
): string {
  if (!checkpoint) return selected.label;
  try {
    const parsed = JSON.parse(checkpoint) as {
      kind?: string;
      actions?: Array<{ id?: unknown; label?: unknown }>;
    };
    if (parsed.kind !== CHOICE_ASK_CHECKPOINT_KIND || !Array.isArray(parsed.actions)) {
      return selected.label;
    }
    const offered = parsed.actions.find((action) => action.id === selected.id);
    return typeof offered?.label === "string" && offered.label.length > 0
      ? offered.label
      : selected.label;
  } catch {
    return selected.label;
  }
}

/**
 * A conversational run's request and earlier answers stay in thread history, so its resumed
 * attempt gets just the answer. A background run's prompt never reaches the thread, so it keeps
 * its instructions and every earlier answer; otherwise the resumed attempt forgets them.
 */
export function resumePrompt(
  run: { trigger: string; task?: { prompt: string } | null },
  question: string,
  answer: string,
): string {
  if (isConversationalRun(run.trigger)) return answer;
  return [run.task?.prompt.trim(), `${question.trim()}\nAnswer: ${answer}`]
    .filter(Boolean)
    .join("\n\n");
}

export interface PauseRunForTakeover {
  spaceId: string;
  threadId: string;
  botId: string;
  runId: string;
  attemptId: string;
  leaseOwner: string;
  leaseFence: number;
  reason: string;
  /** Computer that should expose the pending takeover to the UI via controlRunId. */
  computerId: string;
}

export const gymBot = "cmwt9a3hchxohy4v0wsr14hsx";

export interface AnswerRunInput {
  /** Set only by the authenticated main-chat handlers, never copied from an RPC body. */
  nativeAnswer?: "card" | "composer";
  spaceId: string;
  threadId: string;
  runId: string;
  messageId: string;
  answeredByUserId: string;
  answer: string;
  /** Set by the composer transaction after it saves the answer as a user message. */
  answerMessageId?: string;
  /** Identifies a spoken answer as part of a live voice call. */
  clientNonce?: string;
  /** Only for a login card; `answer` carries its password. */
  username?: string;
  /** Turns down a pending secret request; only the run's user can, and nothing is stored. */
  dismiss?: boolean;
  /**
   * Set only by the server's plan auto-start job, never from a client request: presses Start
   * on a plan card whose wait has passed.
   */
  autoStart?: boolean;
  /** An authenticated script can answer an ordinary question of one of its deliveries. */
  script?: { credential: MicoScriptCredentialScope; deliveryId: string };
}

/** What request_secret returns to the bot once the user dismissed its card. */
const DISMISSED_SECRET_RESULT = { ok: false, dismissed: true } as const;
const DISMISSED_SECRET_PROMPT = "The user dismissed this request.";

export interface SendUserMessageInput {
  spaceId: string;
  threadId: string;
  botId: string;
  userId: string;
  blocks: MessageBlock[];
  prompt: string;
  trigger: "user" | "follow_up" | "webhook" | "messaging";
  clientNonce?: string;
  /** Internal authenticated routine delivery; never accepted from a chat request body. */
  routineId?: string;
  routineWebhookSource?: "webhook" | "github";
  /** The person's Send test event: runs like Test, also while the routine is paused. */
  routineTestEvent?: true;
  /** Internal admission for a token-authenticated script message, committed with the message. */
  script?: {
    credential: MicoScriptCredentialScope;
    input: Parameters<typeof admitMicoScriptRun>[2];
  };
  linkMessageToRun?: boolean;
  /** Internal bot sender: enforce both bots' cross-space policy in the write transaction. */
  crossSpaceSenderBotId?: string;
  /** When false, persist the user message without starting a run (team-chat transcript). */
  createRun?: boolean;
  /** When true, start a new run even if the bot is already busy (team-chat delivery). */
  allowParallelRun?: boolean;
  /** sha256 of the owner's sign-in session that sent a follow-up (specs/agent-chrome-tabs). */
  browserSessionKey?: string;
  /** Model every routine in an inbound delivery agreed on. */
  modelPin?: {
    modelProvider: string;
    modelId: string;
    thinkingLevel: string | null;
  };
}

export interface SendUserMessageResult {
  messageId: string;
  seq: number;
  taskId: string | null;
  runId: string | null;
  /** Voice follow-ups use the durable claim to find the worker that received them. */
  steeringId?: string;
  scriptDeliveryId?: string;
}

export interface RunSecretWriter {
  withPrepared?<T>(
    prisma: PrismaClient,
    input: AnswerRunInput,
    commit: (writer: RunSecretWriter) => Promise<T>,
  ): Promise<T>;
  store(input: {
    botId: string;
    credential?: BotSecretDestination;
    runId: string;
    userId: string;
    spaceId: string;
    plaintext: string;
    /** A location card's encoded answer, kept under runLocationKind until the run ends. */
    location?: true;
    tx: Prisma.TransactionClient;
  }): Promise<void>;
}

export function createThreadEvents(
  prisma: PrismaClient,
  realtime?: RealtimeFanout,
  options: {
    catchUpMs?: number;
    runSecretWriter?: RunSecretWriter;
    analytics?: ProductAnalytics;
  } = {},
): ThreadEvents {
  return {
    answerRunInput: (input) => answerRunInput(prisma, input, realtime, options.runSecretWriter),
    append: (input) => appendEvent(prisma, input, realtime, options.analytics),
    claimSteering: (input) => claimSteering(prisma, input),
    clearThread: (input) => clearThread(prisma, input, realtime),
    finalizeComputerControlRelease: (input) =>
      finalizeComputerControlRelease(prisma, input, realtime),
    finalizeRun: (input) => finalizeRun(prisma, input, realtime, options.analytics),
    notify: (threadId, seq, firstResponseRunId) =>
      notifyCommittedEvent(prisma, realtime, threadId, seq, firstResponseRunId),
    pauseRunForInput: (input) => pauseRunForInput(prisma, input, realtime),
    pauseRunForTakeover: (input) => pauseRunForTakeover(prisma, input, realtime),
    sendUserMessage: (input) => sendUserMessage(prisma, input, realtime, options.analytics),
    follow: (threadId, cursor, signal) =>
      followThreadEvents(prisma, threadId, cursor, realtime, signal, options.catchUpMs),
  };
}

export async function clearThread(
  prisma: PrismaClient,
  input: ClearThreadInput,
  realtime?: RealtimeFanout,
): Promise<ClearThreadResult> {
  const committed = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const thread = await tx.thread.update({
      where: {
        id: input.threadId,
        spaceId: input.spaceId,
        ...(input.groupId ? { groupId: input.groupId } : { OR: [{ botId: input.botId }, { taskBotId: input.botId }] }),
      },
      data: { unread: false, agentContextReset: Prisma.DbNull },
      select: { nextMessageSeq: true, historyCompactionGeneration: true },
    });
    const activeRuns = await tx.run.findMany({
      where: {
        spaceId: input.spaceId,
        threadId: input.threadId,
        ...(input.groupId ? {} : { botId: input.botId }),
        status: { in: ["queued", "leased", "running", "waiting_input", "waiting_takeover"] },
      },
      select: { id: true, taskId: true, userId: true, spaceId: true },
    });
    const now = new Date();
    const runIds = activeRuns.map((run) => run.id);
    await cancelRunsInTransaction(tx, activeRuns, now);
    // Expire as tombstones so a still-open provider screen claim cannot reset fencing to 1.
    await expireComputerExecutionLeases(tx, { runId: { in: runIds } });
    await tx.computer.updateMany({
      where: { executionRunId: { in: runIds } },
      data: {
        executionRunId: null,
        executionBotId: null,
        executionLeaseExpiresAt: null,
      },
    });
    await tx.message.deleteMany({ where: { threadId: input.threadId } });
    await tx.event.deleteMany({ where: { threadId: input.threadId } });
    if (thread.nextMessageSeq > 0) {
      // nextMessageSeq is not reset, so mark every deleted message as already compacted.
      // Leaving the cursor behind would let compaction re-summarize deleted history (or, reset
      // to null, immediately re-fire on the fresh conversation).
      await tx.thread.update({
        where: { id: input.threadId },
        data: {
          historyCompactedUpToSeq: thread.nextMessageSeq - 1,
          historyCompactionSummary: null,
          historyCompactionGeneration: { increment: 1 },
        },
      });
    } else {
      await tx.thread.update({
        where: { id: input.threadId },
        data: {
          historyCompactionSummary: null,
          historyCompactionGeneration: { increment: 1 },
        },
      });
    }
    if (input.groupId) {
      await tx.chatGroup.update({ where: { id: input.groupId }, data: { updatedAt: now } });
    } else {
      await tx.bot.update({
        where: { id: input.botId, spaceId: input.spaceId },
        data: { updatedAt: now },
      });
    }
    const event = await appendEventInTransaction(tx, {
      ...input,
      type: "thread.cleared",
      payload: {},
    });
    return {
      event,
      cancelledRunIds: runIds,
      historyCompactionGeneration: thread.historyCompactionGeneration,
    };
  });
  await notifyRealtime(realtime, committed.event.threadId, committed.event.seq);
  return {
    event: mapProductEvent(committed.event),
    cancelledRunIds: committed.cancelledRunIds,
    historyCompactionGeneration: committed.historyCompactionGeneration,
  };
}

export async function sendUserMessage(
  prisma: PrismaClient,
  input: SendUserMessageInput,
  realtime?: RealtimeFanout,
  analytics?: ProductAnalytics,
): Promise<SendUserMessageResult> {
  const replay = async (): Promise<SendUserMessageResult | null> => {
    if (!input.clientNonce) return null;
    const message = await prisma.message.findUnique({
      where: {
        threadId_clientNonce: {
          threadId: input.threadId,
          clientNonce: input.clientNonce,
        },
      },
    });
    if (!message) return null;
    const created = await prisma.run.findFirst({
      where: { sourceMessageId: message.id },
      orderBy: { createdAt: "asc" },
    });
    const run =
      created ??
      (message.runId ? await prisma.run.findUnique({ where: { id: message.runId } }) : null);
    if (input.routineId && (run?.routineId !== input.routineId || run.botId !== input.botId ||
      run.spaceId !== input.spaceId || run.userId !== input.userId)) throw new IsolationError();
    return {
      messageId: message.id,
      seq: message.seq,
      taskId: created?.taskId ?? null,
      runId: run?.id ?? null,
    };
  };
  const existing = await replay();
  if (existing) return existing;

  const commit = () =>
    prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (input.script && (
        input.trigger !== "webhook" || input.routineId || input.clientNonce || input.createRun === false ||
        input.allowParallelRun || input.script.credential.botId !== input.botId ||
        input.script.credential.spaceId !== input.spaceId || input.script.credential.userId !== input.userId
      )) throw new IsolationError();
      const delivery = input.script
        ? await admitMicoScriptRun(tx, input.script.credential, input.script.input)
        : undefined;
      const threadId = delivery?.threadId ?? input.threadId;
      const routineId = delivery?.routine?.id ?? input.routineId;
      const prompt = delivery?.routinePrompt ?? input.prompt;
      const blocks = delivery?.routinePrompt ? [{ kind: "text" as const, text: prompt }] : input.blocks;
      const scriptRoutine = delivery?.routine;
      const modelPin = scriptRoutine?.modelProvider && scriptRoutine.modelId ? {
        modelProvider: scriptRoutine.modelProvider, modelId: scriptRoutine.modelId,
        thinkingLevel: scriptRoutine.thinkingLevel,
      } : input.modelPin;
      if (input.routineId) {
        if (!input.routineWebhookSource) throw new IsolationError();
        const routine = await tx.routine.findFirst({ where: {
          id: input.routineId, botId: input.botId, threadId: input.threadId,
          spaceId: input.spaceId, userId: input.userId, bot: { archivedAt: null },
          ...(input.routineTestEvent && input.routineWebhookSource === "webhook" ? {} : { active: true }),
          ...(input.routineWebhookSource === "github" ? { githubEnabled: true } : { webhookEnabled: true }),
          // Never a managed routine: it runs only on its own schedule (an older row may still say otherwise).
          AND: [unmanagedRoutineWhere()],
        }, select: { id: true } });
        if (!routine) throw new IsolationError();
      }
      // Message first: its thread-row lock serializes the whole send against clearThread, so a
      // concurrent clear either sees the committed run and cancels it, or strictly precedes this
      // transaction. Created in separate transactions, the run could land inside the clear's
      // window and later repopulate the cleared conversation, and a clear could strand the
      // message without its event.
      const message = await createThreadMessageInTransaction(tx, {
        threadId,
        role: "user",
        blocks,
        clientNonce: delivery ? MICO_SCRIPT_DELIVERY_NONCE + delivery.id : input.clientNonce,
        ...(input.trigger === "follow_up" && input.browserSessionKey ? { browserSessionKey: input.browserSessionKey } : {}),
      });
      if (
        input.crossSpaceSenderBotId &&
        !(await crossSpaceCommunicationAllowed(tx, input.crossSpaceSenderBotId, input.botId))
      ) {
        throw new CrossSpaceCommunicationBlockedError();
      }
      const createRun = input.createRun !== false;
      // Include the creation intro. It has no tools, so it must not absorb the message, and a
      // second run would overlap it on a dedicated computer. Pending steering waits for the
      // continuation that starts when the intro finishes.
      const activeRuns =
        createRun && !input.allowParallelRun && !scriptRoutine
          ? await tx.run.findMany({
              where: {
                threadId,
                botId: input.botId,
                status: {
                  in: [...QUEUE_HOLDING_RUN_STATUSES],
                },
              },
              select: { id: true, taskId: true, trigger: true },
            })
          : [];
      // Steer a conversational run when there is one; a routine, webhook, or intro turn only holds the queue.
      const busy =
        activeRuns.find((run) => isConversationalRun(run.trigger)) ?? activeRuns[0] ?? null;
      let task = null;
      let run = null;
      let steeringId: string | undefined;
      if (createRun && !busy) {
        task = await tx.task.create({
          data: {
            spaceId: input.spaceId,
            botId: input.botId,
            threadId,
            userId: input.userId,
            prompt,
            status: "queued",
          },
        });
        run = await tx.run.create({
          data: {
            spaceId: input.spaceId,
            botId: input.botId,
            threadId,
            taskId: task.id,
            userId: input.userId,
            status: "queued",
            trigger: input.trigger,
            routineId,
            clientNonce: input.clientNonce ? input.routineId ? input.clientNonce : `send:${message.id}` : undefined,
            sourceMessageId: message.id,
            ...(modelPin
              ? {
                  modelProvider: modelPin.modelProvider,
                  modelId: modelPin.modelId,
                  thinkingLevel: modelPin.thinkingLevel,
                  modelPinned: true,
                }
              : {}),
          },
        });
        if (input.linkMessageToRun) {
          await tx.message.update({ where: { id: message.id }, data: { runId: run.id } });
        }
      } else if (createRun && busy) {
        const held = input.trigger === "webhook" || !isConversationalRun(busy.trigger);
        const steering = await tx.steeringMessage.create({
          data: {
            messageId: message.id,
            botId: input.botId,
            userId: input.userId,
            // External deliveries retain their origin and never become app follow-ups.
            runId: held ? null : busy.id,
            ...(input.trigger === "messaging" || input.trigger === "webhook"
              ? { originTrigger: input.trigger }
              : {}),
            ...(input.modelPin
              ? {
                  modelProvider: input.modelPin.modelProvider,
                  modelId: input.modelPin.modelId,
                  thinkingLevel: input.modelPin.thinkingLevel,
                }
              : {}),
          },
        });
        // Capture the id before commit. A fast worker can claim, answer and
        // delete the steering row before the realtime notification returns.
        if (callIdFromClientNonce(message.clientNonce)) steeringId = steering.id;
        await tx.message.update({ where: { id: message.id }, data: { runId: busy.id } });
      }
      const event = await appendEventInTransaction(tx, {
        spaceId: input.spaceId,
        threadId,
        botId: input.botId,
        type: "thread.message.created",
        runId: run?.id ?? busy?.id,
        payload: {
          messageId: message.id,
          role: "user",
          blocks,
          // Carries the call id on the live event so a spoken turn groups into the
          // call card immediately, instead of after a refetch reads the nonce.
          callId: callIdFromClientNonce(message.clientNonce),
        },
      });
      if (delivery) await tx.micoScriptDelivery.update({
        where: { id: delivery.id }, data: { messageId: message.id },
      });
      const request = input.script?.input;
      if (request?.kind === "message" && request.leadflowDecision) {
        if (!run || !delivery || request.conversation !== "new" || !request.clientMessageId ||
            request.attachmentIds || request.text.length > 600) throw new IsolationError();
        const agent = await tx.bot.findFirstOrThrow({
          where: { id: run.botId, spaceId: run.spaceId, userId: input.userId }, select: { name: true },
        });
        // A fixed owner card, committed before the run becomes visible to any executor.
        const card = MessageBlockSchema.parse({
          kind: "ask", status: "pending", text: `Leadflow · LinkedIn\n${request.text}`,
          actions: [
            { id: "auto", label: `Continuar con ${agent.name}` },
            { id: "manual", label: "Responder yo" },
            { id: "paused", label: "Pausar automatización" },
          ],
        });
        const question = await createThreadMessageInTransaction(tx, {
          threadId, botId: run.botId, role: "bot", runId: run.id, blocks: [card],
        });
        await tx.run.update({ where: { id: run.id }, data: {
          status: "waiting_input", checkpoint: LEADFLOW_WAIT_CHECKPOINT_PREFIX + question.id,
        } });
        const target = { spaceId: run.spaceId, threadId, botId: run.botId, runId: run.id };
        await appendEventInTransaction(tx, { ...target, type: "thread.message.created",
          payload: { messageId: question.id, role: "bot", blocks: [card] } });
        const waiting = await appendEventInTransaction(tx, { ...target, type: "run.waiting_input", payload: {} });
        return { message, task, run, busy, event: waiting, delivery };
      }
      return { message, task, run, busy, event, delivery, steeringId };
    });
  const committed = await commit().catch(async (error) => {
    const winner = await replay();
    if (winner) return { replay: winner } as const;
    throw error;
  });
  if ("replay" in committed) return committed.replay;
  analytics?.capture(
    input.userId,
    { name: "message_sent", trigger: input.trigger },
    { id: committed.message.id, at: committed.message.createdAt },
  );
  await notifyRealtime(realtime, committed.event.threadId, committed.event.seq).catch((error) => {
    // The event is durable; subscribers recover it from their persisted cursor.
    getLogger().error("user message realtime notification", error);
  });
  return {
    messageId: committed.message.id,
    seq: committed.message.seq,
    taskId: committed.task?.id ?? null,
    runId: committed.run?.id ?? committed.busy?.id ?? null,
    ...(committed.steeringId ? { steeringId: committed.steeringId } : {}),
    ...(committed.delivery ? { scriptDeliveryId: committed.delivery.id } : {}),
  };
}

export async function claimSteering(
  prisma: PrismaClient,
  input: ClaimSteeringInput,
): Promise<ClaimedSteeringMessage[]> {
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    const run = await tx.run.findFirst({
      where: {
        id: input.runId,
        threadId: input.threadId,
        botId: input.botId,
        status: "running",
        leaseOwner: input.leaseOwner,
        leaseFence: input.leaseFence,
      },
      select: {
        id: true,
        spaceId: true,
        trigger: true,
        sourceMessage: { select: { blocks: true } },
      },
    });
    if (!run || run.trigger === "created") return [];
    const channelId =
      run.trigger === "messaging"
        ? messagingChannelId(run.sourceMessage?.blocks as MessageBlock[] | undefined)
        : undefined;
    const directMessage = run.trigger === "messaging" && !channelId;
    // Pending rows from another chat stay for their own continuation.
    const pendingWhere = directMessage
      ? { runId: null, originTrigger: "messaging" }
      : channelId
        ? { runId: null, originTrigger: "messaging" }
        : { runId: null, originTrigger: null };
    const steering = await tx.steeringMessage.findMany({
      where: {
        botId: input.botId,
        id: input.seenIds.length ? { notIn: input.seenIds } : undefined,
        // A routine or webhook turn only takes steering addressed to it; pending user messages
        // wait for the conversational continuation that starts once it finishes.
        OR: isConversationalRun(run.trigger)
          ? [pendingWhere, { runId: input.runId }]
          : [{ runId: input.runId }],
        message: {
          threadId: input.threadId,
          // Private follow-ups remain unclaimed for the existing private continuation.
          ...(channelId
            ? { blocks: { array_contains: [{ kind: "channel_message", channelId }] } }
            : directMessage
              ? { NOT: { blocks: { array_contains: [{ kind: "channel_message" }] } } }
              : {}),
        },
      },
      include: { message: { select: { blocks: true, seq: true } } },
      orderBy: [{ message: { seq: "asc" } }, { id: "asc" }],
    });
    if (steering.length === 0) return [];
    await tx.steeringMessage.updateMany({
      where: { id: { in: steering.map((item) => item.id) }, claimedAt: null },
      data: { runId: input.runId, claimedAt: new Date() },
    });
    // The thread lock serializes this watermark with message writes. Unlike claim
    // timestamps, it cannot drift from the database clock or tie with a reply.
    const { nextMessageSeq } = await tx.thread.findUniqueOrThrow({
      where: { id: input.threadId },
      select: { nextMessageSeq: true },
    });
    await appendEventInTransaction(tx, {
      threadId: input.threadId,
      spaceId: run.spaceId,
      botId: input.botId,
      runId: input.runId,
      type: "run.steering.claimed",
      payload: { steeringIds: steering.map((item) => item.id), nextMessageSeq },
    });
    return steering.map((item) => ({
      id: item.id,
      messageId: item.messageId,
      text: blocksToAgentHistoryText(item.message.blocks as MessageBlock[]),
      blocks: item.message.blocks as MessageBlock[],
    }));
  });
}

async function findPendingAsk(
  tx: Prisma.TransactionClient,
  input: { threadId: string; runId: string },
) {
  const messages = await tx.message.findMany({
    where: {
      threadId: input.threadId,
      runId: input.runId,
      role: "bot",
    },
    orderBy: { seq: "desc" },
    take: 50,
    select: { id: true, blocks: true },
  });
  for (const message of messages) {
    const parsed = MessageBlockSchema.array().safeParse(message.blocks);
    if (!parsed.success) continue;
    const pendingAsk = parsed.data.find(
      (block) => block.kind === "ask" && block.status !== "answered",
    );
    if (pendingAsk?.kind === "ask") return { messageId: message.id, pendingAsk };
  }
  return null;
}

async function commitAnswerRunInput(
  tx: Prisma.TransactionClient,
  input: AnswerRunInput,
  runSecretWriter?: RunSecretWriter,
): Promise<{
  threadId: string;
  seq: number;
  approval?: { decision: string; effectKind: string };
} | null> {
  let scriptDelivery: Awaited<ReturnType<typeof findMicoScriptDelivery>> = null;
  if (input.script) {
    if (!await lockMicoScriptCredential(tx, input.script.credential)) return null;
    scriptDelivery = await findMicoScriptDelivery(tx, input.script.credential, input.script.deliveryId);
    if (!scriptDelivery?.messageId || scriptDelivery.threadId !== input.threadId ||
        scriptDelivery.spaceId !== input.spaceId || scriptDelivery.userId !== input.answeredByUserId)
      return null;
  }
  // Thread row first, then run rows — the same order as clearThread and finalizeRun, so a
  // concurrent clear cannot deadlock against this transaction.
  await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
  const run = await tx.run.findFirst({
    where: {
      id: input.runId,
      spaceId: input.spaceId,
      threadId: input.threadId,
      status: "waiting_input",
    },
    select: {
      botId: true,
      userId: true,
      checkpoint: true,
      trigger: true,
      sourceMessageId: true,
      ...(input.nativeAnswer ? {
        requestedByUserId: true, routineId: true,
        thread: { select: { userId: true, spaceId: true, botId: true, memberUserId: true,
          deleteAfter: true, groupId: true, taskBotId: true, externalConversationId: true } },
      } : {}),
      task: { select: { prompt: true } },
    },
  });
  if (!run) return null;
  if (scriptDelivery && (run.botId !== scriptDelivery.botId || run.userId !== scriptDelivery.userId ||
      run.sourceMessageId !== scriptDelivery.messageId)) return null;
  if (scriptDelivery &&
      (await currentMicoScriptQuestion(tx, input.threadId, input.runId))?.id !== input.messageId)
    return null;
  const message = await tx.message.findFirst({
    where: {
      id: input.messageId,
      threadId: input.threadId,
      runId: input.runId,
      role: "bot",
    },
  });
  const parsed = MessageBlockSchema.array().safeParse(message?.blocks);
  if (!message || !parsed.success) return null;
  const pendingAsk = parsed.data.find(
    (block) => block.kind === "ask" && block.status !== "answered",
  );
  if (pendingAsk?.kind !== "ask") return null;
  // Only a plan card answers by itself, and only after its wait has passed.
  if (input.autoStart && (!pendingAsk.plan?.autoStartAt || Date.parse(pendingAsk.plan.autoStartAt) > Date.now()))
    return null;
  const approvalAsk = isApprovalAskBlock(pendingAsk);
  const secretAsk = isSecretAskBlock(pendingAsk);
  const questions = !approvalAsk && !secretAsk && !pendingAsk.plan && !pendingAsk.media &&
    !pendingAsk.instructionUpdate && !isLocationAskBlock(pendingAsk) && !pendingAsk.appLaunch ? pendingAsk.questions : undefined;
  const questionnaireAnswers = questions && readQuestionnaireAnswers(input.answer, questions);
  if (questions && input.answer.startsWith(QUESTIONNAIRE_ANSWER_PREFIX) && !questionnaireAnswers) return null;
  const recordedQuestionnaire = questionnaireAnswers && questionnaireAnswers.map((entry, index) => ({
    ...entry,
    question: questions![index]!.question,
  }));
  const questionnaireText = recordedQuestionnaire && recordedQuestionnaire.map(entry =>
    `${entry.question}\n${entry.values.join("; ") || QUESTION_SKIPPED}`).join("\n\n");
  const choiceAsk = !approvalAsk && !secretAsk && Boolean(pendingAsk.actions?.length);
  const selectedChoice = choiceAsk ? resolveAskChoice(input.answer, pendingAsk.actions) : undefined;
  if (isLeadflowDecisionWait(run.checkpoint)) {
    if (input.script || input.autoStart || input.dismiss || run.userId !== input.answeredByUserId ||
        run.checkpoint !== LEADFLOW_WAIT_CHECKPOINT_PREFIX + message.id || !selectedChoice ||
        !["auto", "manual", "paused"].includes(selectedChoice.id)) return null;
    const blocks = [{ ...pendingAsk, status: "answered" as const, answer: selectedChoice.id }];
    await tx.message.update({ where: { id: message.id }, data: { blocks } });
    await tx.run.update({ where: { id: input.runId }, data: {
      status: "completed", completedAt: new Date(), checkpoint: "leadflow-chosen:" + selectedChoice.id,
    } });
    await tx.task.updateMany({ where: { runs: { some: { id: input.runId } } }, data: { status: "completed" } });
    const target = { spaceId: input.spaceId, threadId: input.threadId, botId: run.botId, runId: input.runId };
    await appendEventInTransaction(tx, { ...target, type: "thread.message.updated",
      payload: { messageId: message.id, role: "bot", blocks } });
    const done = await appendEventInTransaction(tx, { ...target, type: "run.completed", payload: {} });
    return { threadId: done.threadId, seq: done.seq, approval: undefined };
  }
  const modelSwitch = /^(model_switch|native_claude_quota)_pending:([a-f0-9]{64})$/.exec(run.checkpoint ?? "");
  const dismissed = Boolean(input.dismiss);
  if (modelSwitch) {
    if (run.userId !== input.answeredByUserId) return null;
    if ((dismissed && !input.answer) || input.answer === QUESTION_SKIPPED) {
      const retired = await retireWaitingQuestionInTransaction(tx, {
        spaceId: input.spaceId,
        threadId: input.threadId,
        runId: input.runId,
        botId: run.botId,
        answer: QUESTION_SKIPPED,
      });
      if (!retired) return null;
      const cancelled = await tx.event.findFirstOrThrow({
        where: { runId: input.runId, threadId: input.threadId, type: "run.cancelled" },
        orderBy: { seq: "desc" },
        select: { seq: true },
      });
      return { threadId: input.threadId, seq: cancelled.seq };
    }
    if (input.answer !== "allow-backup") return null;
  }
  // Only the run's user can turn down a secret request; every other card needs an answer.
  if (dismissed && (!secretAsk || run.userId !== input.answeredByUserId || input.answer))
    return null;
  const secretRequest = {
    runId: input.runId,
    spaceId: input.spaceId,
    kind: "request_secret",
    status: "intended",
  };
  if (
    dismissed &&
    !(await tx.externalEffect.findFirst({ where: secretRequest, select: { id: true } }))
  )
    return null;
  if (secretAsk && !dismissed && !runSecretWriter) return null;
  if (secretAsk && pendingAsk.credential && run.userId !== input.answeredByUserId) return null;
  const loginAsk = secretAsk && !dismissed && pendingAsk.credential?.auth.type === "login";
  // A username belongs only to a login card, which cannot be saved without one.
  if (loginAsk !== Boolean(input.username?.trim())) return null;
  const login = loginAsk
    ? LoginSecretValue.safeParse({ username: input.username!.trim(), password: input.answer })
    : undefined;
  if (login && !login.success) return null;
  if (secretAsk && input.answer.length > BOT_SECRET_VALUE_MAX_LENGTH)
    throw new AnswerTooLongError();
  // A location card is answered only by its run's user: a rounded position, a typed place or a
  // refusal. A position or place waits encrypted with the run (never in the task prompt or on
  // the card), so it needs the run secret writer.
  const locationAsk = !approvalAsk && !secretAsk && isLocationAskBlock(pendingAsk);
  const locationAnswer = locationAsk ? parseLocationAnswer(input.answer) : null;
  if (locationAsk && (!locationAnswer || dismissed || run.userId !== input.answeredByUserId))
    return null;
  if (locationAnswer && locationAnswer.kind !== "declined" && !runSecretWriter) return null;
  // An app launch card (demo) is answered only by its run's user, with the exact approval the card
  // can quote or with a refusal. It stores no secret and starts nothing.
  const appLaunchAsk = !approvalAsk && !secretAsk && !locationAsk && pendingAsk.appLaunch;
  const appLaunchChoice = appLaunchAsk && input.answer !== APP_LAUNCH_DECLINED
    ? resolveAppLaunchAnswer(appLaunchAsk, input.answer)
    : null;
  if (appLaunchAsk && (dismissed || run.userId !== input.answeredByUserId ||
    (!appLaunchChoice && input.answer !== APP_LAUNCH_DECLINED)))
    return null;
  let approvalEffect: { id: string; kind: string; request: Prisma.JsonValue } | null = null;
  let editedInstructions: string | undefined;
  let approvalAnswer = input.answer;
  if (approvalAsk && pendingAsk.instructionUpdate && input.answer.startsWith("{")) {
    try {
      const edited = JSON.parse(input.answer);
      if (
        typeof edited.instructions !== "string" ||
        edited.instructions.length > BOT_INSTRUCTIONS_MAX_LENGTH ||
        Object.keys(edited).length !== 1
      )
        return null;
      editedInstructions = edited.instructions;
      approvalAnswer = "allow";
    } catch {
      return null;
    }
  }
  // A media price card approves exactly the model, options and Credit ceiling the person chose.
  let mediaApproval: MediaApprovalChoice | undefined;
  if (approvalAsk && pendingAsk.media && input.answer !== "deny") {
    const choice = resolveMediaApprovalAnswer(pendingAsk.media, input.answer);
    if (!choice) return null;
    mediaApproval = choice;
    approvalAnswer = "allow";
  }
  let approvalUserId: string | null = null;

  if (approvalAsk) {
    if (!pendingAsk.actions?.some((action) => action.id === approvalAnswer)) return null;
    approvalEffect = await tx.externalEffect.findFirst({
      where: {
        id: pendingAsk.approvalEffectId,
        spaceId: input.spaceId,
        runId: input.runId,
        status: "intended",
      },
    });
    if (!approvalEffect) return null;
    if (pendingAsk.media) {
      // Generation spends the run user's own Credits, so only they can approve it.
      if (
        approvalEffect.kind !==
          (pendingAsk.media.kind === "demo_video"
            ? "make_demo_video"
            : pendingAsk.media.kind === "video"
              ? "generate_video"
              : "generate_image") ||
        (approvalAnswer !== "allow" && approvalAnswer !== "deny") ||
        (mediaApproval && run.userId !== input.answeredByUserId)
      )
        return null;
    }
    if (pendingAsk.instructionUpdate) {
      if (
        approvalEffect.kind !== "propose_instructions_update" ||
        pendingAsk.instructionUpdate.botId !== run.botId ||
        (approvalAnswer !== "allow" && approvalAnswer !== "deny") ||
        run.userId !== input.answeredByUserId
      )
        return null;
    }
    if (input.answer === "always" || input.answer === "always_connector") {
      if (run.userId !== input.answeredByUserId) return null;
      if (input.answer === "always_connector" && !pendingAsk.connector) return null;
      approvalUserId = input.answeredByUserId;
    }
  }

  // Answering the creation intro's question tells the bot what it is for, so it resumes as
  // the user's turn: with the conversation and every tool, to get going on that answer.
  const resumedTrigger =
    run.trigger === "created" && !approvalAsk && !secretAsk ? "user" : run.trigger;
  const queued = await tx.run.updateMany({
    where: {
      id: input.runId,
      spaceId: input.spaceId,
      threadId: input.threadId,
      status: "waiting_input",
    },
    data: {
      status: "queued",
      ...(resumedTrigger !== run.trigger ? { trigger: resumedTrigger } : {}),
      ...(modelSwitch ? { checkpoint: `${modelSwitch[1]}_approved:${modelSwitch[2]}` } : choiceAsk ? { checkpoint: null } : {}),
    },
  });
  if (queued.count !== 1) return null;

  const recordedAnswer = secretAsk || locationAsk || appLaunchAsk ? "" : (questionnaireText || selectedChoice?.id || approvalAnswer);
  const callId = callIdFromClientNonce(input.clientNonce);
  const recordsCallUtterance = Boolean(callId && !secretAsk && !locationAsk && !appLaunchAsk);

  // Give spoken answers the same durable, call-scoped user utterance as other voice turns.
  // Secret asks stay out of message history; the call UI requires those answers on screen.
  if (recordsCallUtterance) {
    const blocks = [{ kind: "text" as const, text: input.answer }];
    const utterance = await createThreadMessageInTransaction(tx, {
      threadId: input.threadId,
      role: "user",
      blocks,
      botId: run.botId,
      runId: input.runId,
      clientNonce: input.clientNonce,
    });
    await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: run.botId,
      type: "thread.message.created",
      runId: input.runId,
      payload: { messageId: utterance.id, role: "user", blocks, callId },
    });
  }

  if (approvalAsk) {
    if (pendingAsk.instructionUpdate) {
      if (editedInstructions !== undefined) {
        const stored = await tx.externalEffect.findUniqueOrThrow({
          where: { id: approvalEffect!.id },
        });
        const request = stored.request as Record<string, Prisma.InputJsonValue>;
        await tx.externalEffect.update({
          where: { id: approvalEffect!.id },
          data: {
            request: { ...request, instructions: editedInstructions },
            idempotencyKey: approvalEffectKey(input.runId, approvalEffect!.kind, {
              ...request,
              instructions: editedInstructions,
            }),
          },
        });
      }
      if (approvalAnswer === "deny")
        await tx.bot.updateMany({
          where: { id: run.botId, pendingInstructionsRunId: input.runId },
          data: { pendingInstructionsRunId: null },
        });
    }
    if (mediaApproval) {
      const stored = await tx.externalEffect.findUniqueOrThrow({
        where: { id: approvalEffect!.id },
      });
      const request = {
        ...(stored.request as Record<string, Prisma.InputJsonValue>),
        mediaApproval,
      };
      await tx.externalEffect.update({
        where: { id: approvalEffect!.id },
        data: {
          request,
          idempotencyKey: approvalEffectKey(input.runId, approvalEffect!.kind, request),
        },
      });
    }
    const allowed = approvalAnswer === "allow" || approvalAnswer === "always" || approvalAnswer === "always_connector";
    await tx.externalEffect.update({
      where: { id: approvalEffect!.id },
      data: { status: allowed ? "approved" : "denied" },
    });
    // "Always" on a fetch card allows that site, never every site the tool can reach, and on a
    // Composio batch allows each action in it, never every action the batch tool can run.
    const site = alwaysAllowedSite(approvalEffect!);
    const batch = composioBatchActions(approvalEffect!.kind, approvalEffect!.request);
    const tools = batch ? (batch.complete ? batch.slugs : []) : [approvalEffect!.kind];
    if (input.answer === "always_connector" && pendingAsk.connector) {
      // Covers every action of that app, not the whole connector batch tool.
      await saveApprovalRule(
        tx,
        { userId: approvalUserId!, spaceId: input.spaceId },
        { effect: "always_allow", matchKind: "connector", matchValue: pendingAsk.connector },
      );
    } else if (input.answer === "always" && (site || !isSiteFetchTool(approvalEffect!.kind))) {
      // Saved where the member's confirmations apply in this Space: the account or its override.
      for (const tool of site ? [site] : tools) {
        await saveApprovalRule(
          tx,
          { userId: approvalUserId!, spaceId: input.spaceId },
          { effect: "always_allow", matchKind: site ? "site" : "tool", matchValue: tool },
        );
      }
    }
  } else if (dismissed) {
    // Nothing is stored. The bot's request_secret call returns the dismissal, and the resumed
    // run is told why.
    await tx.externalEffect.updateMany({
      where: secretRequest,
      data: { status: "completed", result: DISMISSED_SECRET_RESULT },
    });
    const task = await tx.task.updateMany({
      where: { runs: { some: { id: input.runId } } },
      data: { prompt: resumePrompt(run, pendingAsk.text, DISMISSED_SECRET_PROMPT) },
    });
    if (task.count !== 1) throw new Error("Run task was not available to answer");
  } else if (secretAsk) {
    await runSecretWriter!.store({
      botId: run.botId,
      credential: pendingAsk.credential,
      runId: input.runId,
      userId: run.userId,
      spaceId: input.spaceId,
      plaintext: login?.success ? encodeLoginSecret(login.data) : input.answer,
      tx,
    });
    await tx.externalEffect.updateMany({
      where: {
        runId: input.runId,
        spaceId: input.spaceId,
        kind: "request_secret",
        status: "intended",
      },
      data: {
        status: "approved",
        ...(pendingAsk.credential ? { result: { credentialSaved: pendingAsk.credential } } : {}),
      },
    });
  } else if (!modelSwitch) {
    if (locationAnswer && locationAnswer.kind !== "declined") {
      await runSecretWriter!.store({
        botId: run.botId,
        runId: input.runId,
        userId: run.userId,
        spaceId: input.spaceId,
        plaintext: encodeLocationAnswer(locationAnswer),
        location: true,
        tx,
      });
    }
    const resumeLabel = selectedChoice
      ? resumeChoiceLabel(selectedChoice, run.checkpoint)
      : undefined;
    const task = await tx.task.updateMany({
      where: { runs: { some: { id: input.runId } } },
      data: {
        prompt: resumePrompt(
          { ...run, trigger: resumedTrigger },
          pendingAsk.text,
          pendingAsk.plan
            ? planCardResumeText({
                choiceId: selectedChoice?.id,
                choiceLabel: resumeLabel,
                answer: input.answer,
                autoStarted: input.autoStart,
              })
            : appLaunchAsk
              ? appLaunchAnswerPrompt(appLaunchAsk, appLaunchChoice)
            : locationAnswer
              ? locationAnswerTaskPrompt(locationAnswer)
              : selectedChoice ? `Selected choice ${selectedChoice.id}: ${resumeLabel}`
              : recordedQuestionnaire ? JSON.stringify({ questionnaireAnswers: recordedQuestionnaire })
              : input.answer,
        ),
      },
    });
    if (task.count !== 1) throw new Error("Run task was not available to answer");
  }

  const blocks = parsed.data.map((block) =>
    block === pendingAsk
      ? {
          ...block,
          status: "answered" as const,
          answer: recordedAnswer,
          ...(questionnaireAnswers ? { questionnaireAnswers } : {}),
          ...(input.answerMessageId ? { answerMessageId: input.answerMessageId } : {}),
          ...(dismissed ? { dismissed: true as const } : {}),
          ...(locationAnswer ? { location: { outcome: locationAskOutcome(locationAnswer) } } : {}),
          ...(appLaunchAsk && appLaunchChoice ? { appLaunch: { ...appLaunchAsk, approved: appLaunchChoice } } : {}),
          ...(input.autoStart && block.kind === "ask" && block.plan
            ? { plan: { ...block.plan, autoStarted: true as const } }
            : {}),
          ...(mediaApproval && pendingAsk.media
            ? { media: { ...pendingAsk.media, approved: mediaApproval } }
            : {}),
          ...(editedInstructions !== undefined && pendingAsk.instructionUpdate
            ? {
                instructionUpdate: { ...pendingAsk.instructionUpdate, after: editedInstructions },
                detail: instructionUpdateDiff(
                  pendingAsk.instructionUpdate.before,
                  editedInstructions,
                  pendingAsk.instructionUpdate.reason,
                ),
              }
            : {}),
        }
      : block,
  );
  await tx.message.update({ where: { id: message.id }, data: { blocks } });
  // Only this transaction attests the answering surface. A script can share the owner's user ID.
  const thread = run.thread;
  const gymAnswer = run.botId === gymBot && input.nativeAnswer && !input.script && !input.autoStart &&
    !input.dismiss && !input.clientNonce && !modelSwitch && !run.routineId && !run.requestedByUserId &&
    run.sourceMessageId && run.trigger === "webhook" &&
    run.userId === input.answeredByUserId && thread?.userId === run.userId &&
    thread.spaceId === input.spaceId && thread.botId === gymBot && !thread.memberUserId &&
    !thread.deleteAfter && !thread.groupId && !thread.taskBotId && !thread.externalConversationId &&
    (input.nativeAnswer === "composer" ? Boolean(input.answerMessageId) : !input.answerMessageId) &&
    isOrdinaryMicoScriptQuestion(pendingAsk) && !pendingAsk.media && !pendingAsk.appLaunch &&
    !pendingAsk.connector ? input.nativeAnswer : undefined;
  const updated = await appendEventInTransaction(tx, {
    spaceId: input.spaceId,
    threadId: input.threadId,
    botId: run.botId,
    type: "thread.message.updated",
    runId: input.runId,
    payload: { messageId: message.id, role: "bot", blocks, ...(gymAnswer ? { gymAnswer } : {}) },
  });
  return {
    threadId: updated.threadId,
    seq: updated.seq,
    ...(approvalEffect
      ? { approval: { decision: approvalAnswer, effectKind: approvalEffect.kind } }
      : {}),
  };
}

export async function answerRunInput(
  prisma: PrismaClient,
  input: AnswerRunInput,
  realtime?: RealtimeFanout,
  runSecretWriter?: RunSecretWriter,
): Promise<boolean> {
  const commit = (writer = runSecretWriter) =>
    prisma.$transaction(async (tx: Prisma.TransactionClient) =>
      commitAnswerRunInput(tx, input, writer),
    );
  // A dismissal has no secret to prepare.
  const committed =
    runSecretWriter?.withPrepared && !input.dismiss && !input.script
      ? await runSecretWriter.withPrepared(prisma, input, commit)
      : await commit();

  if (!committed) return false;
  if (committed.approval) {
    await recordSecurityEvent({
      type: "approval.decided",
      userId: input.answeredByUserId,
      spaceId: input.spaceId,
      metadata: {
        decision: committed.approval.decision,
        effectKind: committed.approval.effectKind,
        runId: input.runId,
      },
    });
  }
  await notifyRealtime(realtime, committed.threadId, committed.seq);
  return true;
}

/** The caller holds the thread row lock acquired while accepting the new user message. */
export async function retireWaitingQuestionInTransaction(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; threadId: string; botId: string; runId: string; answer: string; answerMessageId?: string },
): Promise<boolean> {
  const answer = input.answer.trim();
  if (!answer) return false;
  const where = {
    id: input.runId,
    spaceId: input.spaceId,
    threadId: input.threadId,
    botId: input.botId,
    status: "waiting_input",
  };
  const run = await tx.run.findFirst({ where, select: { taskId: true, userId: true } });
  if (!run) return false;
  const messages = await tx.message.findMany({
    where: { threadId: input.threadId, runId: input.runId, role: "bot" },
    select: { id: true, blocks: true },
  });
  const questions = [];
  for (const message of messages) {
    const parsed = MessageBlockSchema.array().safeParse(message.blocks);
    if (!parsed.success) return false;
    const pending = parsed.data.filter(
      (block) => block.kind === "ask" && block.status !== "answered",
    );
    // Never implicitly dismiss credentials or authorize an external effect, even on a mixed card.
    if (
      pending.some(
        (block) => block.kind === "ask" && (block.input === "secret" || block.approvalEffectId),
      )
    )
      return false;
    if (pending.length) {
      questions.push({
        id: message.id,
        blocks: parsed.data.map((block) =>
          pending.includes(block)
            ? // A retired location card keeps no text and no outcome: it shows as no longer active.
              {
                ...block,
                status: "answered" as const,
                ...(isLocationAskBlock(block) || (block.kind === "ask" && Boolean(block.appLaunch))
                  ? { answer: "" }
                  : { answer, ...(input.answerMessageId ? { answerMessageId: input.answerMessageId } : {}) }),
              }
            : block,
        ),
      });
    }
  }
  if (!questions.length) return false;
  const now = new Date();
  const retired = await tx.run.updateMany({
    where,
    data: {
      status: "cancelled",
      completedAt: now,
      checkpoint: null,
      leaseOwner: null,
      leaseExpiresAt: null,
    },
  });
  if (retired.count !== 1) return false;
  await tx.externalEffect.deleteMany({
    where: { runId: input.runId, kind: RUN_TURN_CHECKPOINT_KIND, status: RUN_TURN_CHECKPOINT_KIND },
  });
  await deleteRunSecretsInTransaction(tx, [
    { id: input.runId, userId: run.userId, spaceId: input.spaceId },
  ]);
  await tx.attempt.updateMany({
    where: { runId: input.runId, status: "waiting_input" },
    data: { status: "cancelled", finishedAt: now },
  });
  await tx.task.updateMany({
    where: { id: run.taskId, runs: { none: { status: { in: [...ACTIVE_RUN_STATUSES] } } } },
    data: { status: "cancelled" },
  });
  for (const question of questions) {
    await tx.message.update({ where: { id: question.id }, data: { blocks: question.blocks } });
    await appendEventInTransaction(tx, {
      ...input,
      type: "thread.message.updated",
      allowCancelledRun: true,
      payload: { messageId: question.id, role: "bot", blocks: question.blocks },
    });
  }
  await appendEventInTransaction(tx, { ...input, type: "run.cancelled", payload: {} });
  return true;
}

/** Answer a waiting question ask with composer free-text. Approval and secret cards stay on the card path. */
export async function answerWaitingRunWithTextInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    threadId: string;
    runId: string;
    answeredByUserId: string;
    answer: string;
    beforeMessageSeq?: number;
    answerMessageId?: string;
    nativeAnswer?: "composer";
    /** Explicit reaction target; composer replies must pass the latest-message check. */
    messageId?: string;
  },
): Promise<{ threadId: string; seq: number } | null> {
  const answer = input.answer.trim();
  if (!answer) return null;
  const found = await findPendingAsk(tx, input);
  if (!found) return null;
  // A location card answers only on the card; a composer message is an ordinary message and
  // retires the card instead.
  if (
    isApprovalAskBlock(found.pendingAsk) ||
    isSecretAskBlock(found.pendingAsk) ||
    isLocationAskBlock(found.pendingAsk) ||
    Boolean(found.pendingAsk.appLaunch)
  )
    return null;
  if (input.messageId !== undefined) {
    if (input.messageId !== found.messageId) return null;
  } else {
    // Reactions are projected beneath their target, not new transcript messages.
    let beforeSeq = input.beforeMessageSeq;
    while (true) {
      const latest = await tx.message.findFirst({
        where: {
          threadId: input.threadId,
          ...(beforeSeq === undefined ? {} : { seq: { lt: beforeSeq } }),
        },
        orderBy: { seq: "desc" },
        select: { id: true, seq: true, role: true, blocks: true, replyToMessageId: true },
      });
      if (!latest) return null;
      if (!messageReaction({ ...latest, blocks: latest.blocks as MessageBlock[] })) {
        if (latest.id !== found.messageId) return null;
        break;
      }
      beforeSeq = latest.seq;
    }
  }
  return commitAnswerRunInput(tx, { ...input, messageId: found.messageId, answer });
}

export async function pauseRunForInput(
  prisma: PrismaClient,
  input: PauseRunForInput,
  realtime?: RealtimeFanout,
): Promise<FinalizeRunResult | false> {
  const committed = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Thread row first, then run rows — the same order as clearThread and finalizeRun, so a
    // concurrent clear cannot deadlock against this transaction.
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    const paused = await tx.run.updateMany({
      where: {
        id: input.runId,
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        status: "running",
        leaseOwner: input.leaseOwner,
        leaseFence: input.leaseFence,
      },
      data: {
        status: "waiting_input",
        leaseOwner: null,
        leaseExpiresAt: null,
        ...(input.modelSwitchApproval
          ? { checkpoint: `${input.nativeClaudeQuotaApproval ? "native_claude_quota" : "model_switch"}_pending:${input.modelSwitchApproval}` }
          : input.offeredActions?.length
          ? { checkpoint: choiceAskCheckpoint(input.offeredActions) }
          : {}),
      },
    });
    if (paused.count !== 1) return null;
    await expireComputerExecutionLeases(tx, { runId: input.runId });

    const attempt = await tx.attempt.updateMany({
      where: {
        id: input.attemptId,
        runId: input.runId,
        fence: input.leaseFence,
        status: "running",
      },
      data: { status: "waiting_input", finishedAt: new Date() },
    });
    if (attempt.count !== 1) throw new Error("Active run attempt was not available to pause");

    const message = await createThreadMessageInTransaction(tx, {
      threadId: input.threadId,
      role: "bot",
      blocks: input.blocks,
      botId: input.botId,
      runId: input.runId,
    });
    const response = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      type: "thread.message.created",
      runId: input.runId,
      payload: { messageId: message.id, role: "bot", blocks: input.blocks },
    });
    const waitingEvent = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      type: "run.waiting_input",
      runId: input.runId,
      payload: {},
    });
    await tx.event.deleteMany({ where: { runId: input.runId, type: "thread.progress" } });
    const continuationRunId = await createPendingSteeringRun(tx, input);
    return {
      threadId: waitingEvent.threadId,
      seq: waitingEvent.seq,
      continuationRunId,
      firstResponseRunId: response.firstResponse ? input.runId : undefined,
    };
  });

  if (!committed) return false;
  await notifyCommittedEvent(
    prisma,
    realtime,
    committed.threadId,
    committed.seq,
    committed.firstResponseRunId,
  );
  return { continuationRunId: committed.continuationRunId };
}

export async function pauseRunForTakeover(
  prisma: PrismaClient,
  input: PauseRunForTakeover,
  realtime?: RealtimeFanout,
): Promise<boolean> {
  const committed = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    const paused = await tx.run.updateMany({
      where: {
        id: input.runId,
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        status: "running",
        leaseOwner: input.leaseOwner,
        leaseFence: input.leaseFence,
      },
      data: {
        status: "waiting_takeover",
        leaseOwner: null,
        leaseExpiresAt: null,
        checkpoint: null,
      },
    });
    if (paused.count !== 1) return null;

    const attempt = await tx.attempt.updateMany({
      where: {
        id: input.attemptId,
        runId: input.runId,
        fence: input.leaseFence,
        status: "running",
      },
      data: { status: "waiting_takeover", finishedAt: new Date() },
    });
    if (attempt.count !== 1) throw new Error("Active run attempt was not available to pause");

    const now = new Date();
    // Serialize with concurrent computer/takeover grants that mutate the same row.
    await tx.$queryRaw`
      SELECT id FROM computers WHERE id = ${input.computerId} AND "spaceId" = ${input.spaceId} FOR UPDATE`;
    const computer = await tx.computer.findFirst({
      where: { id: input.computerId, spaceId: input.spaceId },
      select: {
        controlHolder: true,
        controlBotId: true,
        controlLeaseId: true,
        controlLeaseExpiresAt: true,
      },
    });
    const activeUserLease = Boolean(
      computer?.controlHolder === "user" &&
        computer.controlLeaseId &&
        computer.controlLeaseExpiresAt &&
        computer.controlLeaseExpiresAt.getTime() > now.getTime(),
    );
    // Keep an active same-bot user lease so Skip / I'm done appear immediately.
    // Preserve another bot's active lease — computer/takeover owns revocation. Do not attach
    // this run to that lease: release validates controlBotId and could clear the binding without
    // resuming the waiting run. The requesting bot's takeover flow binds it after revocation.
    // Otherwise clear stale control, but bind controlRunId so takeoverRequested is true.
    const retainControl = Boolean(activeUserLease && computer?.controlBotId === input.botId);
    const preserveForeignLease = Boolean(
      activeUserLease && computer?.controlBotId && computer.controlBotId !== input.botId,
    );
    const marked = await tx.computer.updateMany({
      where: { id: input.computerId, spaceId: input.spaceId },
      data: retainControl
        ? { state: "running", controlRunId: input.runId }
        : preserveForeignLease
          ? { state: "running" }
          : {
              state: "running",
              controlHolder: "none",
              controlLeaseId: null,
              controlLeaseExpiresAt: null,
              controlBotId: null,
              controlRunId: input.runId,
            },
    });
    if (marked.count !== 1) throw new Error("Computer was not available to mark for takeover");

    const waitingEvent = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      type: "computer.takeover.requested",
      runId: input.runId,
      payload: {
        reason: input.reason,
        takeoverRequested: true,
        retainedControl: retainControl,
      },
    });
    await tx.event.deleteMany({ where: { runId: input.runId, type: "thread.progress" } });
    return { threadId: waitingEvent.threadId, seq: waitingEvent.seq };
  });

  if (!committed) return false;
  await notifyRealtime(realtime, committed.threadId, committed.seq);
  return true;
}

export async function finalizeComputerControlRelease(
  prisma: PrismaClient,
  input: FinalizeComputerControlReleaseInput,
  realtime?: RealtimeFanout,
): Promise<FinalizeComputerControlReleaseResult | false> {
  if (!input.leaseId && !input.runId) return false;
  const committed = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const cleared = await tx.computer.updateMany({
      where: input.leaseId
        ? {
            id: input.computerId,
            spaceId: input.spaceId,
            controlBotId: input.botId,
            controlLeaseId: input.leaseId,
            controlRunId: input.runId,
          }
        : {
            id: input.computerId,
            spaceId: input.spaceId,
            controlHolder: "none",
            controlBotId: null,
            controlLeaseId: null,
            controlRunId: input.runId,
          },
      data: {
        controlHolder: input.holder,
        controlLeaseId: null,
        controlLeaseExpiresAt: null,
        controlBotId: null,
        controlRunId: null,
      },
    });
    if (cleared.count !== 1) return null;

    const checkpoint =
      input.reason === "skipped" || input.reason === "expired" ? "takeover-skipped" : "takeover";
    const resumed = input.runId
      ? await tx.run.updateMany({
          where: {
            id: input.runId,
            spaceId: input.spaceId,
            botId: input.botId,
            status: "waiting_takeover",
          },
          data: {
            status: "queued",
            checkpoint,
          },
        })
      : { count: 0 };
    // A steered continue may already hold the run as leased/running. Stamp the
    // checkpoint without stealing the lease so the worker can restore tools.
    const stamped =
      input.runId && resumed.count !== 1
        ? await tx.run.updateMany({
            where: {
              id: input.runId,
              spaceId: input.spaceId,
              botId: input.botId,
              status: { in: ["leased", "running"] },
            },
            data: { checkpoint },
          })
        : { count: 0 };
    const runId = resumed.count === 1 || stamped.count === 1 ? input.runId : null;

    const bot = await tx.bot.findFirst({
      where: { id: input.botId, spaceId: input.spaceId },
      select: { thread: { select: { id: true } } },
    });
    if (!bot?.thread) return { threadId: null, seq: null, runId };

    // The card lives on the run thread. A group run is not the bot's own thread.
    // Computer row is already locked above. Lock the thread after that, before
    // reading the card. Chat send (#1406) commits its thread lock in
    // sendUserMessage / sendThreadMessage before it calls release, so it does
    // not hold the thread while this transaction holds the computer. Keeping
    // computer-then-thread matches that split and this function's existing order.
    let runThreadId: string | null = null;
    if (input.runId) {
      const waiting = await tx.run.findUnique({
        where: { id: input.runId },
        select: { threadId: true, status: true },
      });
      runThreadId = waiting?.threadId ?? null;
      if (runThreadId) {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${runThreadId} FOR UPDATE`;
      }
      // A stopped run cannot write history, and the release must still clear the lease.
      if (runThreadId && waiting?.status !== "cancelled") {
        await settleReleasedTakeoverCardsInTransaction(tx, {
          spaceId: input.spaceId,
          threadId: runThreadId,
          botId: input.botId,
          runId: input.runId,
          reason: input.reason,
        });
      }
    }

    const event = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: runThreadId ?? bot.thread.id,
      botId: input.botId,
      runId: runId ?? undefined,
      type: "computer.takeover.released",
      payload: {
        holder: input.holder,
        leaseId: input.leaseId,
        reason: input.reason,
      },
    });
    return { threadId: event.threadId, seq: event.seq, runId };
  });

  if (!committed) return false;
  if (committed.threadId && committed.seq !== null) {
    await notifyRealtime(realtime, committed.threadId, committed.seq);
  }
  return { runId: committed.runId };
}

/**
 * Clear a pending takeover computer card when the run resumes.
 * Release already settles the card; this covers a card that is still pending.
 * No message write and no notify when nothing is pending.
 */
export async function settleReleasedTakeoverCards(
  prisma: PrismaClient,
  input: { spaceId: string; threadId: string; botId: string; runId: string; reason: unknown },
  notify?: (threadId: string, seq: number) => Promise<void>,
): Promise<void> {
  const seq = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    return settleReleasedTakeoverCardsInTransaction(tx, input);
  });
  if (seq !== null) await notify?.(input.threadId, seq);
}

async function settleReleasedTakeoverCardsInTransaction(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; threadId: string; botId: string; runId: string; reason: unknown },
): Promise<number | null> {
  const messages = await tx.message.findMany({
    where: { threadId: input.threadId, runId: input.runId, role: "bot" },
    select: { id: true, blocks: true },
  });
  let lastSeq: number | null = null;
  for (const message of messages) {
    const parsed = MessageBlockSchema.array().safeParse(message.blocks);
    if (!parsed.success) continue;
    const blocks = releasedTakeoverComputerBlocks(parsed.data, input.reason);
    if (!blocks) continue;
    await tx.message.update({
      where: { id: message.id },
      data: { blocks: blocks as Prisma.InputJsonValue },
    });
    const updated = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      type: "thread.message.updated",
      runId: input.runId,
      payload: { messageId: message.id, role: "bot", blocks },
    });
    lastSeq = updated.seq;
  }
  return lastSeq;
}

export async function appendEvent(
  prisma: PrismaClient,
  input: AppendEventInput,
  realtime?: RealtimeFanout,
  analytics?: ProductAnalytics,
): Promise<ProductEvent> {
  // Concurrent writers in one thread (group members, bot messages) can deadlock on the thread row.
  const event = await withTransactionRetry(() =>
    prisma.$transaction(
      (tx: Prisma.TransactionClient) => appendEventInTransaction(tx, input),
      THREAD_WRITE_TRANSACTION_OPTIONS,
    ),
  );
  if (
    input.runId &&
    (input.type === "run.started" || input.type === "run.completed" || input.type === "run.failed")
  ) {
    void captureRunAnalytics(prisma, analytics, input.runId, input.type);
  }
  const productEvent = mapProductEvent(event);
  await notifyCommittedEvent(
    prisma,
    realtime,
    event.threadId,
    event.seq,
    event.firstResponse ? input.runId : undefined,
  );
  return productEvent;
}

export async function finalizeRun(
  prisma: PrismaClient,
  input: FinalizeRunInput,
  realtime?: RealtimeFanout,
  analytics?: ProductAnalytics,
): Promise<FinalizeRunResult | false> {
  let withheld = false;
  const committed = await withTransactionRetry(() => finalizeRunOnce(prisma, input)).catch(async (error: unknown) => {
    if (!(error instanceof PrivatePublicationWithheld) || input.outcome !== "completed") throw error;
    // Nothing of the reply was written: end the run quiet instead (lease still required).
    withheld = true;
    return withTransactionRetry(() => finalizeRunOnce(prisma, {
      ...input, blocks: [], quiet: true, proactiveNotice: undefined, nextPrompt: undefined, nextPromptPending: undefined,
      privateRun: { requireLiveLease: true },
    }));
  });
  if (!committed) return false;
  await notifyRealtime(realtime, committed.threadId, committed.seq);
  if (committed.taskReport?.seq != null)
    await notifyRealtime(realtime, committed.taskReport.threadId, committed.taskReport.seq);
  if (committed.routineMarker)
    await notifyRealtime(realtime, committed.routineMarker.threadId, committed.routineMarker.seq);
  const timing = await readRunTimingFields(prisma, input.runId);
  if (committed.firstResponse) {
    getLogger().info("run.first_response", { "run.id": input.runId, ...timing });
  }
  getLogger().info("run.finished", {
    "run.id": input.runId,
    "run.outcome": committed.status,
    ...timing,
    "space.id": input.spaceId,
    "thread.id": input.threadId,
    "bot.id": input.botId,
  });
  void captureRunAnalytics(prisma, analytics, input.runId, `run.${committed.status}`);
  return {
    continuationRunId: committed.continuationRunId,
    ...(committed.taskReport ? { taskReport: committed.taskReport } : {}),
    ...(committed.routineMarker ? { routineMarker: committed.routineMarker } : {}),
    ...(committed.recoveryRunId ? { recoveryRunId: committed.recoveryRunId } : {}),
    ...(withheld ? { withheld: true as const } : {}),
  };
}

/** Stamps one turn-level wall-clock duration on the final tool block. */
export function completedRunBlocks(
  blocks: MessageBlock[],
  startedAt: Date | null,
  completedAt: Date,
): MessageBlock[] {
  if (!startedAt) return blocks;
  const durationMs = completedAt.getTime() - startedAt.getTime();
  if (!Number.isFinite(durationMs) || durationMs < 0) return blocks;
  const index = blocks.findLastIndex((block) => block.kind === "steps");
  if (index < 0) return blocks;
  return blocks.map((block, blockIndex) =>
    blockIndex === index && block.kind === "steps"
      ? { ...block, durationMs: Math.round(durationMs) }
      : block,
  );
}

/**
 * Transactions that take the thread row: its lock is shared with sends, finalizers and
 * reconcilers, and Prisma's 5s default counts the wait for it, so a short database stall would
 * expire an event write and fail the run that made it (P2028 on event.create).
 */
export const THREAD_WRITE_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 20_000 } as const;
const FINALIZE_TRANSACTION_OPTIONS = THREAD_WRITE_TRANSACTION_OPTIONS;

async function finalizeRunOnce(
  prisma: PrismaClient,
  input: FinalizeRunInput,
): Promise<{
  threadId: string;
  seq: number;
  continuationRunId: string | null;
  firstResponse: boolean;
  taskReport: QueuedTaskReport | null;
  routineMarker: QueuedRoutineRunMarker | null;
  recoveryRunId: string | null;
  status: "completed" | "failed";
} | null> {
  // A routine run that reports its own failure did its turn: its answer is a normal reply, its
  // steering is answered, and only its status and error say that it failed.
  const reportedFailure =
    input.outcome === "completed" ? input.reportedFailure?.trim() || undefined : undefined;
  const status = reportedFailure ? "failed" : input.outcome;
  const error = input.outcome === "failed" ? input.error : (reportedFailure ?? null);
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${input.threadId} FOR UPDATE`;
    let writableRun: { startedAt: Date | null; userId: string } | undefined;
    try {
      writableRun = await assertRunCanWriteHistory(tx, input.runId);
    } catch (error) {
      if (error instanceof RunHistoryWriteError) return null;
      throw error;
    }
    // A private reply is posted only while its sources are still what it was written from; a read
    // that fails counts as changed. Checked before anything is written, so a refusal rolls back.
    if (input.privateRun?.stillCurrent && input.outcome === "completed" && input.blocks.length > 0) {
      const current = await input.privateRun.stillCurrent(tx).catch(() => false);
      if (!current) throw new PrivatePublicationWithheld();
    }
    // Read after the locks: a private run's lease must still be live now, not when it asked.
    const now = new Date();
    const terminal = await tx.run.updateMany({
      where: {
        id: input.runId,
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        taskId: input.taskId,
        status: "running",
        leaseOwner: input.leaseOwner,
        leaseFence: input.leaseFence,
        ...(input.privateRun?.requireLiveLease ? { leaseExpiresAt: { gt: now } } : {}),
      },
      data: {
        status,
        error,
        completedAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        ...(input.outcome === "completed" && input.quiet && !reportedFailure ? { quiet: true } : {}),
      },
    });
    if (terminal.count !== 1) return null;
    // The conversation keeps how this turn ended, under the thread lock taken above.
    await recordThreadTurnOutcome(tx, {
      threadId: input.threadId,
      runIds: [input.runId],
      outcome: status,
      error,
    });
    await tx.externalEffect.deleteMany({
      where: {
        runId: input.runId,
        kind: RUN_TURN_CHECKPOINT_KIND,
        status: RUN_TURN_CHECKPOINT_KIND,
      },
    });

    const attempt = await tx.attempt.updateMany({
      where: {
        id: input.attemptId,
        runId: input.runId,
        fence: input.leaseFence,
        status: "running",
      },
      data: {
        status,
        error,
        finishedAt: now,
      },
    });
    if (attempt.count !== 1) throw new Error("Active run attempt was not available to finalize");

    const task = await tx.task.updateMany({
      where: {
        id: input.taskId,
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
      },
      data: { status },
    });
    if (task.count !== 1) throw new Error("Run task was not available to finalize");

    if (input.outcome === "failed") {
      // Before the partial reply below is saved: a reply the failure cut short answers no
      // steering, so the steering it was answering still gets a run of its own.
      await discardAnsweredSteering(tx, input);
      const { sourceMessage } = await tx.run.findUniqueOrThrow({
        where: { id: input.runId },
        select: { sourceMessage: { select: { seq: true } } },
      });
      // A continuation's source is the newest steering it was created for. Only newer
      // messages justify another run after failure, even if setup failed before claiming.
      await tx.steeringMessage.updateMany({
        where: {
          runId: input.runId,
          message: sourceMessage ? { seq: { gt: sourceMessage.seq } } : undefined,
        },
        data: { runId: null },
      });
    }
    let firstResponse = false;
    const reactionTo = input.outcome === "completed" ? input.reactionToMessageId : undefined;
    const reactionTarget = reactionTo ? await tx.message.findFirst({
      where: { id: reactionTo, threadId: input.threadId, role: "user", sourceRuns: { some: { id: input.runId } } },
      select: { id: true },
    }) : undefined;
    const replyBlocks = reactionTo && !reactionTarget ? [] : input.outcome === "completed"
      ? completedRunBlocks(input.blocks, writableRun?.startedAt ?? null, now)
      : (input.partialReply ?? []);
    if (replyBlocks.length > 0) {
      const message = await createThreadMessageInTransaction(tx, {
        threadId: input.threadId,
        role: "bot",
        blocks: replyBlocks,
        botId: input.botId,
        runId: input.runId,
        replyToMessageId: reactionTarget?.id,
        ...(input.outcome === "completed"
          ? { markUnread: input.markUnread }
          : { clientNonce: partialReplyClientNonce(input.runId) }),
      });
      const response = await appendEventInTransaction(tx, {
        spaceId: input.spaceId,
        threadId: input.threadId,
        botId: input.botId,
        type: "thread.message.created",
        runId: input.runId,
        payload: {
          messageId: message.id, role: "bot", blocks: replyBlocks,
          ...(input.outcome === "completed" && !reportedFailure && input.routineNotice ? { routineNotice: input.routineNotice } : {}),
          ...(input.outcome === "completed" && input.proactiveNotice && !input.proactiveNotice.interrupt
            ? { quietLook: true } : {}),
          ...(reactionTarget ? { replyToMessageId: reactionTarget.id } : {}),
        },
      });
      firstResponse = response.firstResponse;
    }
    const lastEvent = await appendEventInTransaction(tx, {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      type: status === "completed" ? "run.completed" : "run.failed",
      runId: input.runId,
      payload: status === "completed" && input.outcome === "completed"
        ? {
            ...(input.nextPrompt === undefined ? {} : { nextPrompt: input.nextPrompt }),
            ...(input.outcome === "completed" && !reportedFailure && input.routineNotice ? { routineNotice: input.routineNotice } : {}),
            ...(input.nextPromptPending ? { nextPromptPending: true } : {}),
            ...(input.lookUnavailable ? { notice: "look:unavailable", quietLook: true } : {}),
            ...(input.proactiveNotice ? {
              notice: input.proactiveNotice.notice,
              lookFingerprint: input.proactiveNotice.lookFingerprint,
              quietLook: !input.proactiveNotice.interrupt,
            } : {}),
          }
        : { error },
    });
    await tx.event.deleteMany({ where: { runId: input.runId, type: "thread.progress" } });
    // A conversation the Mico opened reports this turn to its main chat in the same commit,
    // so a crash after the turn ends cannot lose the report.
    const taskReport = await queueTaskReportInTransaction(tx, {
      threadId: input.threadId,
      runIds: [input.runId],
      outcome: status,
      ...(status === "failed" ? { error } : {}),
    });
    // A routine run in its own conversation marks the main chat in the same commit.
    const routineMarker = await queueRoutineRunMarkerInTransaction(tx, {
      runId: input.runId,
      threadId: input.threadId,
      status,
    });
    // A report or Mico-to-Mico turn cut off by an update or a lost PC connection starts again
    // in this commit, so the person or the teammate waiting on it still gets the result.
    const recoveryRunId =
      input.outcome === "failed"
        ? ((await queueTaskReportRecoveryInTransaction(tx, { runId: input.runId, error, now })) ??
          (await queueBotMessageRecoveryInTransaction(tx, { runId: input.runId, error, now })) ??
          (await queueUserTurnRecoveryInTransaction(tx, { runId: input.runId, error, now })))
        : null;
    if (writableRun) {
      await deleteRunSecretsInTransaction(tx, [
        { id: input.runId, userId: writableRun.userId, spaceId: input.spaceId },
      ]);
    }
    if (input.outcome === "completed") {
      await tx.steeringMessage.deleteMany({
        where: { runId: input.runId, claimedAt: { not: null } },
      });
      await tx.steeringMessage.updateMany({
        where: { runId: input.runId },
        data: { runId: null },
      });
    }
    // A failure the next queued message would repeat (a usage limit, a sign-in) leaves the
    // queue waiting for the person instead of spending it. A routine's own reported failure
    // is an answer, not such a failure.
    const continuationRunId = await createPendingSteeringRun(tx, input, {
      holdQueue: input.outcome === "failed" && queueHoldingFailure(error) !== null,
    });
    await tx.bot.update({ where: { id: input.botId }, data: { updatedAt: now } });
    return {
      threadId: lastEvent.threadId,
      seq: lastEvent.seq,
      continuationRunId,
      firstResponse,
      taskReport,
      routineMarker,
      recoveryRunId,
      status,
    };
  }, FINALIZE_TRANSACTION_OPTIONS);
}

export async function discardAnsweredSteering(
  tx: Prisma.TransactionClient,
  input: { threadId: string; runId: string },
) {
  const lastReply = await tx.message.findFirst({
    where: {
      threadId: input.threadId,
      runId: input.runId,
      role: "bot",
      blocks: { array_contains: [{ kind: "text" }] },
      NOT: ["ask", "computer", "steps", "subagent"].map((kind) => ({
        blocks: { array_contains: [{ kind }] },
      })),
    },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  if (!lastReply) return;
  const claims = await tx.event.findMany({
    where: { threadId: input.threadId, runId: input.runId, type: "run.steering.claimed" },
    select: { payload: true },
  });
  const answeredIds = new Set<string>();
  for (const claim of claims) {
    const payload = claim.payload as { steeringIds?: unknown; nextMessageSeq?: unknown } | null;
    if (!payload || !Array.isArray(payload.steeringIds)) continue;
    for (const id of payload.steeringIds) {
      if (typeof id !== "string") continue;
      if (typeof payload.nextMessageSeq === "number" && payload.nextMessageSeq <= lastReply.seq) {
        answeredIds.add(id);
      }
    }
  }
  // Old runs without a durable claim watermark are deliberately replayed.
  if (answeredIds.size === 0) return;
  await tx.steeringMessage.deleteMany({
    where: { runId: input.runId, claimedAt: { not: null }, id: { in: [...answeredIds] } },
  });
}

/**
 * Queue one follow-up when this bot still has unclaimed steering and no live run.
 * The person's queue (queued_user) goes in its own order (position): its head starts together
 * with the messages right after it from the same author, so several corrections are read in
 * one turn. It stops at a message being edited. It takes its turn among other waiting messages at the
 * time of its oldest message. `preferMessageId` (Send now) starts that queued message next;
 * `holdQueue` leaves the queue waiting after a failure the next message would repeat.
 */
export async function createPendingSteeringRun(
  tx: Prisma.TransactionClient,
  input: { spaceId: string; threadId: string; botId: string },
  options: { preferMessageId?: string; holdQueue?: boolean } = {},
): Promise<string | null> {
  const active = await tx.run.findFirst({
    where: {
      threadId: input.threadId,
      botId: input.botId,
      status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
    },
    select: { id: true },
  });
  if (active) return null;
  const pending = await tx.steeringMessage.findMany({
    where: {
      botId: input.botId,
      runId: null,
      message: { threadId: input.threadId },
    },
    include: {
      message: { select: { id: true, blocks: true, seq: true, clientNonce: true, authorUserId: true } },
    },
    orderBy: [{ message: { seq: "asc" } }, { id: "asc" }],
  });
  if (pending.length === 0) return null;
  const queued = pending.filter((item) => item.originTrigger === "queued_user").sort(compareQueuedRows);
  const others = pending.filter((item) => item.originTrigger !== "queued_user");
  const preferred = options.preferMessageId
    ? queued.find((item) => item.messageId === options.preferMessageId && !item.heldBy)
    : undefined;
  const head = options.holdQueue || queued[0]?.heldBy ? undefined : queued[0];
  const queueSeq = Math.min(...queued.map((item) => item.message.seq));
  const firstOther = others[0];
  // One origin per continuation so a group channel and the owner's private chat are not answered
  // together. The app and the owner's direct line are one private conversation.
  const batch = preferred
    ? [preferred]
    : firstOther && (!head || firstOther.message.seq < queueSeq)
      ? others.filter((item) => steeringOrigin(item) === steeringOrigin(firstOther))
      : head
        ? queuedRunFrom(queued, head)
        : [];
  if (batch.length === 0) return null;
  const origin = steeringOrigin(batch[0]!);
  const externalDelivery = origin === "webhook" || origin.startsWith(MICO_SCRIPT_DELIVERY_NONCE);
  // The newest message: a failure releases only rows newer than the source, so a reordered queue
  // batch must not name an older one.
  const source = batch.reduce((newest, item) => (item.message.seq > newest.message.seq ? item : newest));
  const modelPin = continuationModelPin(batch);
  const task = await tx.task.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      threadId: input.threadId,
      userId: batch[0]!.userId,
      prompt:
        externalDelivery
          ? blocksToAgentHistoryText(source.message.blocks as MessageBlock[])
          : origin === "agent_task"
            ? agentTaskMessagePrompt(batch.map((item) => taskBriefText(item.message.blocks)))
            : STEERING_CONTINUATION_PROMPT,
      status: "queued",
    },
  });
  const run = await tx.run.create({
    data: {
      spaceId: input.spaceId,
      botId: input.botId,
      threadId: input.threadId,
      taskId: task.id,
      userId: batch[0]!.userId,
      // A Space member's next message in their conversation is still their turn (specs/space-members).
      ...(source.message.authorUserId ? { requestedByUserId: source.message.authorUserId } : {}),
      status: "queued",
      // A private continuation is a follow-up the owner wrote only when every message in it came
      // from the app; one direct-line delivery keeps it messaging, so it is never owner-started.
      // Rows queued before origins were recorded are recognized by their channel message.
      trigger:
        externalDelivery
          ? "webhook"
          : origin === "agent_task"
            ? "agent_task"
          : origin === "private" &&
              batch.every(
                (item) => (item.originTrigger === null || item.originTrigger === "queued_user") && !hasChannelMessage(item.message.blocks),
              )
            ? "follow_up"
            : "messaging",
      sourceMessageId: source.message.id,
      ...(modelPin ?? {}),
    },
  });
  await tx.steeringMessage.updateMany({
    where: { id: { in: batch.map((item) => item.id) }, runId: null },
    data: { runId: run.id, claimedAt: null },
  });
  return run.id;
}

/** The queue's head plus the messages right after it by the same author, up to one being edited. */
function queuedRunFrom<
  T extends { userId: string; heldBy?: string | null; message: { authorUserId?: string | null } },
>(queued: readonly T[], head: T): T[] {
  const run = [head];
  for (const item of queued.slice(queued.indexOf(head) + 1)) {
    if (item.heldBy || item.userId !== head.userId) break;
    if ((item.message.authorUserId ?? null) !== (head.message.authorUserId ?? null)) break;
    run.push(item);
  }
  return run;
}

function continuationModelPin(
  batch: ReadonlyArray<{
    modelProvider?: string | null;
    modelId?: string | null;
    thinkingLevel?: string | null;
  }>,
) {
  const first = batch[0];
  if (!first?.modelProvider || !first.modelId) return null;
  const agreed = batch.every(
    (item) =>
      item.modelProvider === first.modelProvider &&
      item.modelId === first.modelId &&
      (item.thinkingLevel ?? null) === (first.thinkingLevel ?? null),
  );
  if (!agreed) return null;
  return {
    modelProvider: first.modelProvider,
    modelId: first.modelId,
    thinkingLevel: first.thinkingLevel ?? null,
    modelPinned: true,
  };
}

function taskBriefText(blocks: unknown): string {
  const list = Array.isArray(blocks) ? (blocks as MessageBlock[]) : [];
  return list.flatMap((block) => (block.kind === "task_brief" ? [block.text] : [])).join("\n\n");
}

function hasChannelMessage(blocks: unknown): boolean {
  return (blocks as MessageBlock[]).some((block) => block.kind === "channel_message");
}

function steeringOrigin(item: {
  originTrigger: string | null;
  message: { blocks: unknown; clientNonce?: string | null };
}): string {
  if (item.originTrigger === "webhook") {
    const nonce = item.message.clientNonce;
    return nonce?.startsWith(MICO_SCRIPT_DELIVERY_NONCE) ? nonce : "webhook";
  }
  // A message_task follow-up gets its own turn, apart from what the person wrote there.
  if (item.originTrigger === "agent_task") return "agent_task";
  if (item.originTrigger !== "messaging") return "private";
  const channelId = messagingChannelId(item.message.blocks as MessageBlock[] | undefined);
  return channelId ? `channel:${channelId}` : "private";
}

export async function appendEventInTransaction(
  tx: Prisma.TransactionClient,
  input: AppendEventInput,
) {
  const thread = await tx.thread.update({
    where: { id: input.threadId },
    data: { nextEventSeq: { increment: 1 } },
    select: { nextEventSeq: true },
  });
  // run.cancelled is appended after the run row already reads cancelled, so it
  // asserts the terminal status where every other event needs a writable run.
  let firstResponseAt: Date | null | undefined;
  if (input.type === "run.cancelled") {
    await assertRunIsCancelled(tx, input.runId);
  } else {
    firstResponseAt = (
      await assertRunCanWriteHistory(tx, input.runId, { allowCancelled: input.allowCancelledRun })
    )?.firstResponseAt;
  }
  // Unpaired UTF-16 surrogates (e.g. a split emoji high half) are invalid JSON for Postgres.
  const payload = sanitizeJsonValue(input.payload);
  const event = await tx.event.create({
    data: {
      spaceId: input.spaceId,
      threadId: input.threadId,
      botId: input.botId,
      seq: thread.nextEventSeq - 1,
      type: input.type,
      payload: payload as Prisma.InputJsonValue,
      runId: input.runId,
    },
  });
  const firstResponse = Boolean(
    input.runId &&
      !firstResponseAt &&
      isRunResponse(input.type, input.payload) &&
      (
        await tx.run.updateMany({
          where: { id: input.runId, firstResponseAt: null },
          data: { firstResponseAt: event.createdAt },
        })
      ).count === 1,
  );
  return { ...event, firstResponse };
}

/** Timing metadata is returned by the transaction that recorded first output. */
async function notifyCommittedEvent(
  prisma: PrismaClient,
  realtime: RealtimeFanout | undefined,
  threadId: string,
  seq: number,
  firstResponseRunId?: string,
): Promise<void> {
  await notifyRealtime(realtime, threadId, seq);
  if (!firstResponseRunId) return;
  getLogger().info("run.first_response", {
    "run.id": firstResponseRunId,
    ...(await readRunTimingFields(prisma, firstResponseRunId)),
  });
}

async function notifyRealtime(
  realtime: RealtimeFanout | undefined,
  threadId: string,
  cursor: number,
): Promise<void> {
  await realtime?.publish(threadTopic(threadId), JSON.stringify({ cursor })).catch(() => undefined);
}

export async function eventsAfter(
  prisma: PrismaClient,
  threadId: string,
  cursor: number,
  limit?: number,
) {
  return prisma.event.findMany({
    where: { threadId, seq: { gt: cursor } },
    orderBy: { seq: "asc" },
    ...(limit ? { take: limit } : {}),
  });
}

export async function* followThreadEvents(
  prisma: PrismaClient,
  threadId: string,
  cursor: number,
  realtime?: RealtimeFanout,
  signal?: AbortSignal,
  catchUpMs = realtime ? PUSH_CATCH_UP_MS : POLL_ONLY_CATCH_UP_MS,
): AsyncGenerator<ProductEvent> {
  let seq = cursor;
  const latch = new ChangeLatch();
  const unsubscribe = realtime
    ? await realtime
        .subscribe(threadTopic(threadId), () => latch.notify())
        .catch(() => async () => {})
    : async () => {};
  try {
    while (!signal?.aborted) {
      const observedGeneration = latch.generation;
      let batchSize = 0;
      do {
        const events = await eventsAfter(prisma, threadId, seq, EVENT_BATCH_SIZE);
        batchSize = events.length;
        for (const event of events) {
          seq = event.seq;
          yield mapProductEvent(event);
        }
      } while (batchSize === EVENT_BATCH_SIZE && !signal?.aborted);
      if (signal?.aborted) break;
      await latch.waitForChange(observedGeneration, catchUpMs, signal);
    }
  } finally {
    await unsubscribe();
  }
}

function threadTopic(threadId: string): string {
  return `thread:${threadId}`;
}

function mapProductEvent(event: {
  id: string;
  spaceId: string;
  threadId: string;
  botId: string;
  seq: number;
  type: string;
  payload: unknown;
  runId: string | null;
  createdAt: Date;
}): ProductEvent {
  let payload = event.payload as Record<string, unknown>;
  if (event.type === "thread.message.updated" && payload?.gymAnswer) {
    payload = { ...payload };
    delete payload.gymAnswer;
  }
  return {
    id: event.id,
    spaceId: event.spaceId,
    threadId: event.threadId,
    botId: event.botId,
    seq: event.seq,
    type: event.type as ProductEvent["type"],
    runId: event.runId ?? undefined,
    createdAt: event.createdAt.toISOString(),
    payload,
  };
}

class ChangeLatch {
  generation = 0;
  private wake: (() => void) | undefined;

  notify(): void {
    this.generation += 1;
    this.wake?.();
  }

  async waitForChange(expected: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.generation !== expected || signal?.aborted) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        if (this.wake === finish) this.wake = undefined;
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.wake = finish;
      signal?.addEventListener("abort", finish, { once: true });
      if (this.generation !== expected || signal?.aborted) finish();
    });
  }
}

async function captureRunAnalytics(
  prisma: PrismaClient,
  analytics: ProductAnalytics | undefined,
  runId: string,
  type: "run.started" | "run.completed" | "run.failed",
): Promise<void> {
  if (!analytics) return;
  try {
    const run = await prisma.run.findUnique({
      where: { id: runId },
      select: {
        userId: true,
        trigger: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
      },
    });
    if (!run) return;
    const trigger = AnalyticsTrigger.safeParse(run.trigger);
    if (!trigger.success) return;
    const identity = {
      id: runId,
      at: (type === "run.started" ? run.startedAt : run.completedAt) ?? run.createdAt,
    };
    if (type === "run.failed")
      analytics.capture(run.userId, { name: "run_failed", trigger: trigger.data }, identity);
    else
      analytics.capture(
        run.userId,
        { name: type === "run.started" ? "run_started" : "run_completed", trigger: trigger.data },
        identity,
      );
  } catch {
    // Measurement must never turn a committed run into a failed request or worker job.
    getLogger().warn("Run analytics unavailable.");
  }
}

function alwaysAllowedSite(effect: {
  kind: string;
  request: Prisma.JsonValue;
}): string | undefined {
  if (!isSiteFetchTool(effect.kind)) return undefined;
  const request = effect.request as { url?: unknown } | null;
  return typeof request?.url === "string" ? urlSite(request.url) : undefined;
}
