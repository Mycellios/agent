-- iOS Live Activity push tokens and their APNs outbox (specs/apple-live-activities/spec.md).
-- Additive: two new tables that older API and worker releases never read or write. Code
-- without them keeps Live Activities local to the open app.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- One row per activity ("activity", bound to one Mico conversation) or per device
-- ("start", an iOS 17.2 push-to-start token). Tokens are encrypted; digest finds a repeat.
CREATE TABLE live_activity_tokens (
  id text PRIMARY KEY,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "sessionId" text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('activity', 'start')),
  digest text NOT NULL UNIQUE,
  ciphertext text NOT NULL,
  "botId" text,
  "threadId" text,
  -- Phase of the last queued push ("working", "waiting"...): a change sends an update.
  "lastPhase" text,
  "lastSentAt" timestamptz,
  "expiresAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'activity') = ("botId" IS NOT NULL AND "threadId" IS NOT NULL))
);
CREATE INDEX live_activity_tokens_user_thread ON live_activity_tokens ("userId", "threadId");
CREATE INDEX live_activity_tokens_expires ON live_activity_tokens ("expiresAt");

-- Durable outbox. The payload (status line, Mico name) is encrypted; rows carry only ids.
CREATE TABLE live_activity_deliveries (
  id text PRIMARY KEY,
  "tokenId" text NOT NULL REFERENCES live_activity_tokens(id) ON DELETE CASCADE,
  "userId" text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "spaceId" text NOT NULL,
  "botId" text NOT NULL,
  "threadId" text NOT NULL,
  "runId" text NOT NULL,
  event text NOT NULL CHECK (event IN ('start', 'update', 'end')),
  "eventKey" text NOT NULL,
  ciphertext text NOT NULL,
  "dueAt" timestamptz NOT NULL DEFAULT now(),
  "expiresAt" timestamptz NOT NULL,
  "leaseUntil" timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  "finishedAt" timestamptz,
  "sentAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("tokenId", "eventKey")
);
CREATE INDEX live_activity_deliveries_due ON live_activity_deliveries ("dueAt") WHERE "finishedAt" IS NULL;
CREATE INDEX live_activity_deliveries_expires ON live_activity_deliveries ("expiresAt");

-- The owner sees only their own rows; the API and workers use the named system bypass.
ALTER TABLE live_activity_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_activity_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY live_activity_tokens_owner ON live_activity_tokens
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY live_activity_tokens_system ON live_activity_tokens
  USING (current_setting('app.rls_bypass', true) = 'on') WITH CHECK (current_setting('app.rls_bypass', true) = 'on');
ALTER TABLE live_activity_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_activity_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY live_activity_deliveries_owner ON live_activity_deliveries
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY live_activity_deliveries_system ON live_activity_deliveries
  USING (current_setting('app.rls_bypass', true) = 'on') WITH CHECK (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
