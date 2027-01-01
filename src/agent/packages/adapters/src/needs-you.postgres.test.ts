import { randomBytes, randomUUID } from "node:crypto";
import { PROACTIVE_LOOK_SOURCE, ROUTINE_TEST_NONCE_PREFIX } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import {
  asSystem,
  createDb,
  createSpaceForMember,
  LocalKeyProvider,
  masterKeysFromEnv,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentLook, lookReceipt } from "./look-attention.js";
import { collectNeedsYou, NEEDS_YOU_LOOK_LIMIT, NEEDS_YOU_WAITING_LIMIT } from "./needs-you.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
type Who = { userId: string; spaceId: string; botId: string };

/**
 * The merged "Needs you" list against real PostgreSQL and its tenant policies: two owners, a second
 * Space, a Space member's turn and conversation, an outside chat, a group chat, archived chats and
 * chats being deleted, proactive looks, forgotten items, and every bound at or past its row count.
 * Only the caller's own items in the request's Space may appear.
 */
describePostgres("merged Needs you list (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];
  const spaces: string[] = [];
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  async function provision(): Promise<Identity> {
    const address = `needs-you-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("needs-you fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    spaces.push(identity.spaceId);
    return identity;
  }

  const list = (who: { userId: string; spaceId: string }, prisma: PrismaClient = db.prisma) => {
    const scope = { spaceId: who.spaceId, userId: who.userId };
    return runAsTenant(scope, () => collectNeedsYou(prisma, scope, now));
  };

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: identities.map((identity) => identity.userId) } } });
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

  async function run(who: Who, threadId: string, data: Record<string, unknown>) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, taskId: task.id, trigger: "user", status: "queued", ...data } });
  }

  /** Many runs at once, each with its own task; ids are generated so their order is known. */
  async function runs(who: Who, threadId: string, rows: Array<Record<string, unknown>>) {
    const ids = rows.map(() => randomUUID());
    await system.task.createMany({ data: ids.map((id) => ({ id: `task-${id}`, userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, prompt: "fixture", status: "queued" })) });
    await system.run.createMany({ data: rows.map((data, index) => ({ id: ids[index]!, userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId,
      taskId: `task-${ids[index]}`, trigger: "user", status: "queued", ...data })) });
    return ids;
  }

  async function ask(threadId: string, runId: string, seq: number, blocks: unknown[]) {
    await system.message.create({ data: { threadId, runId, seq, role: "bot", blocks: blocks as never } });
  }

  const backupCard = [{ kind: "ask", status: "pending", text: "Continue with Big Model on OpenRouter for $3?",
    actions: [{ id: "allow-backup", label: "Continue and pay per use" }] }];

  it("lists only the caller's own items in this Space, and each owner gets exactly their own", async () => {
    const owner = await provision();
    const other = await provision();
    const secondSpace = (await runAsSystem("needs-you fixture", () =>
      createSpaceForMember(db.prisma, { currentSpaceId: owner.spaceId, userId: owner.userId, name: "Second" }))).id;
    spaces.push(secondSpace);

    const side = await thread(owner, { taskBotId: owner.botId, title: "Side" });
    const question = await run(owner, owner.threadId, { status: "waiting_input", updatedAt: ago(MINUTE) });
    await ask(owner.threadId, question.id, 1, [{ kind: "ask", text: "Which date works?", status: "pending" }]);
    const backup = await run(owner, side.id, { status: "waiting_input" });
    await ask(side.id, backup.id, 1, backupCard);
    const leadflow = await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "waiting_input", checkpoint: "leadflow-wait:m1" });
    await ask(leadflow.threadId, leadflow.id, 1, [{ kind: "ask", status: "pending", text: "Leadflow · LinkedIn\nHola Ana, ¿hablamos el jueves?",
      actions: [{ id: "auto", label: "Continuar con Ana" }, { id: "manual", label: "Responder yo" }, { id: "paused", label: "Pausar automatización" }] }]);
    const takeover = await run(owner, owner.threadId, { status: "waiting_takeover" });
    const failed = await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "failed" });
    const orphan = await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "failed", trigger: "routine", routineId: null });

    // None of these may appear in the owner's list.
    await run(owner, (await thread(owner, { taskBotId: owner.botId })).id, { status: "waiting_input", requestedByUserId: other.userId });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, memberUserId: other.userId })).id, { status: "waiting_input" });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, archivedAt: now })).id, { status: "waiting_input" });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, deleteAfter: new Date(now.getTime() + HOUR) })).id, { status: "failed" });
    await run(owner, (await thread(owner, { taskBotId: owner.botId, deleteAfter: new Date(now.getTime() + HOUR) })).id, { status: "waiting_input" });
    const external = await system.externalConversation.create({ data: { provider: "slack", workspaceId: "w", externalKey: randomUUID(),
      conversationId: "c", spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId } });
    await run(owner, (await thread(owner, { externalConversationId: external.id })).id, { status: "waiting_input" });
    const group = await system.chatGroup.create({ data: { spaceId: owner.spaceId, userId: owner.userId, name: "Group", archivedAt: now } });
    await run(owner, (await thread(owner, { groupId: group.id })).id, { status: "waiting_input" });
    const resolvedThread = await thread(owner, { taskBotId: owner.botId });
    await run(owner, resolvedThread.id, { status: "failed", createdAt: ago(2 * MINUTE) });
    await run(owner, resolvedThread.id, { status: "completed", createdAt: ago(MINUTE) });
    const archivedBot = await system.bot.create({ data: { userId: owner.userId, spaceId: owner.spaceId, name: "Retired", color: "ink", archivedAt: now } });
    const archivedThread = await thread(owner, { botId: archivedBot.id });
    await run({ ...owner, botId: archivedBot.id }, archivedThread.id, { status: "failed" });
    const secondBot = await system.bot.create({ data: { userId: owner.userId, spaceId: secondSpace, name: "Elsewhere", color: "ink" } });
    const secondThread = await thread({ userId: owner.userId, spaceId: secondSpace }, { botId: secondBot.id });
    const elsewhere = { userId: owner.userId, spaceId: secondSpace, botId: secondBot.id };
    const elsewhereWait = await run(elsewhere, secondThread.id, { status: "waiting_input" });
    const elsewhereFailed = await run(elsewhere, (await thread(elsewhere, { taskBotId: secondBot.id })).id, { status: "failed" });

    // The other owner's own items.
    const theirQuestion = await run(other, other.threadId, { status: "waiting_input" });
    await ask(other.threadId, theirQuestion.id, 1, [{ kind: "ask", text: "Ship on Friday?", status: "pending" }]);
    const theirFailed = await run(other, (await thread(other, { taskBotId: other.botId })).id, { status: "failed" });

    const mine = await list(owner);
    expect(mine.truncated).toBe(false);
    expect(Object.fromEntries(mine.items.map((item) => [item.key, [item.kind, item.threadId, item.detail]]))).toEqual({
      [`run:${backup.id}`]: ["approval", side.id, null],
      [`run:${question.id}`]: ["question", null, "Which date works?"],
      [`run:${leadflow.id}`]: ["question", leadflow.threadId, null],
      [`run:${takeover.id}`]: ["takeover", null, null],
      [`failed:${failed.id}`]: ["failed_work", failed.threadId, null],
      [`failed:${orphan.id}`]: ["failed_routine", orphan.threadId, null],
    });
    expect(JSON.stringify(mine)).not.toMatch(/OpenRouter|Big Model|LinkedIn|jueves/);

    const theirs = await list(other);
    expect(theirs.items.map((item) => [item.key, item.botId, item.detail])).toEqual([
      [`run:${theirQuestion.id}`, other.botId, "Ship on Friday?"],
      [`failed:${theirFailed.id}`, other.botId, null],
    ]);

    const second = await list({ userId: owner.userId, spaceId: secondSpace });
    expect(second.items.map((item) => item.key).sort()).toEqual([`failed:${elsewhereFailed.id}`, `run:${elsewhereWait.id}`].sort());
  });

  it("deduplicates sealed look receipts under the owner's tenant policy", async () => {
    const me = await provision();
    const { spaceId, botId, threadId, userId } = me;
    const routine = await system.routine.create({ data: {
      spaceId, botId, userId, threadId, active: true, name: "Check", prompt: "look", crons: [], createdByTokenName: PROACTIVE_LOOK_SOURCE,
    } });
    const sealed = createDb(url!, { encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: `look-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]) });
    try {
      const result = await run(me, threadId, { status: "completed", trigger: "routine", routineId: routine.id });
      const check = (urgent: boolean) => runAsTenant({spaceId,userId}, () => sealed.prisma.$transaction(tx =>
        currentLook(tx, {...me, id:result.id, routineId:routine.id}, lookReceipt("New invitation", urgent, "gmail"))));
      expect(await check(false)).toBe(true);
      await asSystem(sealed.prisma).event.create({data:{spaceId,botId,threadId,runId:result.id,seq:201,
        type:"run.completed",payload:lookReceipt("New invitation",false,"gmail")}});
      expect(await check(false)).toBe(false);
      expect(await check(true)).toBe(true);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });

  it.each([["gmail", "calendar"], ["outlook_mail", "outlook_calendar"]])(
    "keeps urgent %s and later %s looks separately with only routing metadata", async (urgent, today) => {
    const me = await provision();
    const { spaceId, botId, threadId, userId } = me;
    const routine = await system.routine.create({ data: {
      spaceId, botId, userId, name: "Check", prompt: "look", crons: [], createdByTokenName: PROACTIVE_LOOK_SOURCE,
    } });
    for (const [seq, notice] of ["look:now:" + urgent, "look:today:" + today].entries()) {
      const result = await run(me, threadId, { status: "completed", trigger: "routine", routineId: routine.id,
        createdAt: ago((3 - seq) * HOUR), updatedAt: ago((3 - seq) * HOUR) });
      await system.event.create({ data: { spaceId, botId, threadId, seq: 200 + seq, runId: result.id,
        type: "run.completed", payload: { notice, lookFingerprint: "private" } } });
    }
    const { items } = await list(me);
    expect(items.map(row => [row.level, row.source, row.detail])).toEqual([["now", urgent, null], ["today", today, null]]);
    expect(JSON.stringify(items)).not.toContain("private");
  });

  it("lists unanswered proactive looks and forgotten items, and nothing a person already handled", async () => {
    const me = await provision();
    const leo = { ...me, botId: (await system.bot.create({ data: { userId: me.userId, spaceId: me.spaceId, name: "Leo", color: "blue" } })).id };
    const leoMain = await thread(me, { botId: leo.botId });
    const routine = async (who: Who, source: string | null) => (await system.routine.create({ data: {
      spaceId: who.spaceId, botId: who.botId, userId: who.userId, name: "Look", prompt: "look", crons: [], createdByTokenName: source,
    } })).id;
    const myLook = await routine(me, PROACTIVE_LOOK_SOURCE);
    const raised = await run(me, me.threadId, { status: "completed", trigger: "routine", routineId: myLook, createdAt: ago(3 * HOUR), updatedAt: ago(3 * HOUR) });
    // A newer "Run now" of the same look and a quiet look do not replace it; a plain routine is no look.
    await run(me, me.threadId, { status: "completed", trigger: "routine", routineId: myLook, createdAt: ago(2 * HOUR), clientNonce: `${ROUTINE_TEST_NONCE_PREFIX}x` });
    await run(me, me.threadId, { status: "completed", trigger: "routine", routineId: myLook, createdAt: ago(HOUR), quiet: true });
    await run(me, me.threadId, { status: "completed", trigger: "routine", routineId: await routine(me, null), createdAt: ago(30 * MINUTE) });
    // Leo's look was answered: the person started a turn in that chat after it.
    const leoLook = await routine(leo, PROACTIVE_LOOK_SOURCE);
    await run(leo, leoMain.id, { status: "completed", trigger: "routine", routineId: leoLook, createdAt: ago(3 * HOUR) });
    await run(leo, leoMain.id, { status: "completed", trigger: "user", createdAt: ago(HOUR) });

    const stale = ago(30 * HOUR);
    await system.scratchpadItem.createMany({ data: [
      { spaceId: me.spaceId, botId: me.botId, userId: me.userId, title: "Send the invoice", status: "open", updatedAt: ago(50 * HOUR) },
      { spaceId: me.spaceId, botId: me.botId, userId: me.userId, title: "Renew domain", status: "parked", updatedAt: stale },
      { spaceId: me.spaceId, botId: me.botId, userId: me.userId, title: "Done already", status: "done", updatedAt: ago(90 * HOUR) },
      { spaceId: me.spaceId, botId: me.botId, userId: me.userId, title: "Touched today", status: "open", updatedAt: ago(HOUR) },
    ] });

    const { items, truncated } = await list(me);
    expect(truncated).toBe(false);
    expect(items.map((item) => [item.key, item.kind, item.level, item.count, item.detail])).toEqual([
      [`look:${raised.id}`, "raised_look", "today", 1, null],
      [expect.stringMatching(new RegExp(`^forgotten:${me.botId}\\.[0-9a-f]{16}$`)), "forgotten", "today", 2, "Send the invoice"],
    ]);
  });

  it("keeps every bound honest: approvals before old questions, the 201st Mico, one title per Mico, and a flag when cut", async () => {
    const me = await provision();
    // 1. Fifty old questions (the previous bound) and one newer approval: the approval is listed.
    await runs(me, me.threadId, Array.from({ length: 50 }, (_, index) => ({ status: "waiting_input", updatedAt: ago((100 - index) * HOUR) })));
    const approval = await run(me, me.threadId, { status: "waiting_input", updatedAt: ago(MINUTE) });
    await ask(me.threadId, approval.id, 1, backupCard);
    const first = await list(me);
    expect(first.truncated).toBe(false);
    expect(first.items).toHaveLength(51);
    expect(first.items[0]).toMatchObject({ key: `run:${approval.id}`, kind: "approval" });

    // 2. Two hundred Micos made before the one that needs the person: it is still listed.
    const bots = Array.from({ length: 201 }, (_, index) => ({ id: `bot-${randomUUID()}`, userId: me.userId, spaceId: me.spaceId,
      name: `Mico ${index}`, color: "green", createdAt: new Date(now.getTime() - (300 - index) * MINUTE) }));
    await system.bot.createMany({ data: bots });
    const last = bots.at(-1)!;
    const lastWho = { ...me, botId: last.id };
    const lastFailed = await run(lastWho, (await thread(me, { taskBotId: last.id })).id, { status: "failed" });

    // 7. Two hundred and one forgotten items share one Mico's oldest time; another Mico keeps its title.
    const tied = ago(40 * HOUR);
    await system.scratchpadItem.createMany({ data: Array.from({ length: 201 }, (_, index) => ({
      id: `item-${String(index).padStart(4, "0")}-${randomUUID()}`, spaceId: me.spaceId, botId: bots[0]!.id, userId: me.userId,
      title: `Tied ${index}`, status: "open", updatedAt: tied })) });
    await system.scratchpadItem.create({ data: { spaceId: me.spaceId, botId: bots[1]!.id, userId: me.userId, title: "Only one", status: "open", updatedAt: ago(30 * HOUR) } });

    const second = await list(me);
    expect(second.truncated).toBe(false);
    // A forgotten key ends in its set's fingerprint; look it up by the part before it.
    const byKey = Object.fromEntries(second.items.map((item) => [item.key.replace(/\.[0-9a-f]{16}$/, ""), item]));
    expect(byKey[`failed:${lastFailed.id}`]).toMatchObject({ kind: "failed_work", botName: "Mico 200" });
    expect(byKey[`forgotten:${bots[0]!.id}`]).toMatchObject({ count: 201, detail: "Tied 0" });
    expect(byKey[`forgotten:${bots[1]!.id}`]).toMatchObject({ count: 1, detail: "Only one" });

    // Past the bound of waiting answers, the list says it is incomplete.
    await runs(me, me.threadId, Array.from({ length: NEEDS_YOU_WAITING_LIMIT - 50 }, (_, index) => ({ status: "waiting_input", updatedAt: ago((90 - index / 10) * HOUR) })));
    const third = await list(me);
    expect(third.truncated).toBe(true);
    expect(third.items.filter((item) => item.kind === "question" || item.kind === "approval")).toHaveLength(NEEDS_YOU_WAITING_LIMIT);
  });

  it("never lets one Mico's failed deliveries hide another Mico that stopped", async () => {
    const me = await provision();
    const other = await system.bot.create({ data: { userId: me.userId, spaceId: me.spaceId, name: "Stopped", color: "green" } });
    const failures = [];
    for (let index = 0; index < 60; index += 1) {
      failures.push(await run(me, (await thread(me, { taskBotId: me.botId })).id, { status: "failed", trigger: "webhook",
        createdAt: ago((90 - index) * MINUTE), updatedAt: ago((90 - index) * MINUTE) }));
    }
    const stopped = await run({ ...me, botId: other.id }, (await thread(me, { taskBotId: other.id })).id, { status: "failed", trigger: "webhook",
      error: "The native agent account has reached its usage limit. Check its plan or wait for the allowance to reset." });
    const listed = await list(me);
    expect(listed.truncated).toBe(false);
    expect(listed.items.map((item) => [item.key, item.count, item.cause])).toEqual([
      [`failed:${failures.at(-1)!.id}`, 60, undefined],
      [`failed:${stopped.id}`, 1, "usage_limit"],
    ]);
  });

  it("keeps both ends of a long wait: 300 old questions never hide a recent approval, nor 300 new ones an old approval", async () => {
    const question = [{ kind: "ask", text: "Which date works?", status: "pending" }];
    let seq = 10;
    const askAll = (who: Identity, ids: string[]) => system.message.createMany({ data: ids.map((runId) => ({ threadId: who.threadId, runId, seq: seq++, role: "bot", blocks: question as never })) });

    // 300 questions waiting for days, a paid backup card from five minutes ago and two recent questions.
    const me = await provision();
    const old = await runs(me, me.threadId, Array.from({ length: 300 }, (_, index) => ({ status: "waiting_input", updatedAt: ago((400 - index / 10) * HOUR) })));
    await askAll(me, old);
    const [approval] = await runs(me, me.threadId, [{ status: "waiting_input", updatedAt: ago(5 * MINUTE) }]);
    await ask(me.threadId, approval!, seq++, backupCard);
    const recent = await runs(me, me.threadId, [{ status: "waiting_input", updatedAt: ago(2 * MINUTE) }, { status: "waiting_input", updatedAt: ago(MINUTE) }]);
    await askAll(me, recent);
    const first = await list(me);
    expect(first.truncated).toBe(true);
    expect(first.items[0]).toMatchObject({ key: `run:${approval}`, kind: "approval" });
    const keys = first.items.map((item) => item.key);
    expect(keys).toEqual(expect.arrayContaining(recent.map((id) => `run:${id}`)));
    // The longest waiting stay too; only the ones in between are left out.
    expect(keys).toContain(`run:${old[0]}`);
    expect(first.items).toHaveLength(NEEDS_YOU_WAITING_LIMIT);

    // The reverse: an approval waiting for days under 300 newer questions.
    const you = await provision();
    const [oldApproval] = await runs(you, you.threadId, [{ status: "waiting_input", updatedAt: ago(300 * HOUR) }]);
    await ask(you.threadId, oldApproval!, 1, [{ kind: "ask", status: "pending", text: "Send it?", approvalEffectId: "effect-1",
      actions: [{ id: "approve", label: "Approve" }] }]);
    const fresh = await runs(you, you.threadId, Array.from({ length: 300 }, (_, index) => ({ status: "waiting_input", updatedAt: ago((300 - index) * MINUTE) })));
    await askAll(you, fresh);
    const second = await list(you);
    expect(second.truncated).toBe(true);
    expect(second.items[0]).toMatchObject({ key: `run:${oldApproval}`, kind: "approval" });
    expect(second.items.map((item) => item.key)).toContain(`run:${fresh.at(-1)}`);
    expect(second.items).toHaveLength(NEEDS_YOU_WAITING_LIMIT);
  });

  it("leaves answered looks out before the bound: 200 answered looks never hide the one that waits", async () => {
    const me = await provision();
    const count = NEEDS_YOU_LOOK_LIMIT + 1;
    const micos = Array.from({ length: count }, (_, index) => ({ bot: `bot-${randomUUID()}`, thread: randomUUID(), routine: randomUUID(),
      look: randomUUID(), reply: randomUUID(), index }));
    await system.bot.createMany({ data: micos.map((mico) => ({ id: mico.bot, userId: me.userId, spaceId: me.spaceId, name: `Look ${mico.index}`, color: "green" })) });
    await system.thread.createMany({ data: micos.map((mico) => ({ id: mico.thread, userId: me.userId, spaceId: me.spaceId, botId: mico.bot })) });
    await system.routine.createMany({ data: micos.map((mico) => ({ id: mico.routine, spaceId: me.spaceId, botId: mico.bot, userId: me.userId,
      name: "Look", prompt: "look", crons: [], createdByTokenName: PROACTIVE_LOOK_SOURCE })) });
    // The first 200 looks are the longest standing and were answered; the last one waits.
    const answered = micos.slice(0, NEEDS_YOU_LOOK_LIMIT);
    const waiting = micos.at(-1)!;
    const rows = [
      ...micos.map((mico) => ({ id: mico.look, botId: mico.bot, threadId: mico.thread, trigger: "routine", routineId: mico.routine, status: "completed",
        createdAt: ago((60 - mico.index / 10) * HOUR), updatedAt: ago((60 - mico.index / 10) * HOUR) })),
      ...answered.map((mico) => ({ id: mico.reply, botId: mico.bot, threadId: mico.thread, trigger: "user", status: "completed", createdAt: ago(HOUR) })),
    ];
    await system.task.createMany({ data: rows.map((row) => ({ id: `task-${row.id}`, userId: me.userId, spaceId: me.spaceId, botId: row.botId,
      threadId: row.threadId, prompt: "fixture", status: "queued" })) });
    await system.run.createMany({ data: rows.map((row) => ({ userId: me.userId, spaceId: me.spaceId, taskId: `task-${row.id}`, ...row })) });

    const { items, truncated } = await list(me);
    expect(truncated).toBe(false);
    expect(items.filter((item) => item.kind === "raised_look").map((item) => item.key)).toEqual([`look:${waiting.look}`]);
  });

  it("lists the rest when one sealed message cannot be opened, and shows that one as a question without text", async () => {
    const me = await provision();
    // A client that seals what it writes, as production does, with a key of its own.
    const sealed = createDb(url!, { encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: `needs-you-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]) });
    try {
      const writer = asSystem(sealed.prisma);
      const healthy = await run(me, me.threadId, { status: "waiting_input", updatedAt: ago(2 * HOUR) });
      await writer.message.create({ data: { threadId: me.threadId, runId: healthy.id, seq: 1, role: "bot",
        blocks: [{ kind: "ask", text: "Which date works?", status: "pending" }] as never } });
      const corrupt = await run(me, me.threadId, { status: "waiting_input", updatedAt: ago(HOUR) });
      const card = await writer.message.create({ data: { threadId: me.threadId, runId: corrupt.id, seq: 2, role: "bot", blocks: backupCard as never } });
      const failed = await run(me, (await thread(me, { taskBotId: me.botId })).id, { status: "failed" });
      // The card's ciphertext loses its authentication tag; its readable kind and status stay.
      const [stored] = await writer.$queryRaw<Array<{ sealed: string | null }>>`SELECT blocks->0->>'$sealed' AS sealed FROM messages WHERE id = ${card.id}`;
      expect(stored?.sealed).toMatch(/^rkz1:/);
      const tampered = `${stored!.sealed!.slice(0, -4)}${stored!.sealed!.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${tampered}::text)) WHERE id = ${card.id}`;

      const { items } = await list(me, sealed.prisma);
      expect(Object.fromEntries(items.map((item) => [item.key, [item.kind, item.detail]]))).toEqual({
        [`run:${corrupt.id}`]: ["question", null],
        [`run:${healthy.id}`]: ["question", "Which date works?"],
        [`failed:${failed.id}`]: ["failed_work", null],
      });
      expect(JSON.stringify(items)).not.toMatch(/OpenRouter|Big Model|rkz1/);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });
});
