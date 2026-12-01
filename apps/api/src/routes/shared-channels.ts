import type { Actor } from "@mycellios/contracts";
import { ACTIVE_RUN_STATUSES } from "@mycellios/core";
import type { Prisma, PrismaClient } from "@mycellios/db";
import {
  appendEventInTransaction,
  assertSharedMicoAllowanceLeft,
  createThreadMessageInTransaction,
  isSharedChannelThread,
  IsolationError,
  openSharedChannel,
  SharedMicoAllowanceError,
  sharedChannelMembership,
  sharedMicoAccess,
  sideThreadRequestKind,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ORPCError } from "@orpc/server";
import { assertTeachingSendAllowed } from "../taught-skills.js";
import { threadEventStream } from "../thread-event-stream.js";
import { loadMessagePage } from "../thread-message-pages.js";
import { resolveThreadTarget, sendThreadMessage, stopThreadRuns } from "../thread-target.js";
import { asTenant, type RouterContext } from "./context.js";
import { stopSharedMicoTurns } from "./shared-micos.js";

type Db = PrismaClient | Prisma.TransactionClient;
const PAGE_SIZE = 50;

async function channelPage(db: Db, channelId: string, before?: number) {
  const page = await loadMessagePage(db, channelId, before, PAGE_SIZE);
  const authorIds = [...new Set(page.messages.flatMap((message) =>
    message.role === "user" && message.authorUserId ? [message.authorUserId] : [],
  ))];
  const authors = authorIds.length ? await db.user.findMany({
    where: { id: { in: authorIds } },
    select: { id: true, name: true },
  }) : [];
  const names = new Map(authors.map((author) => [author.id, author.name]));
  return {
    olderCursor: page.olderCursor,
    messages: page.messages.flatMap((message) => {
      if (message.role !== "bot" && message.role !== "user") return [];
      const text = message.blocks
        .flatMap((block) => {
          if (block.kind === "text") return [block.text];
          if (block.kind === "ask" && sideThreadRequestKind(block) === "question") return [block.text];
          return [];
        })
        .join("\n");
      if (!text.trim()) return [];
      return [{
        id: message.id,
        seq: message.seq,
        role: message.role,
        authorUserId: message.authorUserId ?? null,
        authorName: message.authorUserId ? names.get(message.authorUserId) ?? null : null,
        text,
      }];
    }),
  };
}

async function lockChannel(db: Prisma.TransactionClient, channelId: string, person: Actor) {
  await db.$queryRaw`SELECT id FROM threads WHERE id = ${channelId} FOR UPDATE`;
  const membership = await sharedChannelMembership(db, {
    spaceId: person.spaceId,
    threadId: channelId,
    userId: person.userId,
  });
  if (!membership) throw new ORPCError("NOT_FOUND");
}

