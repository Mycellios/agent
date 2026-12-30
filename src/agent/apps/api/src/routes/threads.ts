import { resetThreadContext, ThreadContextBusyError } from "@mycellios/db";
import { answerMeeting, answerSideQuestion, predictNextPrompt } from "../side-question.js";
import { deleteOwnMessage } from "../delete-own-message.js";
import { isCloudChat } from "../cloud-apps.js";
import { messagePinRoutes, micoPinRoutes } from "./message-pins.js";
import { ORPCError } from "@orpc/server";
import { NativeBotEngineSchema } from "@mycellios/contracts";
import { historyCompactJob, runContinueJob, runJobKey } from "@mycellios/adapter-kit";
import { idleCompactionThread, manualCompactionStart, MANUAL_COMPACTION_RECENT_MESSAGES, settleCallRequest } from "@mycellios/adapters";
import {
  CALL_CLIENT_NONCE_PREFIX,
  callClientNonce,
  callIdFromClientNonce,
  isMicoTaskThread,
  MODEL_REQUIRED_SEND_ERROR,
  QUEUE_HOLDING_RUN_STATUSES,
} from "@mycellios/core";
import {
  AnswerTooLongError,
  gymBot,
  appendEventInTransaction,
  createExternalConversationRepos,
  createRepos,
  createThreadMessageInTransaction,
  IsolationError,
  lockOwnedGroup,
  markAllThreadsRead,
  markNewestReplyUnread,
  touchGroupUpdatedAt,
} from "@mycellios/db";
import { enrichLogContext, getLogger } from "@mycellios/logging";
import {
  ownedProjectPreparation,
  prepareProject,
  projectPreparationStatus,
} from "../project-preparation.js";
import {admitMicoTaskComputer}from"../mico-task-computer.js";
import { restoreArchivedTaskOnSend } from "../task-inbox-conversations.js";
import { withResponseLanguage } from "../response-language.js";
import { retryThreadRun } from "../retry-thread-run.js";
import { threadEventStream } from "../thread-event-stream.js";
import { stopWorkForThread } from "../work-controls.js";
import { browserSessionKey } from "../browser-tabs-relay.js";
import {
  cancelQueuedMessageEdit,
  deleteQueuedMessageNow,
  editQueuedMessage,
  messageQueueState,
  moveQueuedMessageToConversation,
  reorderQueuedMessages,
  saveQueuedMessageDraftNow,
  saveQueuedMessageEditNow,
  sendQueuedMessageNow,
  steerQueuedMessageNow,
} from "../message-queue.js";
import { assertTeachingSendAllowed } from "../taught-skills.js";
import { loadMessagePage } from "../thread-message-pages.js";
import {
  markThreadRead,
  markThreadUnreadFrom,
  reactToThreadMessage,
  resolveThreadSnapshotTarget,
  resolveThreadTarget,
  sendThreadMessage,
  stopThreadRuns,
  threadHead,
  threadSnapshot,
} from "../thread-target.js";
import { mapBotSecretInputError } from "./bots.js";
import { releaseComputerControl } from "./computer.js";
import type { RouterContext } from "./context.js";
import {
  computerContext,
  isUniqueViolation,
  threadNeedsModel,
  THREAD_MESSAGE_PAGE_SIZE,
} from "./shared.js";

/** The card is closed by a marker; the run that follows finishes whatever the call left open. */
/** Deterministic nonce for a call's marker message. The unique (threadId, clientNonce)
 * index makes it the hang-up idempotency key, and the "call:" prefix lets clients derive
 * the marker's callId. User turns carry a uuid suffix, so they never collide. */
export function callMarkerClientNonce(callId: string): string {
  return `${CALL_CLIENT_NONCE_PREFIX}${callId}:marker`;
}

const HANG_UP_PROMPT =
  "The voice call just ended because the user hung up. First call end_call with a short title for the call (leave farewell empty). Hanging up is not consent. Continue only confirmed, unfinished work within its original scope. Check existing tasks and receipts first. Never repeat work already running or retry an uncertain action. Spending, sending or publishing still requires separate explicit approval. Report results with evidence or state what remains pending in a normal chat reply. If nothing is pending, reply with one short sentence.";

