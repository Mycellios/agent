-- Each viewer's daily Credit allowance for a hosted app's `model` capability
-- (specs/hosted-web-platform/spec.md, phase 6), like mico_shares."dailyAllowanceMicros".
-- Additive with a default: the previous release never reads it.
ALTER TABLE hosted_webs ADD COLUMN "modelDailyAllowanceMicros" BIGINT NOT NULL DEFAULT 1000000;
