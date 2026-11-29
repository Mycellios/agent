-- The `room` capability of hosted webs (specs/hosted-web-platform/spec.md, phase 7). Additive:
-- two new tables the previous release never reads, so it keeps working on the migrated schema.
-- Everything here is ephemeral: messages expire after an hour and presence after a few seconds;
-- the API prunes them on use. Rows are deleted with the app or its Space.
CREATE TABLE hosted_web_room_messages (
  id TEXT PRIMARY KEY,
  "siteId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view', 'interact', 'edit', 'owner')),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hosted_web_room_messages_siteId_spaceId_fkey" FOREIGN KEY ("siteId", "spaceId")
    REFERENCES hosted_webs (id, "spaceId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "hosted_web_room_messages_siteId_createdAt_idx"
  ON hosted_web_room_messages ("siteId", "createdAt");

CREATE TABLE hosted_web_room_presence (
  "siteId" TEXT NOT NULL,
  session TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view', 'interact', 'edit', 'owner')),
  "lastSeenAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("siteId", session),
  CONSTRAINT "hosted_web_room_presence_siteId_spaceId_fkey" FOREIGN KEY ("siteId", "spaceId")
    REFERENCES hosted_webs (id, "spaceId") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "hosted_web_room_presence_siteId_lastSeenAt_idx"
  ON hosted_web_room_presence ("siteId", "lastSeenAt");

-- The API resolves the viewer's role and the revision's grant as system on every call; these
-- policies are the second fence. A row belongs to the app's Space and to an app the current
-- viewer can reach (the same function phase 3 added); public visitors read and appear as
-- presence through the API's explicit system context, never here.
ALTER TABLE hosted_web_room_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted_web_room_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY hosted_web_room_messages_member ON hosted_web_room_messages USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  EXISTS (
    SELECT 1 FROM space_members m
    WHERE m."spaceId" = hosted_web_room_messages."spaceId"
      AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
  ) AND
  hosted_web_docs_reachable("siteId", "spaceId", false)
);
CREATE POLICY hosted_web_room_messages_system ON hosted_web_room_messages
  USING (current_setting('app.rls_bypass', true) = 'on');

ALTER TABLE hosted_web_room_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted_web_room_presence FORCE ROW LEVEL SECURITY;
CREATE POLICY hosted_web_room_presence_member ON hosted_web_room_presence USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  EXISTS (
    SELECT 1 FROM space_members m
    WHERE m."spaceId" = hosted_web_room_presence."spaceId"
      AND m."userId" = NULLIF(current_setting('app.user_id', true), '')
  ) AND
  hosted_web_docs_reachable("siteId", "spaceId", false)
);
CREATE POLICY hosted_web_room_presence_system ON hosted_web_room_presence
  USING (current_setting('app.rls_bypass', true) = 'on');
