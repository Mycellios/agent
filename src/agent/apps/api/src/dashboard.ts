import type { Actor, DashboardReference } from "@mycellios/contracts";
import { Prisma, type PrismaClient } from "@mycellios/db";

// An upload can supply a nonce, but not a run. Only the worker can bind both.
// Dereference the original run on every read so archived chats stop contributing.
function visibleDashboard(actor: Actor) {
  return Prisma.sql`
    FROM artifacts a
    JOIN runs r ON r.id = a."runId" AND r."spaceId" = a."spaceId"
      AND r."userId" = a."userId" AND r."botId" = a."botId"
    JOIN bots b ON b.id = r."botId" AND b."spaceId" = r."spaceId" AND b."userId" = r."userId"
    JOIN threads t ON t.id = r."threadId" AND t."userId" = r."userId" AND t."spaceId" = r."spaceId"
    WHERE a."spaceId" = ${actor.spaceId} AND a."userId" = ${actor.userId}
      AND a."groupId" IS NULL AND a."memberUserId" IS NULL AND a."clientNonce" LIKE 'mico-panel:%'
      AND b."archivedAt" IS NULL AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL
      AND t."memberUserId" IS NULL AND t."groupId" IS NULL AND t."externalConversationId" IS NULL
      AND (t."botId" = b.id OR (t."taskBotId" = b.id AND t."projectKey" = 'mico:' || b.id))`;
}

export async function hasDashboard(db: PrismaClient, actor: Actor) {
  const rows = await db.$queryRaw<{ present: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 ${visibleDashboard(actor)}) AS present`);
  return rows[0]?.present === true;
}

export async function listDashboard(
  db: PrismaClient,
  actor: Actor,
  familyId?: string,
) {
  type Row = Omit<DashboardReference, "createdAt"> & { createdAt: Date };
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (COALESCE(a."rootArtifactId", a.id))
        COALESCE(a."rootArtifactId", a.id) AS "familyId", a.id, a.version, a."botId",
        a."createdAt", a."clientNonce", t.id AS "threadId", t."taskBotId" IS NOT NULL AS task
      ${visibleDashboard(actor)}
      ORDER BY COALESCE(a."rootArtifactId", a.id), a.version DESC
    )
    SELECT id, version, "botId", "threadId", "familyId", task, "createdAt",
      CASE WHEN "clientNonce" LIKE 'mico-panel:messages:%' THEN
        (SELECT count(*)::int FROM messages m WHERE m."threadId" = latest."threadId" AND m.role IN ('user','bot'))
      WHEN "clientNonce" LIKE 'mico-panel:completed_runs:%' THEN
        (SELECT count(*)::int FROM runs r WHERE r."threadId" = latest."threadId"
          AND r."botId" = latest."botId" AND r."spaceId" = ${actor.spaceId}
          AND r."userId" = ${actor.userId} AND r.status = 'completed')
      WHEN "clientNonce" LIKE 'mico-panel:open_tasks:%' THEN
        (SELECT count(*)::int FROM threads q WHERE q."spaceId"=${actor.spaceId} AND q."userId"=${actor.userId}
         AND q."taskBotId"=latest."botId" AND q."projectKey"='mico:' || latest."botId"
         AND q."archivedAt" IS NULL AND q."deleteAfter" IS NULL AND q."groupId" IS NULL
         AND q."memberUserId" IS NULL AND q."externalConversationId" IS NULL)
      WHEN "clientNonce" LIKE 'mico-panel:model_usage:%' THEN
        (SELECT count(*)::int FROM usage_records u JOIN runs r ON r.id=u."runId"
          WHERE u."spaceId"=${actor.spaceId} AND u."userId"=${actor.userId} AND u."botId"=latest."botId"
          AND r."spaceId"=u."spaceId" AND r."botId"=u."botId" AND r."userId"=u."userId" AND r."threadId"=latest."threadId")
      END AS "liveValue"
    FROM latest ${familyId ? Prisma.sql`WHERE "familyId"=${familyId}` : Prisma.empty} ORDER BY "createdAt" DESC, id DESC LIMIT 60`);
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));
}
