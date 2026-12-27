import { randomUUID } from "node:crypto";
import { DashboardWrite, type PanelRoutineChange } from "@mycellios/contracts";
import {
  isOneShotRoutineCrons,
  routineTimerScheduledAt,
} from "@mycellios/core";
import {
  IsolationError,
  Prisma,
  type PrismaClient,
  visibleDashboard,
} from "@mycellios/db";
import { z } from "zod";
import { dashboardSnapshot, fileName } from "./dashboard.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

type Owner = { spaceId: string; userId: string };
type Db = Prisma.TransactionClient;
type Tick = Owner & {
  botId: string;
  threadId: string;
  routineId: string;
  runId: string;
  fence: number;
};
const link = z.strictObject({
  routineId: z.string(),
  botId: z.string(),
  origin: z.string(),
  since: z.number(),
  name: z.string(),
  crons: z.array(z.string()),
  timezone: z.string(),
});
type Target = {
  familyId: string;
  linkId: string;
  title: string;
  key: string;
  origin: string;
};

function owner(actor: Owner) {
  return { spaceId: actor.spaceId, userId: actor.userId };
}

async function panel(db: Db, actor: Owner, familyId: string, lock = false) {
  const [row] = await db.$queryRaw<
    {
      botId: string;
      origin: string;
      name: string;
      title: string;
      nonce: string;
    }[]
  >(Prisma.sql`
    SELECT a."botId", t.id AS origin, root.name, a.description AS title, a."clientNonce" AS nonce
    ${visibleDashboard(actor)}
    AND root.id=${familyId} AND origin.trigger='user' AND origin."requestedByUserId" IS NULL
    AND a.name=root.name
    AND EXISTS (SELECT 1 FROM space_members m WHERE m."userId"=a."userId" AND m."spaceId"=a."spaceId"
      ${lock ? Prisma.sql`FOR SHARE` : Prisma.empty})
    ORDER BY a.version DESC LIMIT 1 ${lock ? Prisma.sql`FOR SHARE OF root,origin,b,t,a` : Prisma.empty}`);
  if (!row?.title || !/^mico-panel:(static|routine):/.test(row.nonce))
    throw new IsolationError();
  const key = row.name.slice(6, -70);
  if (fileName(row.origin, key) !== row.name) throw new IsolationError();
  return { ...row, key };
}

// Only recurring owner timers have a verifiable scheduled occurrence. A new
// routine can still be waiting for its private conversation to be created.
async function options(
  db: Db,
  actor: Owner,
  botId: string,
  origin: string,
  id?: string,
) {
  const rows = await db.routine.findMany({
    where: {
      ...owner(actor),
      botId,
      id,
      createdByTokenId: null,
      createdByTokenName: null,
      webhookEnabled: false,
      githubEnabled: false,
      messageProvider: null,
    },
    select: {
      id: true,
      name: true,
      active: true,
      crons: true,
      timezone: true,
      watch: true,
      threadId: true,
      thread: {
        select: {
          id: true,
          userId: true,
          spaceId: true,
          botId: true,
          taskBotId: true,
          taskKey: true,
          projectKey: true,
          archivedAt: true,
          deleteAfter: true,
          groupId: true,
          memberUserId: true,
          externalConversationId: true,
        },
      },
    },
  });
  return rows.flatMap((r) => {
    const t = r.thread;
    if (r.watch != null || !r.crons.length || isOneShotRoutineCrons(r.crons))
      return [];
    if (
      r.threadId &&
      (!t ||
        t.userId !== actor.userId ||
        t.spaceId !== actor.spaceId ||
        t.archivedAt ||
        t.deleteAfter ||
        t.groupId ||
        t.memberUserId ||
        t.externalConversationId ||
        !(
          (t.botId === botId && t.id === origin) ||
          (!t.botId &&
            t.taskBotId === botId &&
            t.taskKey === "routine:" + r.id &&
            t.projectKey === t.taskKey)
        ))
    )
      return [];
    return [
      {
        id: r.id,
        name: r.name,
        active: r.active,
        crons: r.crons,
        timezone: r.timezone,
      },
    ];
  });
}

export async function dashboardRoutines(
  db: PrismaClient,
  actor: Owner,
  familyId: string,
) {
  const card = await panel(db, actor, familyId);
  const row = await db.dashboardItem.findFirst({
    where: { ...owner(actor), familyId },
  });
  const saved = link.safeParse(row?.value).data;
  const choices = await options(db, actor, card.botId, card.origin);
  const current = choices.find((r) => r.id === saved?.routineId);
  return {
    options: choices,
    scheduled: !!row && !saved,
    linked:
      row && saved
        ? {
            linkId: row.id,
            id: saved.routineId,
            name: current?.name ?? saved.name,
            crons: current?.crons ?? saved.crons,
            timezone: current?.timezone ?? saved.timezone,
            active: current?.active ?? false,
          }
        : null,
  };
}

