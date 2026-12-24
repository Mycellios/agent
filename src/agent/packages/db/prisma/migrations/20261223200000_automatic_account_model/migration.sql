-- mycellios-migration: contract
-- Snapshot before backfilling only the new flag. The previous release reads
-- the unchanged role choices and account defaults, never this new column.
-- Keep the mode outside the strict preferences JSON understood by previous servers.
ALTER TABLE "user" ADD COLUMN "automaticModel" BOOLEAN NOT NULL DEFAULT TRUE;
-- Only pre-existing account choices imply a custom list. Provisioning a first
-- connection later must not change the account's mode.
UPDATE "user" AS u SET "automaticModel" = FALSE
WHERE EXISTS (SELECT 1 FROM "user_model_role_choices" AS r
              WHERE r."userId" = u.id AND r.role = 'main');
