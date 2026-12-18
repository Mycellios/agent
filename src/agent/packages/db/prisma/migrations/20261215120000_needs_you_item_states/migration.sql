-- specs/proactive-micos, phase 3: what the person told the merged "Needs you" list about one item
-- (done, raise anyway, Useful / Not useful). Additive only: one new table, its indexes and its
-- tenant policies. The release before this one never reads it. Holds no item content.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE "needs_you_item_states" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "itemKey" TEXT NOT NULL,
  "itemSince" TIMESTAMP(3) NOT NULL,
  "itemCount" INTEGER NOT NULL DEFAULT 1,
  "kind" TEXT NOT NULL,
  "state" TEXT,
  "stateAt" TIMESTAMP(3),
  "feedback" TEXT,
  "feedbackAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "needs_you_item_states_values_check" CHECK (
    char_length("itemKey") BETWEEN 1 AND 200 AND
    "kind" ~ '^[a-z_]{1,32}$' AND
    "itemCount" >= 1 AND
    ("state" IS NULL OR "state" IN ('done', 'raised')) AND
    ("feedback" IS NULL OR "feedback" IN ('useful', 'not_useful')) AND
    (("state" IS NULL) = ("stateAt" IS NULL)) AND
    (("feedback" IS NULL) = ("feedbackAt" IS NULL))
  )
);
CREATE UNIQUE INDEX "needs_you_item_states_spaceId_userId_itemKey_itemSince_key"
  ON "needs_you_item_states" ("spaceId", "userId", "itemKey", "itemSince");
CREATE INDEX "needs_you_item_states_spaceId_userId_updatedAt_idx"
  ON "needs_you_item_states" ("spaceId", "userId", "updatedAt");
CREATE INDEX "needs_you_item_states_botId_idx" ON "needs_you_item_states" ("botId");

ALTER TABLE "needs_you_item_states" ENABLE ROW LEVEL SECURITY;
CREATE POLICY needs_you_item_states_tenant ON "needs_you_item_states" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), '')
);
CREATE POLICY needs_you_item_states_system ON "needs_you_item_states"
  USING (current_setting('app.rls_bypass', true) = 'on');

COMMIT;
