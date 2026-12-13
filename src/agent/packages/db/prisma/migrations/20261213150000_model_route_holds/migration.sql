-- specs/model-failover: routes whose provider failed lately, so turns start on a healthy backup.
-- Additive: older revisions ignore the table.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE "model_route_holds" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "credentialId" TEXT NOT NULL DEFAULT '',
  "modelId" TEXT NOT NULL DEFAULT '',
  "cause" TEXT NOT NULL,
  "until" TIMESTAMP(3) NOT NULL,
  "failures" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "model_route_holds_cause_check" CHECK ("cause" IN ('billing', 'usage', 'rate', 'auth', 'unavailable')),
  CONSTRAINT "model_route_holds_failures_check" CHECK ("failures" BETWEEN 1 AND 1000)
);
CREATE UNIQUE INDEX "model_route_holds_userId_provider_credentialId_modelId_key"
  ON "model_route_holds"("userId", "provider", "credentialId", "modelId");
CREATE INDEX "model_route_holds_userId_until_idx" ON "model_route_holds"("userId", "until");

COMMIT;
