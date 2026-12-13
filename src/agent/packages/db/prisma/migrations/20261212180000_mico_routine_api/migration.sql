-- specs/mico-routine-api: owner-issued routine manager tokens, their audit trail and the
-- provenance columns on routines.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE "mico_routine_tokens" (
  "id" TEXT PRIMARY KEY,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "hint" TEXT NOT NULL,
  "maxRoutines" INTEGER NOT NULL DEFAULT 5,
  "namePrefix" TEXT,
  "minIntervalMinutes" INTEGER NOT NULL DEFAULT 60,
  "allowWatch" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mico_routine_tokens_limits_check" CHECK (
    "maxRoutines" BETWEEN 1 AND 25 AND "minIntervalMinutes" IN (15, 30, 60)
  )
);
CREATE UNIQUE INDEX "mico_routine_tokens_digest_key" ON "mico_routine_tokens" ("digest");
CREATE INDEX "mico_routine_tokens_botId_idx" ON "mico_routine_tokens" ("botId");

CREATE TABLE "mico_routine_audit" (
  "id" TEXT PRIMARY KEY,
  "tokenId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "routineId" TEXT,
  "routineName" TEXT,
  "detail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "mico_routine_audit_botId_createdAt_idx" ON "mico_routine_audit" ("botId", "createdAt");
CREATE INDEX "mico_routine_audit_tokenId_createdAt_idx" ON "mico_routine_audit" ("tokenId", "createdAt");

ALTER TABLE "routines" ADD COLUMN "createdByTokenId" TEXT;
ALTER TABLE "routines" ADD COLUMN "createdByTokenName" TEXT;
ALTER TABLE "routines" ADD COLUMN "scriptVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "routines" ADD COLUMN "scriptDigest" TEXT;
ALTER TABLE "routines" ADD COLUMN "ownerEditedAt" TIMESTAMP(3);
CREATE INDEX "routines_createdByTokenId_idx" ON "routines" ("createdByTokenId");

ALTER TABLE "mico_routine_tokens" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mico_routine_tokens_tenant ON "mico_routine_tokens" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY mico_routine_tokens_system ON "mico_routine_tokens"
  USING (current_setting('app.rls_bypass', true) = 'on');

ALTER TABLE "mico_routine_audit" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mico_routine_audit_tenant ON "mico_routine_audit" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY mico_routine_audit_system ON "mico_routine_audit"
  USING (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
