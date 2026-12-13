import { ORPCError } from "@orpc/server";
import { runContinueJob } from "@mycellios/adapter-kit";
import type { Actor, InboxTask } from "@mycellios/contracts";
import { THREAD_OUTCOMES, THREAD_STARTED_BY } from "@mycellios/core";
import { AnswerTooLongError, IsolationError } from "@mycellios/db";
import { archiveSideThread, restoreSideThread } from "../side-threads.js";
import { loadMessagePage } from "../thread-message-pages.js";
import { stopThreadRuns, threadSnapshot } from "../thread-target.js";
import { mapBotSecretInputError } from "./bots.js";
import type { RouterContext } from "./context.js";
import { stopWorkForThread } from "../work-controls.js";
import { discoverTaskConversations } from "../task-inbox-conversations.js";
import {
  sendTaskConversationMessage,
  startTaskConversation,
  taskConversationTarget,
  type TaskConversationRow,
} from "../task-conversation.js";

type Row = TaskConversationRow;
export function taskInboxRoutes({ deps, repos, authed }: RouterContext) {
  /** Conversations being deleted are hidden from Tasks until they are restored or removed. */
  async function owned(actor: Actor, id: string) {
    const row = (
      await deps.prisma.$queryRaw<
        Row[]
      >`SELECT i.id,i."botId",i."threadId",i.title,i."readSeq",i.pinned,i."remindAt",i."createdAt",i."clientNonce",
          t."archivedAt",t.outcome,t."lastError",t."startedBy"
        FROM task_inbox i JOIN threads t ON t.id=i."threadId" AND t."spaceId"=i."spaceId" AND t."userId"=i."userId"
        WHERE i.id=${id} AND i."spaceId"=${actor.spaceId} AND i."userId"=${actor.userId} AND t."deleteAfter" IS NULL`
    )[0];
    if (!row) throw new IsolationError();
    return row;
  }
  const targetFor = (actor: Actor, row: Row) => taskConversationTarget(deps, actor, row);
  async function dto(
    row: Row,
    known?: {
      run: { id: string; status: string; error: string | null; updatedAt: Date } | null;
      message: { seq: number } | null;
      event: { payload: unknown } | null;
    },
  ): Promise<InboxTask> {
    const [run, message, event] = known
      ? [known.run, known.message, known.event]
      : await Promise.all([
          deps.prisma.run.findFirst({
            where: { threadId: row.threadId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, status: true, error: true, updatedAt: true },
          }),
          deps.prisma.message.findFirst({
            where: { threadId: row.threadId, role: "bot" },
            orderBy: { seq: "desc" },
            select: { seq: true },
          }),
          deps.prisma.event.findFirst({
            where: { threadId: row.threadId, type: "thread.progress" },
            orderBy: { seq: "desc" },
            select: { payload: true },
          }),
        ]);
    const progress =
      event?.payload &&
      typeof event.payload === "object" &&
      !Array.isArray(event.payload) &&
      "text" in event.payload &&
      typeof event.payload.text === "string"
        ? event.payload.text.slice(0, 120)
        : null;
    return {
      id: row.id,
      botId: row.botId,
      threadId: row.threadId,
      title: row.title,
      runId: run?.id ?? null,
      status: (run?.status as InboxTask["status"]) ?? null,
      error: run?.error ?? null,
      progress,
      unread: Boolean(message && message.seq > row.readSeq),
      pinned: row.pinned ?? false,
      remindAt: row.remindAt?.toISOString() ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      outcome: THREAD_OUTCOMES.find((outcome) => outcome === row.outcome) ?? null,
      lastError: row.lastError ?? null,
      startedBy: THREAD_STARTED_BY.find((startedBy) => startedBy === row.startedBy) ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: (run?.updatedAt ?? row.createdAt).toISOString(),
    };
  }
  const send = (
    actor: Actor,
    row: Row,
    input: { text: string; clientNonce: string; artifactIds?: string[] },
    locale?: string,
  ) => sendTaskConversationMessage(deps, actor, row, input, locale);
  return {
    taskInbox: {
      available: authed.taskInbox.available.handler(async () => {
        await deps.prisma.$queryRaw`SELECT id FROM task_inbox LIMIT 0`;
        await deps.prisma.$queryRaw`SELECT "taskBotId" FROM threads LIMIT 0`;
        return { enabled: true as const };
      }),
      list: authed.taskInbox.list.handler(async ({ context }) => {
        await discoverTaskConversations(deps.prisma, context.actor);
        const rows = await deps.prisma.inboxTask.findMany({
          where: {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            bot: { archivedAt: null, spaceId: context.actor.spaceId },
            thread: { userId: context.actor.userId, spaceId: context.actor.spaceId, deleteAfter: null },
          },
          orderBy: [{pinned:"desc"},{createdAt:"desc"}],
          take: 200,
          include: {
            thread: {
              select: {
                title: true,
                lastReadSeq: true,
                archivedAt: true,
                outcome: true,
                lastError: true,
                startedBy: true,
                runs: {
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: 1,
                  select: { id: true, status: true, error: true, updatedAt: true },
                },
                messages: {
                  where: { role: "bot" },
                  orderBy: { seq: "desc" },
                  take: 1,
                  select: { seq: true },
                },
                events: {
                  where: { type: "thread.progress" },
                  orderBy: { seq: "desc" },
                  take: 1,
                  select: { payload: true },
                },
              },
            },
          },
        });
        // An interrupted initial send is not a claimed queued task. It remains recoverable by its nonce.
        const items = await Promise.all(
          rows.map((row) =>
            dto({ ...row, title: row.thread.title ?? row.title, readSeq: Math.max(row.readSeq, row.thread.lastReadSeq),
              archivedAt: row.thread.archivedAt, outcome: row.thread.outcome, lastError: row.thread.lastError,
              startedBy: row.thread.startedBy }, {
              run: row.thread.runs[0] ?? null,
              message: row.thread.messages[0] ?? null,
              event: row.thread.events[0] ?? null,
            }),
          ),
        );
        return items
          .filter((item, index) => item.runId !== null || rows[index]?.clientNonce.startsWith("conversation:"))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }),
      start: authed.taskInbox.start.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return dto(
          await startTaskConversation(
            deps,
            context.actor,
            input,
            context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
          ),
        );
      }),
      messages: authed.taskInbox.messages.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        await targetFor(context.actor, row);
        return loadMessagePage(deps.prisma, row.threadId, input.before, 100);
      }),
      read: authed.taskInbox.read.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        return {
          item: await dto(row),
          thread: await threadSnapshot(deps, await targetFor(context.actor, row)),
        };
      }),
      send: authed.taskInbox.send.handler(async ({ context, input }) => {
        await send(
          context.actor,
          await owned(context.actor, input.id),
          input,
          context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
        );
        return { ok: true as const };
      }),
      markRead: authed.taskInbox.markRead.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        const [read] = await deps.prisma.$queryRaw<Array<{ readSeq: number }>>`
          UPDATE task_inbox SET "readSeq"=GREATEST("readSeq",LEAST(${input.seq},(SELECT "nextMessageSeq"-1 FROM threads WHERE id=${row.threadId})))
          WHERE id=${row.id} AND "spaceId"=${context.actor.spaceId} AND "userId"=${context.actor.userId}
          RETURNING "readSeq"`;
        return {
          ok: true as const,
          ...(read ? {
            notificationRead: {
              accountId: context.actor.userId, spaceId: context.actor.spaceId, threadId: row.threadId, throughSeq: read.readSeq,
            },
          } : {}),
        };
      }),
      followUp: authed.taskInbox.followUp.handler(async ({context,input}) => {
        const row = await owned(context.actor,input.id);
        await targetFor(context.actor,row);
        const remindAt = input.remindAt ? new Date(input.remindAt) : null;
        if (remindAt && (remindAt.getTime() <= Date.now() || remindAt.getTime() > Date.now()+366*86400000))
          throw new ORPCError("BAD_REQUEST",{message:"Choose a future reminder within the next year."});
        await deps.prisma.$transaction(async tx => {
          const [thread] = await tx.$queryRaw<Array<{archivedAt:Date|null}>>`SELECT "archivedAt" FROM threads WHERE id=${row.threadId} FOR UPDATE`;
          await tx.inboxTask.findFirstOrThrow({where:{id:row.id,userId:context.actor.userId,spaceId:context.actor.spaceId}});
          if(thread?.archivedAt && (input.pinned===true || remindAt))
            throw new ORPCError("CONFLICT",{message:"Restore the task before setting follow-up."});
          await tx.inboxTask.update({where:{id:row.id},data:{
            ...(input.pinned!==undefined?{pinned:input.pinned}:{}),
            ...(input.remindAt!==undefined?{remindAt,reminderNotifiedAt:null,reminderClaimedAt:null}:{}),
          }});
        });
        return {ok:true as const};
      }),
      archive: authed.taskInbox.archive.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        const target = await targetFor(context.actor, row);
        // The same archive as a Mico tab: stop the conversation first, then archive the thread.
        if (input.archived) await archiveSideThread(deps, context.actor, target);
        else await restoreSideThread(deps, context.actor, target);
        return { ok: true as const };
      }),
      stop: authed.taskInbox.stop.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        await stopThreadRuns(deps, context.actor, await targetFor(context.actor, row));
        await stopWorkForThread(deps, context.actor, row.threadId);
        return { ok: true as const };
      }),
      answer: authed.taskInbox.answer.handler(async ({ context, input }) => {
        const row = await owned(context.actor, input.id);
        await targetFor(context.actor, row);
        const answered = await deps.events
          .answerRunInput({
            spaceId: context.actor.spaceId,
            threadId: row.threadId,
            runId: input.runId,
            messageId: input.messageId,
            answeredByUserId: context.actor.userId,
            answer: input.answer,
            username: input.username,
            dismiss: input.dismiss,
          })
          .catch((error) => {
            if (error instanceof AnswerTooLongError)
              throw new ORPCError("BAD_REQUEST", { message: error.message });
            throw mapBotSecretInputError(error);
          });
        if (!answered)
          throw new ORPCError("CONFLICT", {
            message: "This prompt is no longer awaiting an answer",
          });
        await deps.jobs.enqueue(runContinueJob(input.runId)).catch(() => undefined);
        return { ok: true as const };
      }),
    },
  };
}
