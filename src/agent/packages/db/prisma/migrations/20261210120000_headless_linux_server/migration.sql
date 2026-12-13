-- Headless Linux server enrollment claims and revocable device credentials
-- (specs/headless-linux-server/spec.md). Strictly additive: two new tables with RLS
-- enabled; the previous release reads and writes neither.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE "desktop_enrollment_claims" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "claimHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desktop_enrollment_claims_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "desktop_enrollment_claims_claimHash_key" ON "desktop_enrollment_claims"("claimHash");
CREATE INDEX "desktop_enrollment_claims_userId_createdAt_idx" ON "desktop_enrollment_claims"("userId", "createdAt");
CREATE INDEX "desktop_enrollment_claims_expiresAt_idx" ON "desktop_enrollment_claims"("expiresAt");

ALTER TABLE "desktop_enrollment_claims"
  ADD CONSTRAINT "desktop_enrollment_claims_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "desktop_enrollment_claims"
  ADD CONSTRAINT "desktop_enrollment_claims_spaceId_userId_fkey"
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "desktop_enrollment_claims" ENABLE ROW LEVEL SECURITY;
CREATE POLICY desktop_enrollment_claims_tenant ON "desktop_enrollment_claims"
  USING ("spaceId"=NULLIF(current_setting('app.space_id',true),'') AND "userId"=NULLIF(current_setting('app.user_id',true),''));
CREATE POLICY desktop_enrollment_claims_system ON "desktop_enrollment_claims"
  USING (current_setting('app.rls_bypass',true)='on');

CREATE TABLE "desktop_device_credentials" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT,
    "platform" TEXT NOT NULL DEFAULT 'linux',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "desktop_device_credentials_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "desktop_device_credentials_platform_check" CHECK ("platform" IN ('windows', 'macos', 'linux'))
);

CREATE UNIQUE INDEX "desktop_device_credentials_tokenHash_key" ON "desktop_device_credentials"("tokenHash");
CREATE INDEX "desktop_device_credentials_userId_deviceKey_idx" ON "desktop_device_credentials"("userId", "deviceKey");
CREATE INDEX "desktop_device_credentials_userId_revokedAt_idx" ON "desktop_device_credentials"("userId", "revokedAt");

ALTER TABLE "desktop_device_credentials"
  ADD CONSTRAINT "desktop_device_credentials_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "desktop_device_credentials" ENABLE ROW LEVEL SECURITY;
CREATE POLICY desktop_device_credentials_tenant ON "desktop_device_credentials"
  USING ("userId"=NULLIF(current_setting('app.user_id',true),''));
CREATE POLICY desktop_device_credentials_system ON "desktop_device_credentials"
  USING (current_setting('app.rls_bypass',true)='on');

COMMIT;
