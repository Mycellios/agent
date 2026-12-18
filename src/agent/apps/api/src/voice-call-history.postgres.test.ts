import { DEFAULT_MEMORY_REVIEW_POLICY, type Actor } from "@mycellios/contracts";
import { createDb, createRepos, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { saveCallHistory } from "./voice-call-history.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("Qwen call history (PostgreSQL)", () => {
  it("isolates calls, links each recap and respects the owner's memory settings", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    try {
      const identity = await runAsSystem("test fixture", () => provisionMessagingIdentity(
        prisma, { provider: "sendblue", address: `voice-fixture-${crypto.randomUUID()}` },
        { signupsEnabled: undefined, signupAllowlist: undefined },
      ));
      const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
      const bot = await runAsTenant(actor, () => createRepos(prisma).createBot(actor, {
        title: "", description: "", instructions: "", notifyOnFinish: true, name: "Voice",
      }));
      const notify = vi.fn(async () => {});
      const enqueue = vi.fn(async () => {});
      const deps = { prisma, events: { notify } as never, jobs: { enqueue } as never };
      const lines = [
        { role: "user", text: "¿Qué toca hoy?" }, { role: "bot", text: "El informe" },
        { role: "user", text: "¿Para quién?" }, { role: "bot", text: "Para Laura" },
        { role: "user", text: "Lo haré mañana" },
      ] as const;
      await saveCallHistory(deps, actor, bot.id, [], true);
      await saveCallHistory(deps, { ...actor, userId: crypto.randomUUID() }, bot.id, [...lines], true);
      await saveCallHistory(deps, { ...actor, spaceId: crypto.randomUUID() }, bot.id, [...lines], true);
      expect(notify).not.toHaveBeenCalled();
      await saveCallHistory(deps, actor, bot.id, [...lines], true);
      expect(enqueue).toHaveBeenCalledTimes(1);
      await runAsTenant(actor, () => prisma.user.update({ where: { id: actor.userId }, data: {
        micoDefaults: { memoryReview: { ...DEFAULT_MEMORY_REVIEW_POLICY, enabled: false } },
      } }));
      await saveCallHistory(deps, actor, bot.id, [...lines], false);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledTimes(2);
      await runAsTenant(actor, async () => {
        const main = await prisma.thread.findUniqueOrThrow({ where: { botId: bot.id } });
        const calls = await prisma.thread.findMany({ where: { taskBotId: bot.id } });
        expect(calls).toHaveLength(2);
        const messages = (threadId: string) => prisma.message.findMany({ where: { threadId }, orderBy: { seq: "asc" } });
        const recaps = await messages(main.id);
        expect(recaps).toHaveLength(2);
        for (const call of calls) {
          expect(call).toMatchObject({ userId: actor.userId, spaceId: actor.spaceId, groupId: null, memberUserId: null });
          expect(await messages(call.id)).toMatchObject(lines.map(({ role, text }) => ({ role, blocks: [{ kind: "text", text }] })));
          expect(recaps).toContainEqual(expect.objectContaining({ role: "bot", blocks: [
            { kind: "text", text: expect.stringContaining("Lo haré mañana") },
            { kind: "thread_link", botId: bot.id, threadId: call.id, title: call.title },
          ] }));
          expect(await prisma.run.count({ where: { threadId: call.id } })).toBe(0);
        }
      });
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  }, 30_000);
});
