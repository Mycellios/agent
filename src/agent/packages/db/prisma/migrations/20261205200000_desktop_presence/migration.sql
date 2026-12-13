-- Presence the server can trust (specs/pc-away-work/spec.md §5): each PC's current state and
-- why it left, plus a bounded history of its transitions for its usual absences. Additive: the
-- new columns are nullable, the table is new, and the previous release reads neither.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "desktop_devices"
  ADD COLUMN "state" TEXT,
  ADD COLUMN "stateReason" TEXT,
  ADD COLUMN "stateAt" TIMESTAMP(3),
  ADD COLUMN "nextWakeAt" TIMESTAMP(3);

CREATE TABLE "desktop_device_presence" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desktop_device_presence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "desktop_device_presence_state_check" CHECK ("state" IN ('online', 'offline', 'away')),
    CONSTRAINT "desktop_device_presence_reason_check" CHECK ("reason" IS NULL OR "reason" IN ('quit', 'update', 'sleep'))
);

CREATE INDEX "desktop_device_presence_spaceId_userId_deviceKey_at_idx" ON "desktop_device_presence"("spaceId", "userId", "deviceKey", "at");

ALTER TABLE "desktop_device_presence" ADD CONSTRAINT "desktop_device_presence_spaceId_userId_fkey" FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "desktop_device_presence" ENABLE ROW LEVEL SECURITY;
CREATE POLICY desktop_device_presence_tenant ON "desktop_device_presence" USING ("spaceId"=NULLIF(current_setting('app.space_id',true),'') AND "userId"=NULLIF(current_setting('app.user_id',true),''));
CREATE POLICY desktop_device_presence_system ON "desktop_device_presence" USING (current_setting('app.rls_bypass',true)='on');

COMMIT;
