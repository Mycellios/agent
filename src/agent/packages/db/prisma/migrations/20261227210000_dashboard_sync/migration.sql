-- One owner-created share link per artifact family, pinned to the exact version the owner
-- shared (specs/artifact-share-links). Additive: older API releases never read it.
CREATE TABLE artifact_protected_shares (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
  "rootArtifactId" TEXT NOT NULL UNIQUE REFERENCES artifacts(id) ON DELETE CASCADE,
  "artifactId" TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  "spaceId" TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  salt TEXT NOT NULL,
  digest TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  "windowAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "artifact_protected_shares_spaceId_userId_idx" ON artifact_protected_shares ("spaceId", "userId");
CREATE INDEX "artifact_protected_shares_artifactId_idx" ON artifact_protected_shares ("artifactId");
ALTER TABLE artifact_protected_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifact_protected_shares FORCE ROW LEVEL SECURITY;
CREATE POLICY artifact_protected_shares_owner ON artifact_protected_shares USING (
  "spaceId"=NULLIF(current_setting('app.space_id',true),'') AND
  "userId"=NULLIF(current_setting('app.user_id',true),'') AND
  EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=artifact_protected_shares."spaceId" AND m."userId"=artifact_protected_shares."userId")
);
CREATE POLICY artifact_protected_shares_system ON artifact_protected_shares USING (current_setting('app.rls_bypass',true)='on');

CREATE TABLE dashboard_states (
  id TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  value JSONB NOT NULL,
  UNIQUE ("spaceId","userId")
);
ALTER TABLE dashboard_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_states FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_states_owner ON dashboard_states USING (
  "spaceId"=NULLIF(current_setting('app.space_id',true),'') AND
  "userId"=NULLIF(current_setting('app.user_id',true),'') AND
  EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=dashboard_states."spaceId" AND m."userId"=dashboard_states."userId")
);
CREATE POLICY dashboard_states_system ON dashboard_states USING (current_setting('app.rls_bypass',true)='on');

CREATE TABLE dashboard_drafts (
  id TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  value JSONB NOT NULL,
  "familyId" TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  UNIQUE ("spaceId","userId","familyId")
);
ALTER TABLE dashboard_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_drafts_owner ON dashboard_drafts USING (
  "spaceId"=NULLIF(current_setting('app.space_id',true),'') AND
  "userId"=NULLIF(current_setting('app.user_id',true),'') AND
  EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=dashboard_drafts."spaceId" AND m."userId"=dashboard_drafts."userId")
);
CREATE POLICY dashboard_drafts_system ON dashboard_drafts USING (current_setting('app.rls_bypass',true)='on');
CREATE POLICY family_guard ON dashboard_drafts AS RESTRICTIVE USING (
    current_setting('app.rls_bypass',true)='on' OR EXISTS (
      SELECT 1 FROM artifacts a WHERE a.id=dashboard_drafts."familyId" AND a."rootArtifactId" IS NULL
      AND a."spaceId"=dashboard_drafts."spaceId" AND a."userId"=dashboard_drafts."userId"));

CREATE TABLE dashboard_items (
  id TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  value JSONB NOT NULL,
  "familyId" TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  "nextRunAt" TIMESTAMP(3),
  "leaseUntil" TIMESTAMP(3),
  "leaseId" TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  UNIQUE ("spaceId","userId","familyId")
);
ALTER TABLE dashboard_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_items FORCE ROW LEVEL SECURITY;
CREATE POLICY dashboard_items_owner ON dashboard_items USING (
  "spaceId"=NULLIF(current_setting('app.space_id',true),'') AND
  "userId"=NULLIF(current_setting('app.user_id',true),'') AND
  EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=dashboard_items."spaceId" AND m."userId"=dashboard_items."userId")
);
CREATE POLICY dashboard_items_system ON dashboard_items USING (current_setting('app.rls_bypass',true)='on');
CREATE POLICY family_guard ON dashboard_items AS RESTRICTIVE USING (
    current_setting('app.rls_bypass',true)='on' OR EXISTS (
      SELECT 1 FROM artifacts a WHERE a.id=dashboard_items."familyId" AND a."rootArtifactId" IS NULL
      AND a."spaceId"=dashboard_items."spaceId" AND a."userId"=dashboard_items."userId"));

CREATE INDEX "dashboard_items_nextRunAt_idx" ON dashboard_items ("nextRunAt");

-- Serialize both API generations on the same family, including rollback writers.
CREATE FUNCTION guard_share_family() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM artifacts WHERE id=NEW."rootArtifactId" AND "rootArtifactId" IS NULL
    AND "spaceId"=NEW."spaceId" AND "userId"=NEW."userId" FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM artifacts WHERE id=NEW."artifactId"
    AND COALESCE("rootArtifactId",id)=NEW."rootArtifactId"
    AND "userId"=NEW."userId" AND "spaceId"=NEW."spaceId") THEN
    RAISE EXCEPTION 'Invalid share family';
  END IF;
  IF (TG_TABLE_NAME='artifact_shares' AND EXISTS (
      SELECT 1 FROM artifact_protected_shares WHERE "rootArtifactId"=NEW."rootArtifactId"))
    OR (TG_TABLE_NAME='artifact_protected_shares' AND EXISTS (
      SELECT 1 FROM artifact_shares WHERE "rootArtifactId"=NEW."rootArtifactId")) THEN
    RAISE EXCEPTION 'Share family already in use';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_share BEFORE INSERT OR UPDATE OF "artifactId","rootArtifactId","userId","spaceId"
  ON artifact_shares FOR EACH ROW EXECUTE FUNCTION guard_share_family();
CREATE TRIGGER guard_protected_share BEFORE INSERT OR UPDATE OF "artifactId","rootArtifactId","userId","spaceId"
  ON artifact_protected_shares FOR EACH ROW EXECUTE FUNCTION guard_share_family();
