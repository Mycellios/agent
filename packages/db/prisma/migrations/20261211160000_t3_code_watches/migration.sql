-- T3 Code threads a Mico messaged or started, checked until their run settles.
CREATE TABLE "t3_code_watches" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "t3ThreadId" TEXT NOT NULL,
  "t3RunId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'watching',
  "seenRunning" BOOLEAN NOT NULL DEFAULT false,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deadlineAt" TIMESTAMP(3) NOT NULL,
  "nextPollAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "errorCount" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "t3_code_watches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "t3_code_watches_threadId_t3ThreadId_key" ON "t3_code_watches"("threadId", "t3ThreadId");
CREATE INDEX "t3_code_watches_spaceId_userId_id_idx" ON "t3_code_watches"("spaceId", "userId", "id");
ALTER TABLE "t3_code_watches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY t3_code_watches_tenant ON "t3_code_watches" USING ("spaceId"=NULLIF(current_setting('app.space_id',true),'') AND "userId"=NULLIF(current_setting('app.user_id',true),''));
CREATE POLICY t3_code_watches_system ON "t3_code_watches" USING (current_setting('app.rls_bypass',true)='on');