export function threadsRoutes(ctx: RouterContext) {
  const { deps, authed, callsEnabled } = ctx;
  // Ephemeral per-server admission and results. Reopening a chat should not spend again.
  const promptSuggestions = new Map<string, { expires: number; text: string }>();
  const suggestingPrompt = new Map<string, Promise<string | null>>();
  const PROMPT_SUGGESTION_TTL_MS = 6 * 60 * 60_000;
  // Only a long-idle conversation skips the paid fallback; a background tab can finish later.
  const PROMPT_SUGGESTION_FRESH_MS = 24 * 60 * 60_000;
  // One more try after a transient model failure; an empty or NONE answer is never retried.
  const PROMPT_SUGGESTION_RETRY_DELAY_MS = 1_000;
  /** Content-free reason a suggestion was not offered, to measure why it rarely appears. */
  const promptMiss = (reason: string, detail?: string): null => {
    getLogger().info("next_prompt.miss", {
      "next_prompt.reason": reason,
      ...(detail ? { "next_prompt.detail": detail } : {}),
    });
    return null;
  };
  // A detached native sample reports right after the turn; OpenCode's tool-free turn is bounded at 15 s.
  const PROMPT_SUGGESTION_NATIVE_WAIT_MS = 18_000;
  const nextPromptEvent = async (threadId: string, runId: string) => {
    const event = await deps.prisma.event.findFirst({
      where: { threadId, runId, type: "run.next_prompt" },
      orderBy: { seq: "desc" },
      select: { payload: true },
    });
    if (!event) return { found: false, text: null };
    const payload = event.payload;
    const text = payload && typeof payload === "object" && !Array.isArray(payload) &&
      typeof payload.text === "string" ? payload.text.trim() : "";
    return { found: true, text: text && text.length <= 240 ? text : null };
  };
  /** Starting a queued message is a send: the same model and teaching checks apply. */
  const assertQueueSendAllowed = async (target: Awaited<ReturnType<typeof resolveThreadTarget>>, actor: Parameters<typeof threadNeedsModel>[1]) => {
    if ((target.kind !== "bot" || !target.bot.agentEngine || target.bot.agentEngine === "pi") &&
      await threadNeedsModel(deps, actor, target.kind === "bot" ? target.bot : undefined))
      throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
    if (target.kind === "bot") await assertTeachingSendAllowed(deps.prisma, actor.spaceId, target.botId);
  };
  return {
    threads: {
      ...messagePinRoutes(ctx),
      cloudAppStatus: authed.threads.cloudAppStatus.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, { botId: input.botId });
        if (!context.sessionId || context.spaceRole !== "owner" || !deps.cloudApps ||
            !isCloudChat(target, context.actor, input.threadId)) return { available: false, devices: [], session: null };
        return deps.cloudApps.status(context.actor, target);
      }),
      cloudAppSend: authed.threads.cloudAppSend.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, { botId: input.botId });
        if (!context.sessionId || context.spaceRole !== "owner" || !deps.cloudApps ||
            !isCloudChat(target, context.actor, input.threadId)) throw new ORPCError("FORBIDDEN");
        await assertQueueSendAllowed(target, context.actor);
        const admission = await deps.cloudApps.admission(context.actor, context.sessionId, target, input.deviceKey, input.text, input.previousRunId);
        const result = await sendThreadMessage(deps, context.actor, target, {
          text: input.text, clientNonce: `pc-request:${input.clientNonce}`,
          responseLocale: context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
        }, undefined, undefined, admission);
        return { runId: result.runId };
      }),
      cloudAppStop: authed.threads.cloudAppStop.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, { botId: input.botId });
        if (!context.sessionId || context.spaceRole !== "owner" || !deps.cloudApps || target.kind !== "bot" ||
            target.bot.userId !== context.actor.userId || target.threadId !== input.threadId) throw new ORPCError("FORBIDDEN");
        await deps.cloudApps.stop(context.actor, target, input.runId);
        return { ok: true as const };
      }),
      meeting: authed.threads.meeting.handler(async ({ context, input }) => {
        const { actor, signal } = context;
        if (input.userId !== actor.userId || input.spaceId !== actor.spaceId ||
          !await deps.prisma.bot.findFirst({ where: { id: input.botId, spaceId: actor.spaceId, userId: actor.userId }, select: { id: true } }))
          throw new ORPCError("FORBIDDEN");
        if (!deps.sideQuestions) throw new ORPCError("SERVICE_UNAVAILABLE");
        if (input.mode === "check") return { answer: "" };
        if (!input.transcript.trim()) throw new ORPCError("BAD_REQUEST");
        return answerMeeting(deps, actor, input, signal);
      }),
      sideQuestionAvailable: authed.threads.sideQuestionAvailable.handler(async ({ context, input }) => {
        await resolveThreadTarget(deps.prisma, context.actor, input);
        return deps.sideQuestions
          ? { available: true, extendedHistory: true as const }
          : { available: false };
      }),
      sideQuestion: authed.threads.sideQuestion.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        return answerSideQuestion(deps, context.actor, target, input, context.signal);
      }),
      suggestNextPrompt: authed.threads.suggestNextPrompt.handler(async ({ context, input }) => {
        const { actor, signal } = context;
        const target = await resolveThreadTarget(deps.prisma, actor, input);
        if (!deps.sideQuestions) return { text: promptMiss("unavailable") };
        if (target.kind === "bot" && target.memberUserId) return { text: promptMiss("member_thread") };
        const snapshot = await threadSnapshot(deps, target, "recent");
        const reply = snapshot.messages.findLast(message => message.role === "user" || message.role === "bot");
        if (snapshot.lastCompletedUserRunId !== input.runId || reply?.role !== "bot" ||
          reply.runId !== input.runId || reply.progress || reply.callId ||
          !reply.blocks.some(block => block.kind === "text" && block.text.trim()))
          return { text: promptMiss("stale_reply") };
        // A group answer belongs to the member that replied; any member gives a usable model.
        const botId = target.kind === "bot"
          ? target.botId
          : reply.botId && target.memberBotIds.includes(reply.botId)
            ? reply.botId
            : target.memberBotIds[0];
        if (!botId) return { text: promptMiss("no_bot") };
        const promptTarget = { botId, threadId: target.threadId };

        const payer = JSON.stringify([actor.userId, actor.spaceId]);
        const key = JSON.stringify([payer, target.threadId, input.runId]);
        const now = Date.now();
        const previous = promptSuggestions.get(key);
        if (previous && previous.expires > now) return { text: previous.text };
        if (previous) promptSuggestions.delete(key);
        if (signal?.aborted) return { text: promptMiss("aborted") };

        // One prediction per completed run, shared by every caller asking for it.
        const shared = suggestingPrompt.get(key);
        if (shared) return { text: await shared.catch(() => null) };
        const work = (async (): Promise<string | null> => {
          const completion = await deps.prisma.event.findFirst({
            where: { threadId: target.threadId, runId: input.runId, type: "run.completed" },
            orderBy: { seq: "desc" }, select: { payload: true },
          });
          const payload = completion?.payload;
          let pendingNative = false;
          if (payload && typeof payload === "object" && !Array.isArray(payload) &&
            Object.hasOwn(payload, "nextPrompt")) {
            const native = typeof payload.nextPrompt === "string" ? payload.nextPrompt.trim() : "";
            if (native && native.length <= 240) return native;
          }
          if (payload && typeof payload === "object" && !Array.isArray(payload))
            pendingNative = payload.nextPromptPending === true;
          const early = await nextPromptEvent(target.threadId, input.runId);
          if (early.text) return early.text;
          if (pendingNative && !early.found) {
            const deadline = Date.now() + PROMPT_SUGGESTION_NATIVE_WAIT_MS;
            while (Date.now() < deadline) {
              if (signal?.aborted) return promptMiss("aborted");
              await new Promise(resolve => setTimeout(resolve, 250));
              const later = await nextPromptEvent(target.threadId, input.runId);
              if (later.text) return later.text;
              if (later.found) break;
            }
          }
          // Browsing a long-idle chat should not start a new paid inference.
          if (now - Date.parse(reply.createdAt) > PROMPT_SUGGESTION_FRESH_MS) return promptMiss("idle_too_long");
          const thread = await deps.prisma.thread.findFirst({
            where: { id: target.threadId, spaceId: actor.spaceId, userId: actor.userId },
            select: { contextStartSeq: true },
          });
          if (!thread || reply.seq < thread.contextStartSeq) return promptMiss("context_reset");
          const contextMessages = snapshot.messages.filter(message => message.seq >= thread.contextStartSeq);
          for (let attempt = 1; ; attempt += 1) {
            try {
              return await predictNextPrompt(deps, actor, promptTarget, input.runId, contextMessages, signal,
                reason => { promptMiss(reason); });
            } catch (error) {
              if (attempt >= 2 || signal?.aborted) throw error;
              await new Promise(resolve => setTimeout(resolve, PROMPT_SUGGESTION_RETRY_DELAY_MS));
              if (signal?.aborted) throw error;
            }
          }
        })();
        suggestingPrompt.set(key, work);
        try {
          const text = await work;
          // A miss is not cached: reopening the chat within the window may retry.
          if (text) promptSuggestions.set(key, { expires: Date.now() + PROMPT_SUGGESTION_TTL_MS, text });
          return { text };
        } catch (error) {
          // Missing models, insufficient Credits, timeout and disconnect are optional UI misses.
          return { text: promptMiss("error", error instanceof Error ? error.name : "unknown") };
        } finally {
          suggestingPrompt.delete(key);
          while (promptSuggestions.size > 1024) promptSuggestions.delete(promptSuggestions.keys().next().value!);
        }
      }),

      prepareProject: authed.threads.prepareProject.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, {
          botId: input.botId, taskThreadId: input.taskThreadId,
        });
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        const nativeEngine = "agentEngine" in target.bot && NativeBotEngineSchema.safeParse(target.bot.agentEngine).success;
        if (!nativeEngine && await threadNeedsModel(deps, context.actor, target.bot))
          throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
        await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
        await admitMicoTaskComputer(deps.sandbox,context.actor,target);
        return prepareProject(deps, context.actor, target, {
          ...input,
          prompt: withResponseLanguage(input.prompt, input.responseLocale),
        });
      }),
      projectPreparation: authed.threads.projectPreparation.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, {
          botId: input.botId, taskThreadId: input.taskThreadId,
        });
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        return projectPreparationStatus(deps.prisma, context.actor, target, input.runId);
      }),
      stopProjectPreparation: authed.threads.stopProjectPreparation.handler(
        async ({ context, input }) => {
          const target = await resolveThreadTarget(deps.prisma, context.actor, {
            botId: input.botId, taskThreadId: input.taskThreadId,
          });
          if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
          await ownedProjectPreparation(deps.prisma, context.actor, target, input.runId);
          await stopThreadRuns(deps, context.actor, target, {
            runId: input.runId,
            trigger: "project_prepare",
          });
          return { ok: true as const };
        },
      ),
      head: authed.threads.head.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          memberConversation: "read",
        });
        return threadHead(deps.prisma, target);
      }),
      get: authed.threads.get.handler(async ({ context, input }) => {
        const started = performance.now();
        const target = await resolveThreadSnapshotTarget(deps.prisma, context.actor, input);
        const resolved = performance.now();
        // A selected side chat can fit in one normal page even when the client requests recent history.
        const snapshot = await threadSnapshot(deps, target, input.taskThreadId ? undefined : input.history);
        enrichLogContext({
          "history.resolve_ms": Math.round(resolved - started),
          "history.snapshot_ms": Math.round(performance.now() - resolved),
          "history.message_count": snapshot.messages.length,
          "history.has_older": snapshot.olderCursor !== null,
        });
        return snapshot;
      }),
      /** A conversation's own approval mode; the owner sets it, members keep the account's. */
      setApprovalMode: authed.threads.setApprovalMode.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          memberConversation: "read",
        });
        if (target.kind !== "bot" || target.memberUserId) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Only your own conversation can change its approval mode.",
          });
        }
        const updated = await deps.prisma.thread.updateMany({
          where: {
            id: target.threadId,
            userId: context.actor.userId,
            spaceId: context.actor.spaceId,
            deleteAfter: null,
          },
          data: { approvalMode: input.mode },
        });
        if (updated.count !== 1) throw new IsolationError();
        return { approvalMode: input.mode };
      }),
      messages: authed.threads.messages.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          includeArchived: true,
          memberConversation: "read",
        });
        return loadMessagePage(
          deps.prisma,
          target.threadId,
          input.before,
          THREAD_MESSAGE_PAGE_SIZE,
          input.around,
          input.includePeerRuns,
          input.includePeerReceipts,
        );
      }),
      subscribe: authed.threads.subscribe.handler(async function* ({ context, input }) {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          memberConversation: "read",
        });
        yield* threadEventStream(deps, {
          spaceId: context.actor.spaceId,
          target,
          cursor: input.cursor,
          signal: context.signal,
          stillAuthorized: context.stillAuthorized,
        });
      }),
      queue: authed.threads.queue.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const rows = await deps.prisma.steeringMessage.findMany({
          where: { runId: null, originTrigger: "queued_user", message: { threadId: target.threadId }, ...(target.kind === "bot" ? { botId: target.botId } : {}) },
          include: { message: { select: { id: true, blocks: true, createdAt: true } } },
          orderBy: [{ message: { seq: "asc" } }, { id: "asc" }], take: 50,
        });
        const seen = new Set<string>();
        return rows.filter(row => { if (seen.has(row.messageId)) return false; seen.add(row.messageId); return true; }).map(row => ({
          messageId: row.message.id, createdAt: row.message.createdAt.toISOString(),
          text: (row.message.blocks as Array<{ kind: string; text?: string }>).filter(block => block.kind === "text").map(block => block.text ?? "").join("\n").slice(0, 1000),
        }));
      }),
      queueState: authed.threads.queueState.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return messageQueueState(deps.prisma, context.actor, target);
      }),
      queueSteer: authed.threads.queueSteer.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return steerQueuedMessageNow(deps, context.actor, target, input.messageId);
      }),
      queueSendNow: authed.threads.queueSendNow.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        await assertQueueSendAllowed(target, context.actor);
        return sendQueuedMessageNow(
          { ...deps, stopWork: (threadId) => stopWorkForThread(deps, context.actor, threadId) },
          context.actor,
          target,
          input.messageId,
        );
      }),
      queueDelete: authed.threads.queueDelete.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return deleteQueuedMessageNow(deps, context.actor, target, input);
      }),
      queueEdit: authed.threads.queueEdit.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return editQueuedMessage(deps, context.actor, target, input);
      }),
      queueEditDraft: authed.threads.queueEditDraft.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return saveQueuedMessageDraftNow(deps, context.actor, target, input);
      }),
      queueEditSave: authed.threads.queueEditSave.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return saveQueuedMessageEditNow(deps, context.actor, target, input);
      }),
      queueEditCancel: authed.threads.queueEditCancel.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return cancelQueuedMessageEdit(deps, context.actor, target, input);
      }),
      queueReorder: authed.threads.queueReorder.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        return reorderQueuedMessages(deps, context.actor, target, input);
      }),
      queueMove: authed.threads.queueMove.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        await assertQueueSendAllowed(target, context.actor);
        return moveQueuedMessageToConversation(deps, context.actor, target, {
          messageId: input.messageId,
          responseLocale: input.responseLocale ?? context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
        });
      }),
      send: authed.threads.send.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        await admitMicoTaskComputer(deps.sandbox,context.actor,target);
        if ((target.kind !== "bot" || !target.bot.agentEngine || target.bot.agentEngine === "pi") &&
          await threadNeedsModel(deps, context.actor, target.kind === "bot" ? target.bot : undefined)) {
          throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
        }
        if (target.kind === "bot") {
          await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
        }
        return sendThreadMessage(
          deps,
          context.actor,
          target,
          {
            ...input,
            nativeComposer: target.kind === "bot" && target.botId === gymBot && target.threadId === target.bot.thread?.id,
            responseLocale: context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
            browserSessionKey: ownerBrowserSession(context),
          },
          target.kind === "bot"
            ? (runId) => releaseComputerControl(deps, context.actor, target.botId, "done", runId)
            : undefined,
          // Writing in an archived task conversation restores it in the Tasks inbox.
          target.kind === "bot" && target.threadId !== target.bot.thread?.id
            ? (tx) => restoreArchivedTaskOnSend(tx, context.actor, target.threadId).then(() => undefined)
            : undefined,
        );
      }),
      retry: authed.threads.retry.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind === "bot") {
          await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
        }
        await retryThreadRun(deps.prisma, context.actor, target, input.runId);
        // The queued row is durable; the reconciler repairs a missed queue notification.
        await deps.jobs.enqueue(runContinueJob(input.runId)).catch((error) => {
          getLogger().error("thread retry wake failed", error);
        });
        return { ok: true as const };
      }),
      react: authed.threads.react.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        // Without a model or while teaching, the reaction is still saved; it just starts no turn.
        const mayStartTurn =
          !(await threadNeedsModel(deps, context.actor, target.kind === "bot" ? target.bot : undefined)) &&
          (target.kind !== "bot" ||
            (await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId).then(
              () => true,
              () => false,
            )));
        const result = await reactToThreadMessage(
          deps,
          context.actor,
          target,
          { ...input, mayStartTurn },
          target.kind === "bot"
            ? (runId) => releaseComputerControl(deps, context.actor, target.botId, "done", runId)
            : undefined,
        );
        if (result.eventSeq != null) {
          await deps.events.notify(target.threadId, result.eventSeq).catch((error) => {
            getLogger().error("thread reaction realtime notification", error);
          });
        }
        return { ok: true as const, runIds: result.runIds };
      }),
      stop: authed.threads.stop.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind === "bot") await deps.cloudApps?.stop(context.actor, target);
        await stopThreadRuns(deps, context.actor, target);
        await stopWorkForThread(deps, context.actor, target.threadId);
        return { ok: true as const };
      }),
      deleteOwnMessage: authed.threads.deleteOwnMessage.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("NOT_FOUND");
        const seq = await deleteOwnMessage(deps.prisma, context.actor, target, input.messageId);
        await deps.events.notify(target.threadId, seq).catch((error) => {
          getLogger().error("deleted message notification failed", error);
        });
        return { ok: true as const };
      }),
      newChat: authed.threads.newChat.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        try {
          const result = await resetThreadContext(deps.prisma, context.actor, {
            threadId: target.threadId, botId: target.botId, clientNonce: input.clientNonce,
          });
          if (result.eventSeq !== null) await deps.events.notify(target.threadId, result.eventSeq).catch(() => undefined);
          return { ok: true as const };
        } catch (error) {
          if (error instanceof ThreadContextBusyError) throw new ORPCError("CONFLICT", { message: error.message });
          throw error;
        }
      }),
      compactContext: authed.threads.compactContext.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("NOT_FOUND");
        const { spaceId, userId } = context.actor;
        const [thread, bot] = await Promise.all([
          deps.prisma.thread.findFirst({ where: {
            id: target.threadId, spaceId, userId, externalConversationId: null, deleteAfter: null, archivedAt: null,
          } }),
          deps.prisma.bot.findFirst({ where: {
            id: target.botId, spaceId, userId, agentEngine: "pi", archivedAt: null,
          }, select: { id: true } }),
        ]);
        if (!thread || !bot || (thread.botId !== bot.id && !(thread.taskBotId === bot.id && isMicoTaskThread(thread)))) {
          throw new ORPCError("NOT_FOUND");
        }
        const idle = await deps.prisma.thread.findFirst({
          where: { id: thread.id, spaceId, userId, ...idleCompactionThread() }, select: { id: true },
        });
        if (!idle) throw new ORPCError("CONFLICT", { message: "Wait until the conversation and its queue are idle." });
        if (thread.nextMessageSeq - manualCompactionStart(thread) - 1 <= MANUAL_COMPACTION_RECENT_MESSAGES) {
          return { queued: false };
        }
        await deps.jobs.enqueue(historyCompactJob(thread.id, {
          generation: thread.historyCompactionGeneration,
          nextSeq: thread.nextMessageSeq,
          cursor: thread.historyCompactedUpToSeq,
        }));
        return { queued: true };
      }),
      clear: authed.threads.clear.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const contextBotId = target.kind === "bot" ? target.botId : target.memberBotIds[0];
        if (!contextBotId) throw new IsolationError();
        const { cancelledRunIds, historyCompactionGeneration } = await deps.events.clearThread({
          spaceId: context.actor.spaceId,
          threadId: target.threadId,
          botId: contextBotId,
          ...(target.kind === "group" ? { groupId: target.groupId } : {}),
        });
        const [configuredMemory] = await Promise.all([
          target.kind === "bot"
            ? deps.memoryProviders.resolve(context.actor.spaceId).catch((error) => {
                getLogger().error("semantic memory resolution after thread clear failed", error);
                return null;
              })
            : Promise.resolve(null),
          Promise.all(
            cancelledRunIds.map((runId) =>
              deps.jobs.cancel(runJobKey(runId)).catch(() => undefined),
            ),
          ),
        ]);
        // Durable memories remain in their Space-private containers. Clear only removes
        // conversation-derived summaries from the previous generation; including the new
        // generation also covers a compaction job that began just after the clear committed.
        if (configuredMemory && target.kind === "bot") {
          // Best effort: the conversation rows are already deleted, so failing the clear here
          // would help nothing — a failed purge only leaves stale summaries recallable.
          try {
            const purged = await configuredMemory.provider.purgeHistory(
              {
                botId: target.botId,
                generations: [
                  Math.max(0, historyCompactionGeneration - 1),
                  historyCompactionGeneration,
                ],
              },
              computerContext(context.actor, target.botId, `thread-clear:${target.threadId}`),
            );
            if (!purged.ok) {
              getLogger().error("semantic memory purge after thread clear failed", purged.error);
            }
          } catch (error) {
            getLogger().error("semantic memory purge after thread clear failed", error);
          }
        }
        return { ok: true as const };
      }),
      followUp: authed.threads.followUp.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind === "bot") {
          await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
          const sent = await deps.events.sendUserMessage({
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            botId: target.botId,
            userId: context.actor.userId,
            blocks: [{ kind: "text", text: input.text }],
            prompt: withResponseLanguage(
              input.text,
              context.requestHeaders?.get("x-mycellios-ui-locale"),
            ),
            trigger: "follow_up",
            clientNonce: input.clientNonce,
            browserSessionKey: ownerBrowserSession(context),
          });
          if (sent.taskId && sent.runId) {
            await deps.jobs.enqueue(runContinueJob(sent.runId)).catch((error) => {
              getLogger().error("follow-up enqueue", error);
            });
          }
          if (!callIdFromClientNonce(input.clientNonce)) return { ok: true as const };
          if (sent.taskId && sent.runId) return { ok: true as const, runId: sent.runId };
          // A running job can finish before it takes a follow-up. The claim
          // event identifies the run that actually received these words.
          return { ok: true as const, ...(sent.steeringId ? { steeringId: sent.steeringId } : {}) };
        }
        const committed = await deps.prisma.$transaction(async (tx) => {
          if (input.clientNonce) {
            const existing = await tx.message.findUnique({
              where: {
                threadId_clientNonce: { threadId: target.threadId, clientNonce: input.clientNonce },
              },
            });
            if (existing) return null;
          }
          await lockOwnedGroup(tx, context.actor, target.groupId);
          const group = await tx.chatGroup.findFirst({
            where: {
              id: target.groupId,
              archivedAt: null,
              thread: { id: target.threadId },
            },
            include: { members: { orderBy: [{ createdAt: "asc" }, { botId: "asc" }] } },
          });
          const botId = group?.members[0]?.botId;
          if (!botId) throw new IsolationError();
          const blocks = [{ kind: "text" as const, text: input.text }];
          const message = await createThreadMessageInTransaction(tx, {
            threadId: target.threadId,
            role: "user",
            blocks,
            clientNonce: input.clientNonce,
          });
          const active = await tx.run.findFirst({
            where: {
              threadId: target.threadId,
              botId,
              status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
            },
            select: { id: true },
          });
          let run: { id: string } | null = null;
          if (!active) {
            const task = await tx.task.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId: target.threadId,
                userId: context.actor.userId,
                prompt: withResponseLanguage(
                  input.text,
                  context.requestHeaders?.get("x-mycellios-ui-locale"),
                ),
                status: "queued",
              },
            });
            run = await tx.run.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId: target.threadId,
                taskId: task.id,
                userId: context.actor.userId,
                status: "queued",
                trigger: "follow_up",
                sourceMessageId: message.id,
              },
              select: { id: true },
            });
            await tx.message.update({ where: { id: message.id }, data: { runId: run.id } });
          } else {
            await tx.steeringMessage.create({
              data: {
                messageId: message.id,
                botId,
                userId: context.actor.userId,
                runId: active.id,
              },
            });
            await tx.message.update({ where: { id: message.id }, data: { runId: active.id } });
          }
          const event = await appendEventInTransaction(tx, {
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            botId,
            type: "thread.message.created",
            runId: run?.id ?? active?.id,
            payload: { messageId: message.id, role: "user", blocks },
          });
          await touchGroupUpdatedAt(tx, target.groupId);
          return { runId: run?.id, eventSeq: event.seq };
        });
        if (committed) {
          await deps.events.notify(target.threadId, committed.eventSeq).catch((error) => {
            getLogger().error("group follow-up realtime notification", error);
          });
          if (committed.runId) {
            await deps.jobs.enqueue(runContinueJob(committed.runId)).catch((error) => {
              getLogger().error("group follow-up enqueue", error);
            });
          }
        }
        return { ok: true as const };
      }),
      answerCall: callsEnabled.threads.answerCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        const answered = await settleCallRequest(deps, {
          threadId: target.threadId,
          callId: input.callId,
          from: ["ringing"],
          status: "answered",
        });
        if (answered?.status !== "answered")
          throw new ORPCError("CONFLICT", { message: "This call is no longer ringing." });
        return { opening: answered.opening, reason: answered.reason };
      }),
      declineCall: callsEnabled.threads.declineCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        await settleCallRequest(deps, {
          threadId: target.threadId,
          callId: input.callId,
          from: ["ringing"],
          status: input.outcome,
        });
        return { ok: true as const };
      }),
      endCall: callsEnabled.threads.endCall.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new IsolationError();
        await assertTeachingSendAllowed(deps.prisma, context.actor.spaceId, target.botId);
        const { botId, threadId } = target;
        // The bot's own call: its card keeps how long the user stayed on.
        await settleCallRequest(deps, {
          threadId,
          callId: input.callId,
          from: ["answered"],
          ...(input.durationSeconds === undefined
            ? {}
            : { durationSeconds: input.durationSeconds }),
        });
        const blocks = [
          {
            kind: "voice_call" as const,
            callId: input.callId,
            title: "",
            farewell: "",
            ...(input.durationSeconds === undefined
              ? {}
              : { durationSeconds: input.durationSeconds }),
          },
        ];
        const committed = await deps.prisma
          .$transaction(async (tx) => {
            // A late provider hang-up is harmless when the call never produced a
            // user utterance; do not create a phantom marker or follow-up run.
            const userUtterance = await tx.message.findFirst({
              where: {
                threadId,
                role: "user",
                clientNonce: { startsWith: `${CALL_CLIENT_NONCE_PREFIX}${input.callId}:` },
              },
              select: { id: true },
            });
            if (!userUtterance) return null;
            // The marker's deterministic nonce is the idempotency key: the unique
            // (threadId, clientNonce) index rejects a second hang-up, concurrent or not.
            const message = await createThreadMessageInTransaction(tx, {
              threadId,
              role: "bot",
              botId,
              blocks,
              clientNonce: callMarkerClientNonce(input.callId),
            });
            await appendEventInTransaction(tx, {
              spaceId: context.actor.spaceId,
              threadId,
              botId,
              type: "thread.message.created",
              payload: { messageId: message.id, role: "bot", blocks, callId: input.callId },
            });
            const task = await tx.task.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId,
                userId: context.actor.userId,
                prompt: HANG_UP_PROMPT,
                status: "queued",
              },
            });
            const run = await tx.run.create({
              data: {
                spaceId: context.actor.spaceId,
                botId,
                threadId,
                taskId: task.id,
                userId: context.actor.userId,
                status: "queued",
                trigger: "call_end",
                clientNonce: callClientNonce(input.callId),
              },
              select: { id: true },
            });
            const ended = await appendEventInTransaction(tx, {
              spaceId: context.actor.spaceId,
              threadId,
              botId,
              type: "thread.call.ended",
              runId: run.id,
              payload: {
                botId,
                threadId,
                callId: input.callId,
                title: "",
                farewell: "",
                messageId: message.id,
              },
            });
            return { runId: run.id, eventSeq: ended.seq };
          })
          .catch((error) => {
            if (!isUniqueViolation(error)) throw error;
            return null;
          });
        if (!committed) return { ok: true as const };
        await deps.events.notify(threadId, committed.eventSeq).catch((error) => {
          getLogger().error("call end realtime notification", error);
        });
        // The queued run is durable; a missed wake is repaired by the reconciler.
        await deps.jobs.enqueue(runContinueJob(committed.runId)).catch((error) => {
          getLogger().error("call end enqueue", error);
        });
        return { ok: true as const };
      }),
      answer: authed.threads.answer.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const answered = await deps.events
          .answerRunInput({
            spaceId: context.actor.spaceId,
            threadId: target.threadId,
            runId: input.runId,
            messageId: input.messageId,
            answeredByUserId: context.actor.userId,
            ...(target.kind === "bot" && target.botId === gymBot && target.threadId === target.bot.thread?.id
              ? { nativeAnswer: "card" as const } : {}),
            answer: input.answer,
            clientNonce: input.clientNonce,
            username: input.username,
            dismiss: input.dismiss,
          })
          .catch((error: unknown) => {
            if (error instanceof AnswerTooLongError)
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            // A typed credential its destination cannot carry (e.g. a header with a line break).
            throw mapBotSecretInputError(error);
          });
        if (!answered) {
          throw new ORPCError("CONFLICT", {
            message: "This prompt is no longer awaiting an answer",
          });
        }
        await deps.jobs.enqueue(runContinueJob(input.runId)).catch((error) => {
          // The answer and queued run are durable; the reconciler repairs a missed immediate wake.
          getLogger().error("thread answer enqueue", error);
        });
        return { ok: true as const };
      }),
      markRead: authed.threads.markRead.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
          memberConversation: "read",
        });
        // A member's conversation keeps the member's own read state when its owner looks in.
        if (target.kind === "bot" && target.memberUserId) return { ok: true as const, unreadAfterSeq: null };
        const { unreadAfterSeq, throughSeq } = await markThreadRead(deps.prisma, context.actor, target);
        return {
          ok: true as const,
          unreadAfterSeq,
          ...(throughSeq === null ? {} : {
            notificationRead: {
              accountId: context.actor.userId, spaceId: context.actor.spaceId, threadId: target.threadId, throughSeq,
            },
          }),
        };
      }),
      markUnread: authed.threads.markUnread.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (input.messageId) {
          await markThreadUnreadFrom(deps.prisma, context.actor, target, input.messageId);
        } else {
          // The newest reply becomes unread until the chat is opened again.
          const changed = await markNewestReplyUnread(deps.prisma, context.actor, target.threadId);
          if (changed > 1) throw new IsolationError();
        }
        return { ok: true as const };
      }),
      markAllRead: authed.threads.markAllRead.handler(async ({ context, input }) => {
        // The Mico must be the person's own in this Space; its threads are then read together.
        if (input.botId) await createRepos(deps.prisma).getBot(context.actor, input.botId);
        const threads = await markAllThreadsRead(deps.prisma, context.actor, { botId: input.botId });
        return { ok: true as const, threads };
      }),
    },
    externalConversations: {
      updatePolicy: authed.externalConversations.updatePolicy.handler(
        async ({ context, input }) => {
          const { externalConversationId, ...policy } = input;
          return createExternalConversationRepos(deps.prisma).updatePolicy(
            context.actor,
            externalConversationId,
            policy,
          );
        },
      ),
    },
    ...micoPinRoutes(ctx),
  };
}

/**
 * The owner's own sign-in session that sent a message: only that browser's shared Chrome
 * tabs can reach the turn (specs/agent-chrome-tabs). Space members never share tabs.
 */
function ownerBrowserSession(context: { sessionId?: string; spaceRole?: string }): string | undefined {
  if (!context.sessionId || (context.spaceRole !== undefined && context.spaceRole !== "owner")) return undefined;
  return browserSessionKey(context.sessionId);
}
