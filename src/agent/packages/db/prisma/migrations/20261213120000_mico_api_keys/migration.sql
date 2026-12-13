-- specs/scoped-api-keys: one owner-issued key per Mico with permissions chosen at creation.
-- Older mycs_ and mycr_ tokens keep their own tables and keep working.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE "mico_api_keys" (
  "id" TEXT PRIMARY KEY,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "hint" TEXT NOT NULL,
  "permissions" TEXT[] NOT NULL,
  "maxRoutines" INTEGER,
  "namePrefix" TEXT,
  "minIntervalMinutes" INTEGER,
  "allowWatch" BOOLEAN,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mico_api_keys_permissions_check" CHECK (
    cardinality("permissions") BETWEEN 1 AND 2 AND
    "permissions" <@ ARRAY['micos.message', 'micos.routines']::TEXT[]
  ),
  CONSTRAINT "mico_api_keys_limits_check" CHECK (
    ("maxRoutines" IS NULL OR "maxRoutines" BETWEEN 1 AND 25) AND
    ("minIntervalMinutes" IS NULL OR "minIntervalMinutes" IN (15, 30, 60)) AND
    (NOT ('micos.routines' = ANY("permissions")) OR
      ("maxRoutines" IS NOT NULL AND "minIntervalMinutes" IS NOT NULL AND "allowWatch" IS NOT NULL))
  )
);
CREATE UNIQUE INDEX "mico_api_keys_digest_key" ON "mico_api_keys" ("digest");
CREATE INDEX "mico_api_keys_botId_idx" ON "mico_api_keys" ("botId");

ALTER TABLE "mico_api_keys" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mico_api_keys_tenant ON "mico_api_keys" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY mico_api_keys_system ON "mico_api_keys"
  USING (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
