import type { PrismaClient } from "./client.js";

// A single locked account row covers all workers and Spaces. Count quoted maxima,
// including unresolved requests, independently of wallet settlement. Never refund
// an uncertain result or reset the counter when the preference changes.
export async function reservePendingBackup(db: Pick<PrismaClient, "$executeRaw">, userId: string, micros: number) {
  if (!Number.isSafeInteger(micros) || micros <= 0 || micros > 100_000_000) return false;
  return await db.$executeRaw`
    UPDATE "user" SET
      "pendingBackupDay" = (statement_timestamp() AT TIME ZONE 'UTC')::date,
      "pendingBackupMicros" = CASE WHEN "pendingBackupDay" = (statement_timestamp() AT TIME ZONE 'UTC')::date
        THEN "pendingBackupMicros" ELSE 0 END + ${micros}
    WHERE id = ${userId}
      AND ("pendingBackupDay" IS NULL OR "pendingBackupDay" <= (statement_timestamp() AT TIME ZONE 'UTC')::date)
      AND CASE WHEN "pendingBackupDay" = (statement_timestamp() AT TIME ZONE 'UTC')::date
        THEN "pendingBackupMicros" ELSE 0 END + ${micros} <= ("micoDefaults"->>'pendingBackupDailyMicros')::integer
  ` === 1;
}
