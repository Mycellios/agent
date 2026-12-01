BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "shared_channel_members" (
  "threadId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "lastReadSeq" INTEGER NOT NULL DEFAULT -1,
  CONSTRAINT "shared_channel_members_pkey" PRIMARY KEY ("threadId", "userId"),
  CONSTRAINT "shared_channel_members_thread_fkey" FOREIGN KEY ("threadId", "spaceId", "ownerUserId")
    REFERENCES "threads" ("id", "spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shared_channel_members_membership_fkey" FOREIGN KEY ("spaceId", "userId")
    REFERENCES "space_members" ("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "shared_channel_members_spaceId_userId_idx" ON "shared_channel_members" ("spaceId", "userId");

ALTER TABLE "shared_channel_members" ENABLE ROW LEVEL SECURITY;
CREATE POLICY shared_channel_members_tenant ON "shared_channel_members" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  ("userId" = NULLIF(current_setting('app.user_id', true), '') OR
   "ownerUserId" = NULLIF(current_setting('app.user_id', true), ''))
);
CREATE POLICY shared_channel_members_system ON "shared_channel_members"
  USING (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
