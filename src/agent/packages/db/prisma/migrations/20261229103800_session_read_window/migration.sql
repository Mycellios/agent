-- Older Agent revisions continue using count and lastRequest on the same row.
ALTER TABLE "rateLimit" ADD COLUMN "sessionHits" BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[];
