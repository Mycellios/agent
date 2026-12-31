import { createHash, randomUUID } from "node:crypto";
import { asSystem, createDb, runAsTenant } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { messageBot } from "./bot-messages.js";
import { followUpContext, reconcilePeerDelivery } from "./follow-ups.js";
import type { State } from "./follow-up-policy.js";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("Private inter-Mico follow-ups", () => {
  it("requires an authenticated, unambiguous result and replays it without touching paused reviews", async () => {
    const db = createDb(url!, { encryptContent: true });
    const system = asSystem(db.prisma);
    const owner = { userId: randomUUID(), spaceId: randomUUID() };
    const { userId, spaceId } = owner;
    const sender = { id: randomUUID(), name: "Sender" };
    const peer = { id: randomUUID(), name: "Peer" };
    const threadId = randomUUID();
    const scope = { ...owner, botId: sender.id, threadId };
    const now = new Date();
    const deps = {
      prisma: db.prisma, events: { notify: vi.fn(async () => {}) }, jobs: { enqueue: vi.fn(async () => {}) },
    } as unknown as Parameters<typeof messageBot>[0];
    try {
      await system.user.create({
        data: { id: userId, name: "Example", email: userId + "@example.invalid", timezone: "UTC" },
      });
      await system.organization.create({
        data: { id: spaceId, name: "Test", slug: spaceId, createdAt: now,
          spaces: { create: { id: spaceId, name: "Test" } } },
      });
      await system.member.create({
        data: { id: randomUUID(), userId, organizationId: spaceId, role: "owner", createdAt: now },
      });
      await system.spaceMember.create({
        data: { id: randomUUID(), ...owner, organizationId: spaceId, role: "owner", createdAt: now },
      });
      for (const bot of [sender, peer]) {
        await system.bot.create({ data: { ...bot, ...owner, color: "ink" } });
        await system.thread.create({
          data: { ...owner, botId: bot.id, ...(bot === sender ? { id: threadId, nextMessageSeq: 2 } : {}) },
        });
      }
      const text = "Tengo que enviar la propuesta";
      const source = await system.message.create({
        data: { threadId, role: "user", seq: 0, blocks: [{ kind: "text", text }] },
      });
      const completion = "Ya envié la propuesta.";
      await system.message.create({
        data: { threadId, role: "user", seq: 1, blocks: [{
          kind: "bot_message_received", fromBotId: peer.id, fromBotName: peer.name,
          text: completion, intent: "result", hop: 1,
        }] },
      });
      const item = {
        id: "first", topic: "goal" as const, source: source.id, at: source.createdAt.toISOString(),
        title: "Propuesta", due: null, notified: false,
        evidenceHash: createHash("sha256").update(text).digest("hex"),
      };
      const state: State = { contextStart: 0, items: [item], lastAlert: null };
      const id = randomUUID();
      await system.localMemoryReview.create({
        data: { ...scope, id, generation: -1, lastSeq: 0, status: "completed",
          connectionDigest: "local-rules", idempotencyKey: randomUUID(), result: state },
      });
      const read = async () => (await system.localMemoryReview.findUniqueOrThrow({ where: { id } })).result;
      const reconcile = () => runAsTenant(owner, () => reconcilePeerDelivery(db.prisma, threadId));
      await reconcile();
      expect(await read()).toEqual(state);
      const task = await system.task.create({ data: { ...scope, prompt: "request", status: "running" } });
      const run = await system.run.create({
        data: { ...scope, taskId: task.id, status: "running", trigger: "user",
          sourceMessageId: source.id, requestedByUserId: userId },
      });
      const sent = await runAsTenant(owner, () => messageBot(deps, run, sender, {
        bot_id: peer.id, message: "Envía la propuesta", intent: "request",
      }));
      expect(sent.ok).toBe(true);
      const recipient = await system.run.findFirstOrThrow({ where: { ...owner, botId: peer.id } });
      await system.run.update({ where: { id: recipient.id }, data: { status: "running" } });
      const reply = (intent: "result" | "status") => runAsTenant(owner, () =>
        messageBot(deps, recipient, peer, { bot_id: sender.id, message: completion, intent }));
      expect((await reply("status")).ok).toBe(true);
      await reconcile();
      expect(await read()).toEqual(state);
      expect((await reply("result")).ok).toBe(true);
      const where = { runId: recipient.id };
      const receipt = await system.botMessageRecipient.findUniqueOrThrow({ where });
      const answer = await system.message.findUniqueOrThrow({ where: { id: receipt.answerMessageId! } });
      for (const text of ["Hecho", "No envié la propuesta", "Envié la propuesta nueva", "Cancelé la propuesta"]) {
        await system.message.update({
          where: { id: answer.id },
          data: { blocks: [{ kind: "bot_message_received", fromBotId: peer.id, fromBotName: peer.name,
            intent: "result", text, hop: 2 }] },
        });
        await reconcile();
        expect(await read()).toEqual(state);
      }
      await system.message.update({ where: { id: answer.id }, data: { blocks: answer.blocks! } });
      for (const data of [{ userId: randomUUID() }, { spaceId: randomUUID() }, { state: "failed" }]) {
        await system.botMessageRecipient.update({ where, data });
        await reconcile();
        expect(await read()).toEqual(state);
        await system.botMessageRecipient.update({ where, data: { ...owner, state: "replied" } });
      }
      for (const status of ["failed", "cancelled"] as const) {
        await system.run.update({ where: { id: recipient.id }, data: { status } });
        await reconcile();
        expect(await read()).toEqual(state);
      }
      await system.run.update({ where: { id: recipient.id }, data: { status: "running" } });
      vi.stubEnv("MYCELLIOS_FOLLOW_UPS", "false");
      await reconcile();
      expect(await read()).toEqual(state);
      vi.unstubAllEnvs();
      for (const items of [[item, { ...item, id: "second" }], [{ ...item, evidenceHash: "edited" }]]) {
        await system.localMemoryReview.update({ where: { id }, data: { result: { ...state, items } } });
        await reconcile();
        expect(await read()).toEqual({ ...state, items });
      }
      await system.localMemoryReview.update({ where: { id }, data: { result: state } });
      // Even before the wake succeeds, a stale snapshot cannot prompt a reminder.
      expect(await runAsTenant(owner, () => followUpContext(db.prisma, threadId, false))).toBe("");
      await reconcile();
      await reconcile();
      expect(await read()).toMatchObject({ ...state, items: [], changes: [{kind:"completed",previous:item}] });
      // A paraphrased result closes the same plan, once, also on replay.
      await system.message.update({
        where: { id: answer.id },
        data: { blocks: [{ kind: "bot_message_received", fromBotId: peer.id, fromBotName: peer.name,
          intent: "result", text: "La propuesta ya quedó mandada.", hop: 2 }] },
      });
      await system.localMemoryReview.update({ where: { id }, data: { result: state } });
      await reconcile();
      await reconcile();
      expect(await read()).toMatchObject({ ...state, items: [], changes: [{kind:"completed",previous:item}] });
    } finally {
      vi.unstubAllEnvs();
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});
