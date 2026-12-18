ALTER TABLE "user"
  ADD COLUMN "pendingBackupDay" DATE,
  ADD COLUMN "pendingBackupMicros" INTEGER NOT NULL DEFAULT 0;
