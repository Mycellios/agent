BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "routine_private_sources" (
  "routineId" TEXT PRIMARY KEY REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "serverId" TEXT NOT NULL REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "serverRevision" INTEGER NOT NULL,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "routine_private_sources_serverId_idx" ON "routine_private_sources" ("serverId");
CREATE INDEX "routine_private_sources_spaceId_userId_botId_idx" ON "routine_private_sources" ("spaceId", "userId", "botId");
ALTER TABLE "routine_private_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "routine_private_sources" FORCE ROW LEVEL SECURITY;
CREATE POLICY routine_private_sources_tenant ON "routine_private_sources"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
     AND "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY routine_private_sources_system ON "routine_private_sources"
  USING (current_setting('app.rls_bypass', true) = 'on');
COMMIT;
