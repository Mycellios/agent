-- The pc_away push notice (specs/pc-away-work, phase 1): one row per PC absence that work has
-- waited for, so the notice goes out once and closes when the PC returns or nothing waits.
-- Additive: a new system-only table that the previous release never reads.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE pc_away_notices (
  id text PRIMARY KEY,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "spaceId" text NOT NULL,
  "deviceKey" text NOT NULL,
  -- The PC's lastSeenAt when the notice was decided; NULL for a key that never registered.
  "awaySince" TIMESTAMP(3),
  -- The conversation of the work that waited longest, which the notice opens.
  "botId" text NOT NULL,
  "threadId" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "sentAt" timestamptz,
  "resolvedAt" timestamptz
);
CREATE INDEX pc_away_notices_open ON pc_away_notices ("createdAt") WHERE "resolvedAt" IS NULL;
ALTER TABLE pc_away_notices ENABLE ROW LEVEL SECURITY;
CREATE POLICY pc_away_notices_system ON pc_away_notices USING (current_setting('app.rls_bypass', true) = 'on') WITH CHECK (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
