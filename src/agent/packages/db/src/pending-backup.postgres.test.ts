import { expect, it } from "vitest";
import { createDb } from "./client.js";
import { reservePendingBackup } from "./pending-backup.js";

it.skipIf(!process.env.VERIFY_DATABASE || !process.env.DATABASE_URL)(
  "shares one UTC day across 50 simultaneous Micos and keeps reservations after changing the limit", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const id = crypto.randomUUID();
    try {
      await prisma.user.create({ data: { id, name: "Backup", email: id + "@example.invalid",
        micoDefaults: { pendingBackupDailyMicros: 500000 } } });
      const reserve = () => reservePendingBackup(prisma, id, 50000);
      const results = await Promise.all(Array.from({ length: 50 }, reserve));
      expect(results.filter(Boolean)).toHaveLength(10);
      await prisma.user.update({ where: { id }, data: { micoDefaults: { pendingBackupDailyMicros: 525000 } } });
      expect(await reserve()).toBe(false);
      await prisma.$executeRaw`UPDATE "user" SET "pendingBackupDay" = "pendingBackupDay" - 1 WHERE id = ${id}`;
      expect(await reserve()).toBe(true);
      await prisma.user.update({ where: { id }, data: { micoDefaults: {} } });
      expect(await reserve()).toBe(false);
    } finally {
      await prisma.user.deleteMany({ where: { id } });
      await prisma.$disconnect();
      await pool.end();
    }
  },
);
