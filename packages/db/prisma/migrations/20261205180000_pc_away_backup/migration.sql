-- The person chose to answer one turn of a native This PC Mico with its backup model on the
-- server while its PC is away (specs/pc-away-work, phase 5). Additive: the column is nullable and
-- the previous release never reads it.
ALTER TABLE "runs" ADD COLUMN "pcAwayBackup" BOOLEAN;
