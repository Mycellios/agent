-- The `db` capability of hosted webs (specs/hosted-web-platform/spec.md, phase 3). Additive: one
-- new table that the previous release never reads, so it keeps working on the migrated schema.
-- Shared documents (personUserId NULL) belong to an app and its Space; private documents under
-- people/{self} belong to one member of that Space. value is Space-encrypted, bound to the app.
-- Deleting the app, its Space or (for private rows) the person's membership deletes the rows.
CREATE TABLE hosted_web_docs (
  id TEXT PRIMARY KEY,
  "siteId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  preview BOOLEAN NOT NULL,
  "personUserId" TEXT,
  path TEXT NOT NULL CHECK (char_length(path) BETWEEN 1 AND 400),
  collection TEXT NOT NULL CHECK (char_length(collection) BETWEEN 1 AND 400),
  "docId" TEXT NOT NULL CHECK ("docId" ~ '^[A-Za-z0-9_-]{1,100}$|^\{self\}$'),
  "authorUserId" TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  value JSONB NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 0 AND 1048576),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hosted_web_docs_siteId_spaceId_fkey" FOREIGN KEY ("siteId", "spaceId")
    REFERENCES hosted_webs (id, "spaceId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "hosted_web_docs_spaceId_personUserId_fkey" FOREIGN KEY ("spaceId", "personUserId")
    REFERENCES space_members ("spaceId", "userId") ON DELETE CASCADE ON UPDATE NO ACTION,
  -- Private documents live only under people/{self}; shared ones never do.
  CONSTRAINT hosted_web_docs_personal_path CHECK (
    ("personUserId" IS NULL) = (path NOT LIKE 'people/%')
  )
);
CREATE UNIQUE INDEX hosted_web_docs_path_key
  ON hosted_web_docs ("siteId", preview, COALESCE("personUserId", ''), path);
CREATE INDEX "hosted_web_docs_siteId_preview_collection_idx"
  ON hosted_web_docs ("siteId", preview, collection);
CREATE INDEX "hosted_web_docs_spaceId_personUserId_idx" ON hosted_web_docs ("spaceId", "personUserId");

-- The API resolves the viewer's role and the app's rules as system on every call; the policies
-- below are the second fence. Everyone must be in the row's Space now; a private row is only its
-- person's. Public visitors from other Spaces read through the API as system, never here.
-- hosted_webs and hosted_web_members are owner/self-only under RLS, so a policy subquery would hide
-- the app from the people it is shared with. This function reads them in system context and answers
-- only for the current app.user_id: the owner, or for previews an editor, or for the published
-- namespace anyone the app is open to (Space, public, listed). The API applies the full rule.
CREATE FUNCTION hosted_web_docs_reachable(site_id TEXT, space_id TEXT, is_preview BOOLEAN)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public SET app.rls_bypass = 'on' AS $$
  SELECT EXISTS (
    SELECT 1 FROM hosted_webs w
    WHERE w.id = site_id AND w."spaceId" = space_id AND (
      w."userId" = NULLIF(current_setting('app.user_id', true), '') OR
      (is_preview AND (
        (w.visibility = 'space' AND w."spaceRole" = 'edit') OR
        EXISTS (
          SELECT 1 FROM hosted_web_members p
          WHERE p."siteId" = w.id AND p."spaceId" = w."spaceId" AND p.role = 'edit'
            AND p."userId" = NULLIF(current_setting('app.user_id', true), '')
        )
      )) OR
      (NOT is_preview AND (
        w.visibility IN ('space', 'public') OR w."publishedRevisionId" IS NOT NULL OR
        EXISTS (
          SELECT 1 FROM hosted_web_members p
          WHERE p."siteId" = w.id AND p."spaceId" = w."spaceId"
            AND p."userId" = NULLIF(current_setting('app.user_id', true), '')
        )
      ))
    )
  )
$$;

ALTER TABLE hosted_web_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted_web_docs FORCE ROW LEVEL SECURITY;
CREATE POLICY hosted_web_docs_member ON hosted_web_docs USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  EXISTS (
    SELECT 1 FROM space_members m
    WHERE m."spaceId" = hosted_web_docs."spaceId"
      AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
  ) AND
  CASE WHEN "personUserId" IS NOT NULL
    THEN "personUserId" = NULLIF(current_setting('app.user_id', true), '')
    ELSE hosted_web_docs_reachable("siteId", "spaceId", preview)
  END
);
CREATE POLICY hosted_web_docs_system ON hosted_web_docs
  USING (current_setting('app.rls_bypass', true) = 'on');
