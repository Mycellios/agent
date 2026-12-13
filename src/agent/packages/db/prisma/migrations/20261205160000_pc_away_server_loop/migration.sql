-- A Pi turn of a This PC Mico that started on the server while its PC was away
-- (specs/pc-away-work, phase 2). Additive: the column is nullable and the previous release never
-- reads it.
ALTER TABLE "runs" ADD COLUMN "serverLoop" BOOLEAN;
