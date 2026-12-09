-- Per-conversation approval override; null follows the account or Space mode.
ALTER TABLE "threads" ADD COLUMN "approvalMode" TEXT;
