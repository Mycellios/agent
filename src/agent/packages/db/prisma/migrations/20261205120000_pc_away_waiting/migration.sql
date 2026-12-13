-- mycellios-migration: contract
-- Work that waits for a This PC Mico's away PC (specs/pc-away-work, phase 1). The columns are
-- nullable and the previous release never reads them. The marker covers the widened CHECK, the
-- two new CHECKs and the backfill below; no constraint narrows what the previous release writes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "runs" ADD COLUMN "waitingForDevice" TEXT,
  ADD COLUMN "waitingSince" TIMESTAMP(3);

ALTER TABLE "routines" ADD COLUMN "whenPcAway" TEXT,
  ADD COLUMN "whenLimitReached" TEXT;

-- Widen: offline and busy stay valid, pc_away joins them.
ALTER TABLE "runs" DROP CONSTRAINT IF EXISTS "runs_missed_reason_check";
ALTER TABLE "runs" ADD CONSTRAINT "runs_missed_reason_check"
  CHECK ("missedReason" IS NULL OR "missedReason" IN ('offline', 'busy', 'pc_away')) NOT VALID;

-- New columns are all NULL, so NOT VALID skips a scan under the exclusive lock.
ALTER TABLE "routines" ADD CONSTRAINT "routines_when_pc_away_check"
  CHECK ("whenPcAway" IS NULL OR "whenPcAway" IN ('run_once', 'skip', 'backup')) NOT VALID;
ALTER TABLE "routines" ADD CONSTRAINT "routines_when_limit_reached_check"
  CHECK ("whenLimitReached" IS NULL OR "whenLimitReached" IN ('wait', 'skip')) NOT VALID;

-- Routines of native-engine This PC Micos that answered on the server while their PC was away
-- in the last 30 days keep doing so (backup). Routine runs do not record their engine, so the
-- server workspace they were pinned to identifies them.
UPDATE "routines" AS r SET "whenPcAway" = 'backup'
WHERE r."whenPcAway" IS NULL
  AND r."isolatedBrowser" = false
  AND EXISTS (
    SELECT 1 FROM "bots" AS b JOIN "computers" AS c ON c.id = b."computerId"
    WHERE b.id = r."botId" AND b."agentEngine" <> 'pi' AND c.kind = 'desktop' AND c.scope = 'dedicated'
  )
  AND EXISTS (
    SELECT 1 FROM "runs" AS x
    WHERE x."routineId" = r.id AND x."cloudComputerId" IS NOT NULL
      AND x."createdAt" > CURRENT_TIMESTAMP - INTERVAL '30 days'
  );

COMMIT;
