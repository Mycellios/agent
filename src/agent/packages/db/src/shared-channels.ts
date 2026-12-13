import type { Prisma, PrismaClient } from "./client.js";
import { IsolationError } from "./scope.js";
import { lockSpace } from "./space-members.js";
import { sharedMicoAccess } from "./space-members-sharing.js";

type Db = PrismaClient | Prisma.TransactionClient;

export function sharedChannelTaskKey(botId: string, requestKey: string) {
  return `mico-task:${botId}:channel:${requestKey}`;
}

export function isSharedChannelThread(thread: { taskBotId: string | null; taskKey: string | null }) {
  return Boolean(thread.taskBotId && thread.taskKey?.startsWith(sharedChannelTaskKey(thread.taskBotId, "")));
}

export async function sharedChannelMembership(
  db: Db,
  input: { spaceId: string; userId: string; threadId: string },
) {
  return db.sharedChannelMember.findFirst({
    where: {
      ...input,
      membership: { space: { isDefault: false, deletingAt: null } },
    },
    select: { ownerUserId: true, lastReadSeq: true },
  });
}

export async function openSharedChannel(
  db: PrismaClient,
  input: {
    spaceId: string;
    userId: string;
    botId: string;
    name: string;
    people: string[];
    requestKey: string;
  },
) {
  return db.$transaction(async (tx) => {
    const { spaceId, userId, botId, name, requestKey } = input;
    const taskKey = sharedChannelTaskKey(botId, requestKey);
    const key = { spaceId_userId_taskKey: { spaceId, userId, taskKey } };
    await lockSpace(tx, spaceId);
    const existing = await tx.thread.findUnique({ where: key, select: { id: true } });
    if (existing) return existing;

    const bot = await tx.bot.findFirst({
      where: { id: botId, spaceId, userId, archivedAt: null, space: { isDefault: false, deletingAt: null } },
      select: { id: true },
    });
    const people = [...new Set(input.people)];
    if (!bot || !people.length || people.includes(userId)) throw new IsolationError();
    const shares = await Promise.all(
      people.map((memberUserId) => sharedMicoAccess(tx, { spaceId, memberUserId, botId })),
    );
    if (shares.some((share) => !share)) throw new IsolationError();

    // The owner id marks the thread as restricted even for a worker on the previous release.
    // Actual participation, read positions and spend attribution come from the channel and run.
    const thread = await tx.thread.create({
      data: {
        spaceId,
        userId,
        taskBotId: botId,
        taskKey,
        projectKey: `mico:${botId}`,
        title: name,
        titleSource: "user",
        startedBy: "user",
        memberUserId: userId,
      },
      select: { id: true },
    });
    await tx.sharedChannelMember.createMany({
      data: [userId, ...people].map((participant) => ({
        threadId: thread.id,
        spaceId,
        ownerUserId: userId,
        userId: participant,
      })),
    });
    return thread;
  });
}
