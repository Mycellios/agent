-- Previous releases read strict preferences JSON. Keep both choices out of it.
ALTER TABLE "user" ADD COLUMN "autoContinue" BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE "bots" ADD COLUMN "autoContinue" BOOLEAN;
