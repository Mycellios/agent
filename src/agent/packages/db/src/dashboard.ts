import { Prisma } from "./generated/prisma/client.js";
// An upload can supply a nonce, but not a run. Only the worker can bind both.
// Dereference the original run on every read so archived chats stop contributing.
export function visibleDashboard(actor: { spaceId: string; userId: string }) {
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
