-- Delegated work still queued 10 minutes after it could start (specs/mico-progress/spec.md): when
-- its one owner notice and parent wake were claimed. Additive: the column is nullable and the
-- previous release never reads it.
ALTER TABLE "tasks" ADD COLUMN "notStartedNoticeAt" TIMESTAMP(3);
