import { Prisma } from "./generated/prisma/client.js";
// An upload can supply a nonce, but not a run. Only the worker can bind both.
// Dereference the original run on every read so archived chats stop contributing.
export function visibleDashboard(actor: { spaceId: string; userId: string }) {
  return Prisma.sql`
    FROM artifacts a
    JOIN runs r ON r.id = a."runId" AND r."spaceId" = a."spaceId"
      AND r."userId" = a."userId" AND r."botId" = a."botId"
    JOIN artifacts root ON root.id = COALESCE(a."rootArtifactId",a.id)
      AND root."rootArtifactId" IS NULL AND root."spaceId"=a."spaceId" AND root."userId"=a."userId"
      AND root."botId"=a."botId" AND root."memberUserId" IS NULL AND root."groupId" IS NULL
      AND root."clientNonce" LIKE 'mico-panel:%'
    JOIN runs origin ON origin.id=root."runId" AND origin."spaceId"=a."spaceId"
      AND origin."userId"=a."userId" AND origin."botId"=a."botId"
      AND (origin."threadId"=r."threadId" OR a."clientNonce" LIKE 'mico-panel:routine:%')
    JOIN bots b ON b.id = r."botId" AND b."spaceId" = r."spaceId" AND b."userId" = r."userId"
    JOIN threads t ON t.id = origin."threadId" AND t."userId" = r."userId" AND t."spaceId" = r."spaceId"
    WHERE a."spaceId" = ${actor.spaceId} AND a."userId" = ${actor.userId}
      AND a."groupId" IS NULL AND a."memberUserId" IS NULL AND a."clientNonce" LIKE 'mico-panel:%'
      AND b."archivedAt" IS NULL AND t."archivedAt" IS NULL AND t."deleteAfter" IS NULL
      AND t."memberUserId" IS NULL AND t."groupId" IS NULL AND t."externalConversationId" IS NULL
      AND (t."botId" = b.id OR (t."taskBotId" = b.id AND t."projectKey" = 'mico:' || b.id))`;
}
