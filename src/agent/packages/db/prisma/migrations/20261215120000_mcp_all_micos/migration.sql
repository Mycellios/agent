-- Connectors shared with every Mico: one flag instead of one assignment per Mico.
-- Additive: older revisions ignore the column and keep reading the per-Mico assignments.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "mcp_servers" ADD COLUMN "allMicos" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
