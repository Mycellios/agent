CREATE TABLE "paired_antseed_connections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "catalog" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "paired_antseed_connections_spaceId_userId_fkey"
      FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId")
      ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "paired_antseed_connections_spaceId_userId_deviceKey_key"
  ON "paired_antseed_connections"("spaceId", "userId", "deviceKey");

ALTER TABLE "paired_antseed_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "paired_antseed_connections" FORCE ROW LEVEL SECURITY;
CREATE POLICY paired_antseed_connections_tenant ON "paired_antseed_connections"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY paired_antseed_connections_system ON "paired_antseed_connections"
  USING (current_setting('app.rls_bypass', true) = 'on');
