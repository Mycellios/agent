-- mycellios-migration: contract
-- Private sharing for hosted webs (specs/hosted-web-platform/spec.md, phase 2). Additive for the
-- previous release: it never reads the new columns or table and every new column has a default.
-- Marked as a contract migration only for its backfill and the CHECK/unique index/foreign key on
-- the existing table, so the deploy takes a snapshot first; nothing the previous release writes is
-- rejected (its new apps take the defaults).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE hosted_webs ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('private', 'space', 'people', 'public'));
ALTER TABLE hosted_webs ADD COLUMN "spaceRole" TEXT NOT NULL DEFAULT 'view'
  CHECK ("spaceRole" IN ('view', 'interact', 'edit'));

-- The live revision of an app that is not public. "publishedRevisionId" stays reserved for public
-- apps, because the previous release serves, lists and lets anyone clone every app that has it:
-- after an image rollback (the schema stays migrated) a shared app must not become public.
ALTER TABLE hosted_webs ADD COLUMN "sharedRevisionId" TEXT;
ALTER TABLE hosted_webs ADD CONSTRAINT hosted_webs_shared_revision_fk
  FOREIGN KEY (id, "sharedRevisionId") REFERENCES hosted_web_revisions ("siteId", id)
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Existing apps keep what they had: a published app stays public (its publishedRevisionId is
-- kept), an unpublished one private. An app the previous release publishes later, whatever this
-- column says, is public too: the new release reads publishedRevisionId as visibility public.
UPDATE hosted_webs SET visibility = 'public' WHERE "publishedRevisionId" IS NOT NULL;

-- Lets a member row name its app and Space together, so an app is shared only inside its Space.
CREATE UNIQUE INDEX "hosted_webs_id_spaceId_key" ON hosted_webs (id, "spaceId");

CREATE TABLE hosted_web_members (
  "siteId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view', 'interact', 'edit')),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT hosted_web_members_pkey PRIMARY KEY ("siteId", "userId"),
  -- Deleting the app removes its people.
  CONSTRAINT "hosted_web_members_siteId_spaceId_fkey" FOREIGN KEY ("siteId", "spaceId")
    REFERENCES hosted_webs (id, "spaceId") ON DELETE CASCADE ON UPDATE NO ACTION,
  -- Removal from the Space and leaving it remove the person's shares.
  CONSTRAINT "hosted_web_members_spaceId_userId_fkey" FOREIGN KEY ("spaceId", "userId")
    REFERENCES space_members ("spaceId", "userId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "hosted_web_members_spaceId_userId_idx" ON hosted_web_members ("spaceId", "userId");

-- The app's owner manages its people; a person reads only their own row. Both must still be
-- members of the Space. The API resolves access as system on every call; this is the second fence.
ALTER TABLE hosted_web_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted_web_members FORCE ROW LEVEL SECURITY;
CREATE POLICY hosted_web_members_owner ON hosted_web_members USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  EXISTS (
    SELECT 1 FROM hosted_webs w
    WHERE w.id = hosted_web_members."siteId" AND w."spaceId" = hosted_web_members."spaceId"
      AND w."userId" = NULLIF(current_setting('app.user_id', true), '')
  ) AND
  EXISTS (
    SELECT 1 FROM space_members m
    WHERE m."spaceId" = hosted_web_members."spaceId"
      AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
  )
);
CREATE POLICY hosted_web_members_self ON hosted_web_members FOR SELECT USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '') AND
  EXISTS (
    SELECT 1 FROM space_members m
    WHERE m."spaceId" = hosted_web_members."spaceId" AND m."userId" = hosted_web_members."userId"
  )
);
CREATE POLICY hosted_web_members_system ON hosted_web_members
  USING (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
