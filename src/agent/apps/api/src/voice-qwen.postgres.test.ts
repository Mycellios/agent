import { expect, it } from "vitest";
import { createDb, creditAccount, reconcileCreditPurchase, runAsSystem } from "@mycellios/db";
import { QWEN_LIVE_MODEL } from "@mycellios/adapters";
import { reserveRealtimeCall } from "./voice-realtime-credits.js";
import { settleQwenCall } from "./voice-qwen.js";

it.skipIf(!process.env.VERIFY_DATABASE || !process.env.DATABASE_URL)(
  "returns unused voice Credits and charges the final provider report exactly once",
  async () => {
    const db = createDb(process.env.DATABASE_URL!);
    const { prisma } = db;
    const organizationId = crypto.randomUUID();
    const actor = { userId: organizationId, spaceId: organizationId };
    try {
      await runAsSystem("voice billing fixture", async () => {
        await prisma.organization.create({ data: { id: organizationId, name: "Voice", slug: organizationId, createdAt: new Date() } });
        await creditAccount(prisma, organizationId);
        await prisma.modelCreditAccount.update({ where: { organizationId }, data: { mode: "credits" } });
        await reconcileCreditPurchase(prisma, organizationId, { id: organizationId, amountCents: 20 });
        const balance = async () => (await creditAccount(prisma, organizationId)).balanceMicros;
        const reserve = () => reserveRealtimeCall(db, actor, {
          holdUsd: 0.1, model: QWEN_LIVE_MODEL, provider: "openrouter-realtime",
        }, { organizationId });
        const hold = await reserve();
        expect(await balance()).toBe(100_000n);
        const settle = () => settleQwenCall(db, actor, "bot", hold, 0.1, 0.00055517, 2, "session");
        await settle();
        await settle();
        expect(await balance()).toBe(199_444n);
        const receipt = await prisma.usageRecord.findUniqueOrThrow({ where: { callId: hold.callId } });
        expect(receipt).toMatchObject({ costUsd: 0.00055517, provider: "openrouter-realtime", ...actor });
        await settleQwenCall(db, actor, "bot", await reserve(), 0.1, 0, 0);
        expect(await balance()).toBe(199_444n);
        await settleQwenCall(db, actor, "bot", await reserve(), 0.1, 0.11, 4);
        expect(await balance()).toBe(99_444n);
        await expect(reserve()).rejects.toThrow();
        await prisma.usageRecord.deleteMany({ where: { userId: organizationId } });
        await prisma.organization.delete({ where: { id: organizationId } });
      });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  },
);