export async function linkDashboardRoutine(
  db: PrismaClient,
  actor: Owner,
  input: PanelRoutineChange,
) {
  const where = { ...owner(actor), familyId: input.familyId };
  return db.$transaction(async (tx) => {
    const card = await panel(tx, actor, input.familyId, true);
    const row = await tx.dashboardItem.findFirst({ where });
    if ("unlink" in input) {
      if (row?.id !== input.unlink || !link.safeParse(row.value).success)
        throw new IsolationError();
      await tx.dashboardItem.delete({ where: { id: row.id } });
    } else {
      if (row) throw new IsolationError();
      await tx.$queryRaw`SELECT id FROM routines WHERE id=${input.routineId} AND "spaceId"=${actor.spaceId}
        AND "userId"=${actor.userId} AND "botId"=${card.botId} FOR UPDATE`;
      const [routine] = await options(
        tx,
        actor,
        card.botId,
        card.origin,
        input.routineId,
      );
      if (!routine) throw new IsolationError();
      const [clock] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      await tx.dashboardItem.create({
        data: {
          ...where,
          id: randomUUID(),
          value: {
            routineId: routine.id,
            name: routine.name,
            crons: routine.crons,
            timezone: routine.timezone,
            botId: card.botId,
            origin: card.origin,
            since: clock!.now.getTime(),
          },
        },
      });
    }
    return { ok: true };
  });
}

async function targets(db: Db, tick: Tick, target?: Target): Promise<Target[]> {
  const { runId, routineId, botId, threadId, fence } = tick;
  const [run] = await db.$queryRaw<
    { createdAt: Date; clientNonce: string }[]
  >(Prisma.sql`
    SELECT r."createdAt",r."clientNonce" FROM runs r
    JOIN routines q ON q.id=r."routineId" AND q."spaceId"=r."spaceId" AND q."userId"=r."userId"
      AND q."botId"=r."botId" AND q."threadId"=r."threadId" AND q.active
    JOIN threads t ON t.id=q."threadId"
    WHERE r.id=${runId} AND r."routineId"=${routineId} AND r."threadId"=${threadId}
      AND r."spaceId"=${tick.spaceId} AND r."userId"=${tick.userId} AND r."botId"=${botId}
      AND r.trigger='routine' AND r.status='running' AND r."leaseFence"=${fence}
      AND r."requestedByUserId" IS NULL AND r."retryOfRunId" IS NULL
    ${target ? Prisma.sql`FOR SHARE OF r,q,t` : Prisma.empty}`);
  const scheduled = routineTimerScheduledAt(routineId, run?.clientNonce);
  if (!run || !scheduled) return [];
  if (target)
    await db.$queryRaw`SELECT id FROM dashboard_items WHERE id=${target.linkId}
    AND "spaceId"=${tick.spaceId} AND "userId"=${tick.userId} FOR UPDATE`;
  const rows = await db.dashboardItem.findMany({
    where: {
      ...owner(tick),
      id: target?.linkId,
      familyId: target?.familyId,
      nextRunAt: null,
    },
  });
  const result: Target[] = [];
  for (const row of rows) {
    const saved = link.safeParse(row.value).data;
    if (
      !saved ||
      saved.routineId !== routineId ||
      saved.botId !== botId ||
      Math.min(run.createdAt.getTime(), scheduled.getTime()) <= saved.since
    )
      continue;
    if (!(await options(db, tick, botId, saved.origin, routineId)).length)
      continue;
    try {
      const card = await panel(db, tick, row.familyId, !!target);
      if (card.botId === botId && card.origin === saved.origin)
        result.push({
          familyId: row.familyId,
          linkId: row.id,
          origin: card.origin,
          key: card.key,
          title: card.title,
        });
    } catch (error) {
      if (!(error instanceof IsolationError)) throw error;
    }
  }
  return result;
}

export const routineDashboardTargets = (db: PrismaClient, tick: Tick) =>
  targets(db, tick);
const action = z.strictObject({
  action: z.literal("update"),
  familyId: z.string(),
  content: DashboardWrite.shape.content,
});
export const routineDashboardTool = {
  name: "dashboard",
  description:
    "Update a linked private dashboard item once with this run's result. Supply full replacement content. No live counters, reading, creation or sharing.",
  inputSchema: z.toJSONSchema(action, { io: "input" }),
};

class AlreadySaved extends Error {}

export async function updateRoutineDashboard(
  deps: Parameters<typeof attachWorkspaceFileToThread>[0],
  tick: Tick,
  allowed: Target[],
  args: unknown,
  operationId: string,
) {
  const data = action.parse(args);
  const target = allowed.find((item) => item.familyId === data.familyId);
  if (!target || data.content.kind === "live") throw new IsolationError();
  const entry = DashboardWrite.parse({
    key: target.key,
    title: target.title,
    content: data.content,
  });
  const nonce = "mico-panel:routine:" + tick.runId + ":" + target.familyId;
  try {
    await attachWorkspaceFileToThread(deps, {
      ...tick,
      operationId,
      filePath: fileName(target.origin, target.key),
      description: target.title,
      bytes: dashboardSnapshot(entry),
      onAttached: async (tx, row) => {
        if (row.rootArtifactId !== target.familyId) throw new IsolationError();
        const [current] = await targets(tx, tick, target);
        if (
          !current ||
          current.key !== target.key ||
          current.origin !== target.origin
        )
          throw new IsolationError();
        if (
          await tx.artifact.findFirst({
            where: {
              ...owner(tick),
              botId: tick.botId,
              runId: tick.runId,
              rootArtifactId: target.familyId,
              clientNonce: nonce,
            },
          })
        )
          throw new AlreadySaved();
        await tx.artifact.update({
          where: { id: row.id },
          data: { clientNonce: nonce },
        });
      },
    });
  } catch (error) {
    if (!(error instanceof AlreadySaved)) throw error;
  }
  return { ok: true };
}
