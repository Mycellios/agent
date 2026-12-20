-- A project-local grant never becomes an account grant on upgrade.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
ALTER TABLE "mcp_servers" ADD COLUMN "accountWide" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
