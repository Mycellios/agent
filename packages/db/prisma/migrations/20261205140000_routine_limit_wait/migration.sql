-- mycellios-migration: contract
-- A routine's choice at a usage limit (whenLimitReached, specs/pc-away-work phase 1). The column
-- is nullable and the previous release never reads it. The marker covers the widened CHECK only;
-- it still accepts every value the previous release writes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- The usage limit's reset that a routine run waited for or was skipped at. Kept after the run
-- starts again: a run waits at most once.
ALTER TABLE "runs" ADD COLUMN "limitResetAt" TIMESTAMP(3);

-- Widen: offline, busy and pc_away stay valid, usage_limit joins them.
ALTER TABLE "runs" DROP CONSTRAINT IF EXISTS "runs_missed_reason_check";
ALTER TABLE "runs" ADD CONSTRAINT "runs_missed_reason_check"
  CHECK ("missedReason" IS NULL OR "missedReason" IN ('offline', 'busy', 'pc_away', 'usage_limit')) NOT VALID;

COMMIT;
