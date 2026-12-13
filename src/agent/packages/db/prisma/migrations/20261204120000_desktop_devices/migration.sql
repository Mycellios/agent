-- The owner's PCs (name, system, last seen), so a Mico's home PC keeps its name while
-- it is offline (specs/desktop-mico-ownership/spec.md). Additive: the previous release
-- never reads this table.
CREATE TABLE "desktop_devices" (
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "name" TEXT,
    "platform" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "desktop_devices_pkey" PRIMARY KEY ("spaceId","userId","deviceKey")
);

-- AddForeignKey
ALTER TABLE "desktop_devices" ADD CONSTRAINT "desktop_devices_spaceId_userId_fkey" FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "desktop_devices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY desktop_devices_tenant ON "desktop_devices" USING ("spaceId"=NULLIF(current_setting('app.space_id',true),'') AND "userId"=NULLIF(current_setting('app.user_id',true),''));
CREATE POLICY desktop_devices_system ON "desktop_devices" USING (current_setting('app.rls_bypass',true)='on');
