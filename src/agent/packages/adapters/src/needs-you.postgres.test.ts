import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@mycellios/db";
import { asSystem, createDb, createSpaceForMember, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectNeedsYou } from "./needs-you.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };

/**
 * The merged "Needs you" list against real PostgreSQL and its tenant policies: two owners, a second
 * Space, a Space member's turn and conversation, an outside chat, a group chat and archived chats.
 * Only the caller's own items in the request's Space may appear.
 */
describePostgres("merged Needs you list (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: Identity;
  let other: Identity;
  let secondSpace = "";
  const addresses = [`needs-you-a-${randomUUID()}@mycellios.test`, `needs-you-b-${randomUUID()}@mycellios.test`];
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const provision = (address: string) => runAsSystem("needs-you fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    owner = await provision(addresses[0]!);
    other = await provision(addresses[1]!);
    secondSpace = (await runAsSystem("needs-you fixture", () =>
      createSpaceForMember(db.prisma, { currentSpaceId: owner.spaceId, userId: owner.userId, name: "Second" }))).id;
  });

  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: [owner?.spaceId, other?.spaceId, secondSpace].filter(Boolean) } } });
      await system.user.deleteMany({ where: { id: { in: [owner?.userId, other?.userId].filter(Boolean) } } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function thread(who: { userId: string; spaceId: string }, data: Record<string, unknown>) {
    // A side conversation is the full triple taskBotId + taskKey + projectKey (threads_task_project_chk).
    const sideKeys = data.taskBotId ? { taskKey: randomUUID(), projectKey: randomUUID() } : {};
    return system.thread.create({ data: { userId: who.userId, spaceId: who.spaceId, ...sideKeys, ...data } });
  }

  async function run(who: { userId: string; spaceId: string; botId: string }, threadId: string, data: Record<string, unknown>) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, taskId: task.id, trigger: "user", status: "queued", ...data } });
  }

  async function ask(threadId: string, runId: string, seq: number, blocks: unknown[]) {
    await system.message.create({ data: { threadId, runId, seq, role: "bot", blocks: blocks as never } });
  }

  it("lists only the caller's own items in this Space, and keeps paid backups and groups out of view", async () => {
    const side = await thread(owner, { taskBotId: owner.botId, title: "Side" });
    const question = await run(owner, owner.threadId, { status: "waiting_input", updatedAt: ago(60_000) });
    await ask(owner.threadId, question.id, 1, [{ kind: "ask", text: "Which date works?", status: "pending" }]);
    const backup = await run(owner, side.id, { status: "waiting_input" });
    await ask(side.id, backup.id, 1, [{ kind: "ask", status: "pending", text: "Continue with Big Model on OpenRouter for $3?",
      actions: [{ id: "allow-backup", label: "Continue and pay per use" }] }]);
    const failed = await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "failed" });
    const orphan = await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "failed", trigger: "routine", routineId: null });

    // None of these may appear.
    await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "waiting_input", requestedByUserId: other.userId });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, memberUserId: other.userId })).id, { status: "waiting_input" });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, archivedAt: now })).id, { status: "waiting_input" });
    const external = await system.externalConversation.create({ data: { provider: "slack", workspaceId: "w", externalKey: randomUUID(),
      conversationId: "c", spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId } });
    await run(owner, (await thread(owner, { externalConversationId: external.id })).id, { status: "waiting_input" });
    const group = await system.chatGroup.create({ data: { spaceId: owner.spaceId, userId: owner.userId, name: "Group", archivedAt: now } });
    await run(owner, (await thread(owner, { groupId: group.id })).id, { status: "waiting_input" });
    const resolvedThread = await thread(owner, { taskBotId: owner.botId });
    await run(owner, resolvedThread.id, { status: "failed", createdAt: ago(120_000) });
    await run(owner, resolvedThread.id, { status: "completed", createdAt: ago(60_000) });
    await run(other, other.threadId, { status: "waiting_input" });
    const secondBot = await system.bot.create({ data: { userId: owner.userId, spaceId: secondSpace, name: "Elsewhere", color: "ink" } });
    const secondThread = await thread({ userId: owner.userId, spaceId: secondSpace }, { botId: secondBot.id });
    await run({ userId: owner.userId, spaceId: secondSpace, botId: secondBot.id }, secondThread.id, { status: "waiting_input" });

    const scope = { spaceId: owner.spaceId, userId: owner.userId };
    const items = await runAsTenant(scope, () => collectNeedsYou(db.prisma, scope, now));
    expect(Object.fromEntries(items.map((item) => [item.key, [item.kind, item.threadId, item.detail]]))).toEqual({
      [`run:${backup.id}`]: ["approval", side.id, null],
      [`run:${question.id}`]: ["question", null, "Which date works?"],
      [`failed:${failed.id}`]: ["failed_work", failed.threadId, null],
      [`failed:${orphan.id}`]: ["failed_routine", orphan.threadId, null],
    });
    expect(JSON.stringify(items)).not.toMatch(/OpenRouter|Big Model/);

    const otherScope = { spaceId: other.spaceId, userId: other.userId };
    const theirs = await runAsTenant(otherScope, () => collectNeedsYou(db.prisma, otherScope, now));
    expect(theirs.every((item) => item.botId === other.botId)).toBe(true);
  });
});
