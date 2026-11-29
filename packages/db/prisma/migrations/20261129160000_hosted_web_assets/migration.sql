-- App media is indexed by the exact retained revision that may serve it.
-- Bytes remain sealed in ArtifactStore. The API verifies access before using system scope.
CREATE TABLE hosted_web_assets (
  id TEXT PRIMARY KEY,
  "siteId" TEXT NOT NULL,
  "revisionId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL UNIQUE,
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 26214400),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hosted_web_assets_siteId_revisionId_fkey"
    FOREIGN KEY ("siteId", "revisionId") REFERENCES hosted_web_revisions ("siteId", id)
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "hosted_web_assets_siteId_userId_spaceId_fkey"
    FOREIGN KEY ("siteId", "userId", "spaceId") REFERENCES hosted_webs (id, "userId", "spaceId")
    ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "hosted_web_assets_siteId_revisionId_idx"
  ON hosted_web_assets ("siteId", "revisionId");

ALTER TABLE hosted_web_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted_web_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY hosted_web_assets_system ON hosted_web_assets
  USING (current_setting('app.rls_bypass', true) = 'on');

CREATE TRIGGER hosted_web_asset_tombstone AFTER DELETE ON hosted_web_assets
  FOR EACH ROW EXECUTE FUNCTION hosted_web_file_tombstone();
