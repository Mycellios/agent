-- No backfill. Earlier grants only authorize their original Micos.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "account_mico_grants" (
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "keyId" TEXT NOT NULL,
  "remoteUserId" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "hint" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("userId", "keyId")
);
CREATE UNIQUE INDEX "account_mico_grants_digest_key" ON "account_mico_grants" ("digest");
ALTER TABLE "account_mico_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account_mico_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY account_mico_grants_system ON "account_mico_grants"
  USING (current_setting('app.rls_bypass', true) = 'on');
COMMIT;