export function sharedChannelRoutes({ deps, authed }: RouterContext) {
  const { prisma } = deps;
  const enabled = authed.use(({ next }) => {
    if (!deps.env.spaceMembers) throw new ORPCError("NOT_FOUND");
    return next();
  });

  const onChannel = enabled.use(async ({ context, next }, input) => {
    const channelId = (input as { channelId?: unknown } | undefined)?.channelId;
    if (typeof channelId !== "string") throw new ORPCError("NOT_FOUND");
    const person = context.actor;
    const membershipInput = { spaceId: person.spaceId, userId: person.userId, threadId: channelId };
    const membership = await sharedChannelMembership(prisma, membershipInput);
    const thread = membership && await prisma.thread.findFirst({
      where: { id: channelId, spaceId: person.spaceId, userId: membership.ownerUserId, deleteAfter: null },
      select: {
        taskBotId: true,
        taskKey: true,
        title: true,
        taskBot: { select: { name: true, archivedAt: true } },
      },
    });
    if (!membership || !thread?.taskBotId || !thread.taskBot || !isSharedChannelThread(thread))
      throw new ORPCError("NOT_FOUND");

    const ownerAccount = await prisma.user.findUnique({
      where: { id: membership.ownerUserId },
      select: { email: true },
    });
    if (!ownerAccount) throw new ORPCError("NOT_FOUND");
    const owner: Actor = {
      userId: membership.ownerUserId,
      spaceId: person.spaceId,
      email: ownerAccount.email,
      isDeploymentOwner: false,
    };
    return asTenant(owner, () => next({
      context: {
        channelId,
        channelBotId: thread.taskBotId!,
        channel: { name: thread.title ?? "", micoName: thread.taskBot!.name },
        micoArchived: Boolean(thread.taskBot!.archivedAt),
        owner,
        person,
        membership,
        stillInChannel: async () =>
          (!context.stillAuthorized || await context.stillAuthorized()) &&
          Boolean(await sharedChannelMembership(prisma, membershipInput)),
      },
    }));
  });

  return {
    sharedChannels: {
      list: enabled.sharedChannels.list.handler(async ({ context }) => {
        const { userId, spaceId } = context.actor;
        const memberships = await prisma.sharedChannelMember.findMany({
          where: {
            spaceId,
            userId,
            membership: { space: { isDefault: false, deletingAt: null } },
            thread: { deleteAfter: null },
          },
          orderBy: [{ thread: { createdAt: "desc" } }, { threadId: "asc" }],
          take: 200,
          include: { thread: { select: { id: true, title: true, taskBotId: true, taskKey: true, nextMessageSeq: true, taskBot: { select: { name: true } } } } },
        });
        return memberships.flatMap(({ thread, lastReadSeq }) =>
          thread.taskBot && isSharedChannelThread(thread)
            ? [{ id: thread.id, name: thread.title ?? "", micoName: thread.taskBot.name, unread: thread.nextMessageSeq - 1 > lastReadSeq }]
            : [],
        );
      }),
      create: enabled.sharedChannels.create.handler(async ({ context, input }) => {
        if (context.spaceRole && context.spaceRole !== "owner") throw new ORPCError("FORBIDDEN");
        try {
          return await openSharedChannel(prisma, {
            ...input,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          });
        } catch (error) {
          if (error instanceof IsolationError)
            throw new ORPCError("FORBIDDEN", { message: "Share this Mico with the selected Space members first." });
          throw error;
        }
      }),
      get: onChannel.sharedChannels.get.handler(async ({ context }) => {
        const { channelId: id, channel, person, owner, channelBotId, micoArchived, membership } = context;
        const [state, people, access] = await Promise.all([
          prisma.$transaction(async (tx) => {
            const thread = await tx.thread.findUniqueOrThrow({
              where: { id },
              select: {
                nextMessageSeq: true,
                nextEventSeq: true,
                outcome: true,
                runs: { where: { status: { in: [...ACTIVE_RUN_STATUSES] } }, take: 1, select: { status: true, requestedByUserId: true } },
              },
            });
            return { thread, page: await channelPage(tx, id) };
          }, { isolationLevel: "RepeatableRead" }),
          prisma.sharedChannelMember.findMany({
            where: { threadId: id, spaceId: person.spaceId },
            select: { userId: true, membership: { select: { member: { select: { user: { select: { name: true } } } } } } },
            orderBy: { userId: "asc" },
          }),
          person.userId === owner.userId ? null : sharedMicoAccess(prisma, {
            spaceId: person.spaceId, memberUserId: person.userId, botId: channelBotId,
          }),
        ]);
        if (!(await context.stillInChannel())) throw new ORPCError("NOT_FOUND");
        const active = state.thread.runs[0];
        return {
          id,
          ...channel,
          people: people.map(({ userId, membership }) => ({ userId, name: membership.member.user.name })),
          canAsk: !micoArchived && (person.userId === owner.userId || Boolean(access && access.dailyAllowanceMicros > 0n)),
          busy: Boolean(active && !(active.status === "waiting_input" && active.requestedByUserId === person.userId)),
          canStop: Boolean(active && (person.userId === owner.userId || active.requestedByUserId === person.userId)),
          failed: state.thread.outcome === "failed",
          cursor: state.thread.nextEventSeq - 1,
          lastMessageSeq: state.thread.nextMessageSeq - 1,
          unread: state.thread.nextMessageSeq - 1 > membership.lastReadSeq,
          page: state.page,
        };
      }),
      messages: onChannel.sharedChannels.messages.handler(async ({ context, input }) => {
        const page = await channelPage(prisma, context.channelId, input.before);
        if (!(await context.stillInChannel())) throw new ORPCError("NOT_FOUND");
        return page;
      }),
      subscribe: onChannel.sharedChannels.subscribe.handler(async function* ({ context, input }) {
        for await (const event of threadEventStream(deps, {
          spaceId: context.owner.spaceId,
          target: { kind: "bot", threadId: context.channelId, botId: context.channelBotId },
          cursor: input.cursor,
          signal: context.signal,
          stillAuthorized: context.stillInChannel,
        })) {
          if (event.type === "heartbeat") {
            yield { cursor: -1 };
            continue;
          }
          if (!(await context.stillInChannel())) throw new ORPCError("NOT_FOUND");
          // Only the cursor crosses the wire. Clients reload the sanitized conversation.
          yield { cursor: event.seq };
        }
      }),
      send: onChannel.sharedChannels.send.handler(async ({ context, input }) => {
        const { channelId, person, owner, channelBotId, micoArchived } = context;
        const clientNonce = `channel:${person.userId}:${input.clientNonce}`;
        if (input.askMico) {
          if (micoArchived) throw new ORPCError("NOT_FOUND");
          const target = await resolveThreadTarget(prisma, owner, { botId: channelBotId, taskThreadId: channelId }, {
            sharedChannel: true, memberConversation: { memberUserId: owner.userId },
          });
          await assertTeachingSendAllowed(prisma, person.spaceId, channelBotId);
          await sendThreadMessage(deps, owner, target, {
            text: input.text,
            author: person.userId,
            clientNonce,
            responseLocale: context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined,
          }, undefined, async (tx) => {
            await lockChannel(tx, channelId, person);
            const active = await tx.run.findFirst({
              where: { threadId: channelId, status: { in: [...ACTIVE_RUN_STATUSES] } },
              select: { status: true, requestedByUserId: true },
            });
            if (active && !(active.status === "waiting_input" && active.requestedByUserId === person.userId))
              throw new ORPCError("CONFLICT", { message: "The Mico is still working on another message." });
            if (person.userId !== owner.userId) {
              const access = await sharedMicoAccess(tx, {
                spaceId: person.spaceId, botId: channelBotId, memberUserId: person.userId,
              });
              if (!access) throw new ORPCError("FORBIDDEN");
              try {
                await assertSharedMicoAllowanceLeft(tx, access);
              } catch (error) {
                if (error instanceof SharedMicoAllowanceError)
                  throw new ORPCError(error.paused ? "FORBIDDEN" : "TOO_MANY_REQUESTS", { message: error.message });
                throw error;
              }
            }
          });
          return { ok: true as const };
        }
        const event = await prisma.$transaction(async (tx) => {
          await lockChannel(tx, channelId, person);
          const existing = await tx.message.findUnique({
            where: { threadId_clientNonce: { threadId: channelId, clientNonce } },
            select: { id: true },
          });
          if (existing) return null;
          const blocks = [{ kind: "text" as const, text: input.text }];
          const message = await createThreadMessageInTransaction(tx, {
            threadId: channelId, role: "user", authorUserId: person.userId, clientNonce, blocks,
          });
          return appendEventInTransaction(tx, {
            threadId: channelId, spaceId: person.spaceId, botId: channelBotId, type: "thread.message.created",
            payload: { messageId: message.id, seq: message.seq, role: "user", authorUserId: person.userId, blocks },
          });
        });
        if (event) await deps.events.notify(channelId, event.seq).catch((error) => {
          getLogger().error("shared channel realtime notification", error);
        });
        return { ok: true as const };
      }),
      markRead: onChannel.sharedChannels.markRead.handler(async ({ context, input }) => {
        const thread = await prisma.thread.findUniqueOrThrow({
          where: { id: context.channelId },
          select: { nextMessageSeq: true },
        });
        const through = Math.min(input.through, thread.nextMessageSeq - 1);
        await prisma.sharedChannelMember.updateMany({
          where: { threadId: context.channelId, userId: context.person.userId, lastReadSeq: { lt: through } },
          data: { lastReadSeq: through },
        });
        return { ok: true as const };
      }),
      stop: onChannel.sharedChannels.stop.handler(async ({ context }) => {
        const { channelId, channelBotId, owner, person } = context;
        const runs = await prisma.run.findMany({
          where: {
            threadId: channelId,
            status: { in: [...ACTIVE_RUN_STATUSES] },
            ...(person.userId === owner.userId ? {} : { requestedByUserId: person.userId }),
          },
          select: { id: true },
        });
        if (!(await context.stillInChannel())) throw new ORPCError("NOT_FOUND");
        if (runs.length) {
          const target = await resolveThreadTarget(prisma, owner, { botId: channelBotId, taskThreadId: channelId }, {
            includeArchived: true, sharedChannel: true, memberConversation: { memberUserId: owner.userId },
          });
          await stopThreadRuns(deps, owner, target, runs.map(({ id }) => id));
        }
        return { ok: true as const };
      }),
      remove: onChannel.sharedChannels.remove.handler(async ({ context, input }) => {
        const { owner, person, channelId } = context;
        if (input.userId === owner.userId || (person.userId !== owner.userId && input.userId !== person.userId))
          throw new ORPCError("FORBIDDEN");
        await prisma.$transaction(async (tx) => {
          await lockChannel(tx, channelId, person);
          await tx.sharedChannelMember.deleteMany({ where: { threadId: channelId, userId: input.userId } });
        });
        await stopSharedMicoTurns(deps, {
          channelId, spaceId: owner.spaceId, botId: context.channelBotId, memberUserIds: [input.userId],
        });
        return { ok: true as const };
      }),
    },
  };
}
