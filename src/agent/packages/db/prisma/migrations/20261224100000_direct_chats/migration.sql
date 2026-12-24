CREATE TABLE "direct_chats" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "projectId" TEXT REFERENCES "development_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "title" TEXT NOT NULL,
  "history" JSONB NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "lease" TEXT,
  "expiresAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "direct_chats_spaceId_userId_updatedAt_idx" ON "direct_chats" ("spaceId","userId","updatedAt");
ALTER TABLE "direct_chats" ENABLE ROW LEVEL SECURITY;
CREATE POLICY direct_chats_tenant ON "direct_chats"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '') AND "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY direct_chats_system ON "direct_chats"
  USING (current_setting('app.rls_bypass', true) = 'on');
