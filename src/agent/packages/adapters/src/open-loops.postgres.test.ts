import { randomBytes, randomUUID } from "node:crypto";
import { localClock, OPEN_LOOPS_MAX_THREADS_SCANNED, OPEN_LOOPS_MESSAGES_SCANNED, OPEN_LOOPS_PROMPT, OPEN_LOOPS_SOURCE } from "@mycellios/core";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { asSystem, createDb, finalizeRun, holdsLiveRunLease, LocalKeyProvider, masterKeysFromEnv, provisionMessagingIdentity, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { destroyBot } from "./child-bots.js";
import { needsYouView, updateNeedsYouItem } from "./needs-you-state.js";
import { collectNeedsYou } from "./needs-you.js";
import {
  claimOpenLoopsRun,
  collectOpenLoopThreads,
  eligibleTopicItems,
  evaluateOpenLoops,
  openLoopsCreditsAvailable,
  openLoopsPublication,
  openLoopsStatus,
  prepareOpenLoopsTurn,
  openLoopsWork,
  queueManualOpenLoops,
  recheckOpenLoopsTurn,
  recordOpenLoopReminders,
  realignOpenLoopsTimezone,
  staleOpenLoopItems,
  updateOpenLoops,
  type OpenLoopsGiven,
} from "./open-loops.js";
import { updateScratchpadItemFromTool } from "./scratchpad-tools.js";
import { classifyManagedRoutineRun } from "./proactive-look.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
const on = { MYCELLIOS_OPEN_LOOPS: "true" };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The instant of hh:mm local time in a zone on a local date (YYYY-MM-DD), searched around that date. */
function localMoment(date: string, zone: string, hour: number, minute: number): Date {
  const midnightUtc = Date.parse(`${date}T00:00:00.000Z`);
  for (let delta = -18 * 60; delta <= 42 * 60; delta += 1) {
    const candidate = new Date(midnightUtc + delta * MINUTE);
    const clock = localClock(candidate, zone)!;
    if (clock.date === date && clock.minutes === hour * 60 + minute) return candidate;
  }
  throw new Error("no such local moment");
}

/**
 * The evening check of open loops against real PostgreSQL, inside the owner's tenant context as the
 * worker and the API run it: which private chats may end on an open loop (and every chat that must
 * never be read), sealed messages that cannot be opened, open-loop items feeding the forgotten source
 * of Needs you after three hours, the settings, the per-Mico day claimed once under real concurrency,
 * Run now that never spends it, the turn's data and the wallet check. Run once as a superuser and
 * once as a role without BYPASSRLS.
 */
describePostgres("Open loops (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const identities: Identity[] = [];
  const addresses: string[] = [];
  const spaces: string[] = [];
  const seqs = new Map<string, number>();
  /** The latest Madrid 19:30 at or before the database's clock (the default 19:00 evening window). */
  let now: Date;
  const ago = (ms: number, from = now) => new Date(from.getTime() - ms);

  async function provision(timezone: string | null = "Europe/Madrid"): Promise<Identity> {
    const address = `open-loops-${randomUUID()}@mycellios.test`;
    addresses.push(address);
    const identity = await runAsSystem("open-loops fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
    identities.push(identity);
    spaces.push(identity.spaceId);
    await system.user.update({ where: { id: identity.userId }, data: { timezone } });
    return identity;
  }
  async function mico(who: Identity): Promise<Identity> {
    const bot = await system.bot.create({ data: { userId: who.userId, spaceId: who.spaceId, name: `Mico ${randomUUID().slice(0, 6)}`, color: "ink" } });
    const thread = await system.thread.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: bot.id } });
    return { userId: who.userId, spaceId: who.spaceId, botId: bot.id, threadId: thread.id };
  }
  async function thread(who: { userId: string; spaceId: string }, data: Record<string, unknown>) {
    const sideKeys = data.taskBotId ? { taskKey: randomUUID(), projectKey: randomUUID() } : {};
    return system.thread.create({ data: { userId: who.userId, spaceId: who.spaceId, ...sideKeys, ...data } });
  }
  /** One message in a chat: the person's (role user) or the Mico's (role bot), `minutes` before now. */
  async function say(threadId: string, speaker: "person" | "mico", text: string, minutes: number, extra: Record<string, unknown> = {}, writer: PrismaClient = system) {
    const seq = (seqs.get(threadId) ?? 0) + 1;
    seqs.set(threadId, seq);
    return writer.message.create({ data: {
      threadId, seq, role: speaker === "person" ? "user" : "bot", blocks: [{ kind: "text", text }] as never, createdAt: ago(minutes * MINUTE), ...extra,
    } });
  }
  async function run(who: Identity, threadId: string, data: Record<string, unknown>) {
    const task = await system.task.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, prompt: "fixture", status: "queued" } });
    return system.run.create({ data: { userId: who.userId, spaceId: who.spaceId, botId: who.botId, threadId, taskId: task.id, trigger: "user", status: "completed", ...data } });
  }
  const scopeOf = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId, botId: who.botId });
  const tenant = (who: Identity) => ({ spaceId: who.spaceId, userId: who.userId });
  const deps = () => ({
    prisma: db.prisma,
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), close: vi.fn(async () => undefined) },
    events: { append: vi.fn(async () => ({ seq: 1 })), notify: vi.fn(async () => undefined) },
  });
  const update = (who: Identity, patch: { enabled?: boolean; hour?: number }, env: Record<string, string | undefined> = on) =>
    runAsTenant(tenant(who), () => updateOpenLoops(deps() as never, scopeOf(who), patch, env, now));
  const status = (who: Identity, env: Record<string, string | undefined> = on) => runAsTenant(tenant(who), () => openLoopsStatus(db.prisma, scopeOf(who), env, now));
  const collect = (who: Identity, prisma: PrismaClient = db.prisma) => runAsTenant(tenant(who), () => collectOpenLoopThreads(prisma, scopeOf(who), now));
  const routineOf = (who: Identity) => system.routine.findFirstOrThrow({ where: { botId: who.botId, createdByTokenName: OPEN_LOOPS_SOURCE } });
  const prefsOf = async (botId: string) => (await system.bot.findUniqueOrThrow({ where: { id: botId }, select: { micoPreferences: true } })).micoPreferences as Record<string, unknown> | null;
  const checkRuns = (botId: string) => system.run.findMany({ where: { botId, clientNonce: { startsWith: "mycellios:open-loops:" } }, orderBy: { createdAt: "asc" } });

  /** The check routine is due at `scheduledAt`, as the scheduler leaves it before a wake-up. */
  async function due(who: Identity, scheduledAt = ago(20 * MINUTE)) {
    const routine = await routineOf(who);
    await system.routine.update({ where: { id: routine.id }, data: { nextRunAt: scheduledAt } });
    return { routine, scheduledAt };
  }
  function claim(who: Identity, routine: { id: string; timezone: string; threadId: string | null }, scheduledAt: Date, when = now) {
    return runAsTenant(tenant(who), () => claimOpenLoopsRun(db.prisma, {
      routine: { id: routine.id, spaceId: who.spaceId, userId: who.userId, botId: who.botId, timezone: routine.timezone },
      scheduledAt, nextRunAt: new Date(scheduledAt.getTime() + DAY), threadId: routine.threadId!, env: on, now: when,
    }));
  }
  const manual = (who: Identity, when = now) =>
    runAsTenant(tenant(who), () => queueManualOpenLoops(db.prisma, { scope: scopeOf(who), threadId: who.threadId, env: on, now: when }));
  const gate = (who: Identity, routine: { id: string; timezone: string }, when = now) => runAsTenant(tenant(who), async () => {
    const bot = await db.prisma.bot.findUniqueOrThrow({ where: { id: who.botId }, select: { micoPreferences: true } });
    return evaluateOpenLoops(db.prisma, { id: routine.id, spaceId: who.spaceId, userId: who.userId, botId: who.botId, timezone: routine.timezone }, bot.micoPreferences, on, when);
  });
  /** A Mico question three hours old that nobody answered: one open loop in its main chat. */
  const openQuestion = (who: Identity) => say(who.threadId, "mico", "Shall I book the table for Friday?", 3 * 60);

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const clock = (await system.$queryRaw<{ clock: Date }[]>`SELECT now() AS clock`)[0]!.clock;
    for (let back = 0; back <= 2; back += 1) {
      const date = localClock(new Date(clock.getTime() - back * DAY), "Europe/Madrid")!.date;
      const candidate = localMoment(date, "Europe/Madrid", 19, 30);
      if (candidate.getTime() <= clock.getTime()) {
        now = candidate;
        break;
      }
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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

  it("finds open loops only in the owner's private chats with this Mico, and never reads any other chat", async () => {
    const owner = await provision();
    const other = await provision();
    const leo = await mico(owner);

    // Open: the Mico asked three hours ago and nobody answered (the main chat).
    await say(owner.threadId, "person", "Find me a restaurant", 4 * 60);
    await openQuestion(owner);
    // Moved on: two replies after the question, about something else (a side conversation).
    const movedOn = await thread(owner, { taskBotId: owner.botId, title: "Trip" });
    await say(movedOn.id, "mico", "Do you want the window seat?", 5 * 60);
    await say(movedOn.id, "person", "By the way, what's the weather?", 4 * 60);
    await say(movedOn.id, "person", "And tomorrow?", 4 * 60 - 1);
    // Answered: exactly one reply after the question.
    const answered = await thread(owner, { taskBotId: owner.botId });
    await say(answered.id, "mico", "Shall I send it now?", 5 * 60);
    await say(answered.id, "person", "Yes please", 4 * 60);
    // Too recent: asked thirty minutes ago, the person may still answer.
    const recent = await thread(owner, { taskBotId: owner.botId });
    await say(recent.id, "mico", "Which colour?", 30);
    // Too old: the question is from two days ago.
    const old = await thread(owner, { taskBotId: owner.botId });
    await say(old.id, "mico", "Which colour?", 2 * 24 * 60);

    // None of these may ever be read: a member's conversation, archived, being deleted, a routine's
    // own chat, a group, an outside chat, another Mico's chat and another owner's.
    const never = [
      await thread(owner, { taskBotId: owner.botId, memberUserId: other.userId }),
      await thread(owner, { taskBotId: owner.botId, archivedAt: now }),
      await thread(owner, { taskBotId: owner.botId, deleteAfter: new Date(now.getTime() + HOUR) }),
      await thread(owner, { taskBotId: owner.botId, startedBy: "routine" }),
      await thread(owner, { groupId: (await system.chatGroup.create({ data: { spaceId: owner.spaceId, userId: owner.userId, name: "Group" } })).id }),
      await thread(owner, { externalConversationId: (await system.externalConversation.create({ data: { provider: "slack", workspaceId: "w", externalKey: randomUUID(),
        conversationId: "c", spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId } })).id }),
      await thread(owner, { taskBotId: leo.botId }),
      { id: other.threadId },
    ];
    for (const row of never) await say(row.id, "mico", "Shall I book it?", 3 * 60);

    // A member's message, a webhook payload and the check's own reply never count as a turn.
    const member = await thread(owner, { taskBotId: owner.botId });
    await say(member.id, "mico", "Shall I order more?", 5 * 60);
    await say(member.id, "person", "I am a member, yes", 4 * 60, { authorUserId: other.userId });
    const hookSource = await say(member.id, "person", "{\"event\":\"push\"}", 4 * 60 - 1);
    await run(owner, member.id, { trigger: "webhook", sourceMessageId: hookSource.id });
    const checkReply = await thread(owner, { taskBotId: owner.botId });
    await say(checkReply.id, "mico", "Should we pick a date?", 3 * 60);
    const checkRun = await run(owner, checkReply.id, { trigger: "routine", clientNonce: `mycellios:open-loops:${owner.botId}:${now.toISOString()}` });
    await say(checkReply.id, "mico", "Still waiting: the date?", 2.5 * 60, { runId: checkRun.id });

    const found = await collect(owner);
    expect(Object.fromEntries(found.map((entry) => [entry.threadId, [entry.reason, entry.main]]))).toEqual({
      [owner.threadId]: ["idle", true],
      [movedOn.id]: ["moved_on", false],
      [member.id]: ["idle", false],
      [checkReply.id]: ["idle", false],
    });
    // Only the person's and this Mico's own words reach the check, and never the check's own reply.
    const memberChat = found.find((entry) => entry.threadId === member.id)!;
    expect(memberChat.messages.map((message) => message.speaker)).toEqual(["mico"]);
    expect(found.find((entry) => entry.threadId === checkReply.id)!.messages.map((message) => message.text)).toEqual(["Should we pick a date?"]);
    expect(JSON.stringify(found)).not.toMatch(/member, yes|event|Still waiting/);

    // The other owner never sees the first owner's chats (and finds their own).
    expect((await collect(other)).map((entry) => entry.threadId)).toEqual([other.threadId]);
  });

  it("reads at most the bounded chats and messages, the most recently active first", async () => {
    const owner = await provision();
    // One more chat than are scanned, each with an open question; the oldest activity drops out.
    const chats = [];
    for (let index = 0; index <= OPEN_LOOPS_MAX_THREADS_SCANNED; index += 1) {
      const row = await thread(owner, { taskBotId: owner.botId });
      await say(row.id, "mico", `Question ${index}?`, 3 * 60 + index);
      chats.push(row.id);
    }
    const found = await collect(owner);
    expect(found).toHaveLength(OPEN_LOOPS_MAX_THREADS_SCANNED);
    expect(found.map((entry) => entry.threadId)).not.toContain(chats.at(-1));

    // A long chat is read to its newest messages only.
    const other = await provision();
    for (let index = 0; index < OPEN_LOOPS_MESSAGES_SCANNED + 4; index += 1) await say(other.threadId, index % 2 ? "mico" : "person", `Line ${index}`, 10 * 60 - index);
    await say(other.threadId, "mico", "Shall I go ahead?", 3 * 60);
    const [long] = await collect(other);
    expect(long!.messages).toHaveLength(OPEN_LOOPS_MESSAGES_SCANNED);
    expect(long!.messages.at(-1)!.text).toBe("Shall I go ahead?");
  });

  it("leaves out a chat with a sealed message it cannot open and still reads the others", async () => {
    const owner = await provision();
    const sealed = createDb(url!, { encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: `open-loops-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]) });
    try {
      const writer = asSystem(sealed.prisma);
      await say(owner.threadId, "mico", "Shall I renew the domain?", 3 * 60, {}, writer);
      const broken = await thread(owner, { taskBotId: owner.botId });
      await say(broken.id, "person", "Plan the offsite", 4 * 60, {}, writer);
      const card = await say(broken.id, "mico", "Which city?", 3 * 60, {}, writer);
      const [stored] = await writer.$queryRaw<Array<{ sealed: string | null }>>`SELECT blocks->0->>'$sealed' AS sealed FROM messages WHERE id = ${card.id}`;
      expect(stored?.sealed).toMatch(/^rkz1:/);
      const tampered = `${stored!.sealed!.slice(0, -4)}${stored!.sealed!.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${tampered}::text)) WHERE id = ${card.id}`;

      const found = await collect(owner, sealed.prisma);
      expect(found.map((entry) => [entry.threadId, entry.messages.map((message) => message.text)])).toEqual([[owner.threadId, ["Shall I renew the domain?"]]]);
      expect(JSON.stringify(found)).not.toMatch(/offsite|rkz1/);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });

  it("reads only the last day of a chat after its context boundary, filtered before anything is opened", async () => {
    const owner = await provision();
    // A question before "New chat" (the boundary) never comes back, even with later activity.
    const reset = await thread(owner, { taskBotId: owner.botId });
    await say(reset.id, "mico", "Shall I cancel the old plan?", 5 * 60);
    await say(reset.id, "person", "Start over please", 4 * 60);
    await system.thread.update({ where: { id: reset.id }, data: { contextStartSeq: seqs.get(reset.id)! + 1 } });
    await say(reset.id, "mico", "New chat started.", 3 * 60);
    // Text older than a day is never read, even among a chat's newest messages.
    await say(owner.threadId, "person", "My old private note from two days ago", 48 * 60);
    await say(owner.threadId, "mico", "Shall I renew the domain?", 3 * 60);
    const sealed = createDb(url!, { encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: `open-loops-${randomUUID()}`, key: randomBytes(32) }, ...masterKeysFromEnv()]) });
    try {
      // A message outside the window that cannot be opened: had it been opened, its chat would be
      // left out (fail closed), so finding the chat proves nothing outside the window was opened.
      const writer = asSystem(sealed.prisma);
      const late = await thread(owner, { taskBotId: owner.botId });
      const old = await say(late.id, "person", "Ancient sealed text", 30 * 60, {}, writer);
      const [stored] = await writer.$queryRaw<Array<{ sealed: string | null }>>`SELECT blocks->0->>'$sealed' AS sealed FROM messages WHERE id = ${old.id}`;
      const tampered = `${stored!.sealed!.slice(0, -4)}${stored!.sealed!.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
      await writer.$executeRaw`UPDATE messages SET blocks = jsonb_set(blocks, '{0,$sealed}', to_jsonb(${tampered}::text)) WHERE id = ${old.id}`;
      await say(late.id, "mico", "Do you want the receipt?", 3 * 60, {}, writer);

      const found = await collect(owner, sealed.prisma);
      expect(found.map((entry) => entry.threadId).sort()).toEqual([owner.threadId, late.id].sort());
      expect(JSON.stringify(found)).not.toMatch(/old plan|Start over|old private note|Ancient/);
      expect(found.find((entry) => entry.threadId === late.id)!.messages.map((message) => message.text)).toEqual(["Do you want the receipt?"]);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });

  it("counts a reply that is only a file as an answer, and leaves out a chat it cannot read", async () => {
    const owner = await provision();
    // "Can you send me the invoice?" answered with the invoice itself: no open loop.
    await say(owner.threadId, "mico", "Can you send me the invoice?", 5 * 60);
    const seq = (seqs.get(owner.threadId) ?? 0) + 1;
    seqs.set(owner.threadId, seq);
    await system.message.create({ data: { threadId: owner.threadId, seq, role: "user", createdAt: ago(4 * HOUR),
      blocks: [{ kind: "file", name: "invoice.pdf", mimeType: "application/pdf", size: 1200, artifactId: "artifact-1" }] as never } });
    // A chat whose message is malformed is never guessed at.
    const malformed = await thread(owner, { taskBotId: owner.botId });
    await say(malformed.id, "mico", "Shall I order more paper?", 5 * 60);
    const badSeq = (seqs.get(malformed.id) ?? 0) + 1;
    seqs.set(malformed.id, badSeq);
    await system.message.create({ data: { threadId: malformed.id, seq: badSeq, role: "user", createdAt: ago(4 * HOUR), blocks: { kind: "text", text: "not a list" } as never } });
    expect(await collect(owner)).toEqual([]);
  });

  it("follows a new saved zone only while the switch and the Mico's own setting are on", async () => {
    const owner = await provision();
    const leo = await mico(owner);
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    expect(await update(leo, { enabled: true })).toEqual({ ok: true });
    // Leo's setting is off while its routine row still says on (an older or interrupted write).
    const leoPrefs = (await prefsOf(leo.botId)) as { openLoops: Record<string, unknown> };
    await system.bot.update({ where: { id: leo.botId }, data: { micoPreferences: { ...leoPrefs, openLoops: { ...leoPrefs.openLoops, enabled: false } } } });
    await system.user.update({ where: { id: owner.userId }, data: { timezone: "America/New_York" } });
    const realign = (env: Record<string, string | undefined>) => {
      const jobs = deps().jobs;
      return runAsTenant(tenant(owner), () => realignOpenLoopsTimezone({ prisma: db.prisma, jobs } as never, owner.userId, now, env)).then((outcome) => ({ outcome, jobs }));
    };
    // Switch off: nothing is realigned and nothing is woken.
    const off = await realign({});
    expect(off.outcome).toEqual({ wake: [], cancel: [] });
    expect(off.jobs.enqueue).not.toHaveBeenCalled();
    expect((await routineOf(owner)).timezone).toBe("Europe/Madrid");
    // Switch on: only the Mico whose setting is on follows the zone.
    const onOutcome = await realign(on);
    expect(onOutcome.outcome.wake.map((entry) => entry.routineId)).toEqual([(await routineOf(owner)).id]);
    expect((await routineOf(owner)).timezone).toBe("America/New_York");
    expect((await routineOf(leo)).timezone).toBe("Europe/Madrid");
  });

  it("lists an open loop as forgotten after three hours only while the switch is on, under the usual key, and takes Done and Useful", async () => {
    const owner = await provision();
    const leo = await mico(owner);
    await system.scratchpadItem.createMany({ data: [
      { spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, title: "↺ Confirm the venue", status: "open", updatedAt: ago(4 * HOUR) },
      { spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, title: "Plain item", status: "open", updatedAt: ago(4 * HOUR) },
      { spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, title: "↺ Too fresh", status: "open", updatedAt: ago(2 * HOUR) },
      { spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, title: "↺ Closed", status: "done", updatedAt: ago(5 * HOUR) },
      { spaceId: leo.spaceId, botId: leo.botId, userId: owner.userId, title: "↺ Ask for the quote", status: "parked", updatedAt: ago(5 * HOUR) },
    ] });
    const list = async () => (await runAsTenant(tenant(owner), () => collectNeedsYou(db.prisma, tenant(owner), now))).items.filter((item) => item.kind === "forgotten");

    // Switch off: a day as before, so nothing here is forgotten yet.
    expect(await list()).toEqual([]);

    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    const items = await list();
    expect(items.map((item) => [item.key.replace(/\.[0-9a-f]{16}$/, ""), item.count, item.detail]).sort()).toEqual([
      [`forgotten:${leo.botId}`, 1, "↺ Ask for the quote"],
      [`forgotten:${owner.botId}`, 1, "↺ Confirm the venue"],
    ].sort());
    for (const item of items) expect(item.key).toMatch(/^forgotten:[^.]+\.[0-9a-f]{16}$/);
    // The check's own reading of stale items is the same set, per Mico.
    expect((await runAsTenant(tenant(owner), () => staleOpenLoopItems(db.prisma, scopeOf(owner), now))).map((row) => row.title)).toEqual(["↺ Confirm the venue"]);

    // Done hides that occurrence; Useful keeps it listed with the feedback.
    const mine = items.find((item) => item.botId === owner.botId)!;
    const theirs = items.find((item) => item.botId === leo.botId)!;
    const act = (item: typeof mine, action: "done" | "useful") => runAsTenant(tenant(owner), () =>
      updateNeedsYouItem(db.prisma, tenant(owner), { key: item.key, since: item.since, action, kind: item.kind, count: item.count }, now));
    expect(await act(mine, "done")).toEqual({ changed: true });
    expect(await act(theirs, "useful")).toEqual({ changed: true });
    const view = await runAsTenant(tenant(owner), () => needsYouView(db.prisma, tenant(owner), now));
    expect(view.items.filter((item) => item.kind === "forgotten").map((item) => [item.botId, item.feedback])).toEqual([[leo.botId, "useful"]]);
  });

  it("counts a topic as forgotten after 12 hours (a question after 3) and ignores it after 7 days, only while the switch is on", async () => {
    const owner = await provision();
    const leo = await mico(owner);
    const item = (botId: string, title: string, age: number, status = "open") =>
      ({ spaceId: owner.spaceId, botId, userId: owner.userId, title, status, updatedAt: ago(age) });
    await system.scratchpadItem.createMany({ data: [
      item(owner.botId, "\u21BA~ Printer jams: driver not tried", 13 * HOUR),
      item(owner.botId, "\u21BA~ Router drops: reset not tried", 11 * HOUR),
      item(owner.botId, "\u21BA~ Roof leak: no quote yet", 8 * DAY),
      item(owner.botId, "\u21BA Confirm the venue", 4 * HOUR),
      item(leo.botId, "\u21BA~ Boiler noise: plumber not called", 8 * DAY),
    ] });
    const list = async () => (await runAsTenant(tenant(owner), () => collectNeedsYou(db.prisma, tenant(owner), now))).items
      .filter((entry) => entry.kind === "forgotten").map((entry) => [entry.botId, entry.count, entry.detail]).sort();

    // Switch off: the markers mean nothing, a day as for any item (and the old topics count).
    expect(await list()).toEqual([
      [leo.botId, 1, "\u21BA~ Boiler noise: plumber not called"],
      [owner.botId, 1, "\u21BA~ Roof leak: no quote yet"],
    ].sort());

    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    // On: the 13-hour topic and the 4-hour question; the 11-hour topic is too fresh and the 8-day ones are ignored.
    expect(await list()).toEqual([[owner.botId, 2, "\u21BA~ Printer jams: driver not tried"]]);
    // The question path of the check reads only questions and tasks; topics are read on their own.
    expect((await runAsTenant(tenant(owner), () => staleOpenLoopItems(db.prisma, scopeOf(owner), now))).map((row) => row.title)).toEqual(["\u21BA Confirm the venue"]);
    expect((await runAsTenant(tenant(owner), () => eligibleTopicItems(db.prisma, scopeOf(owner), now))).map((row) => row.title)).toEqual(["\u21BA~ Printer jams: driver not tried"]);
  });

  it("runs the check for an eligible topic with no question chat, and stays quiet at zero cost for 11 hours, 8 days, done, parked, Done or Not useful", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    const ready = async (age: number, status = "open") => {
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      const { routine } = await due(owner);
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA~ Printer jams: driver not tried", status, notes: "", updatedAt: ago(age) } });
      return { owner, routine };
    };
    const quiet = async (owner: Identity, routine: { id: string; timezone: string }) => {
      expect(await gate(owner, routine)).toEqual({ run: false, reason: "nothing" });
      expect(await manual(owner)).toEqual({ ok: true, runId: null, created: false, nothing: true });
      expect(await checkRuns(owner.botId)).toEqual([]);
    };

    const eligible = await ready(13 * HOUR);
    expect(await gate(eligible.owner, eligible.routine)).toEqual({ run: true });
    for (const [age, status] of [[11 * HOUR, "open"], [8 * DAY, "open"], [13 * HOUR, "done"], [13 * HOUR, "parked"]] as const) {
      const skipped = await ready(age, status);
      await quiet(skipped.owner, skipped.routine);
    }

    // The person marked this Mico's forgotten entry Done, or Not useful, in Needs you: quiet.
    for (const action of ["done", "not_useful"] as const) {
      const marked = await ready(13 * HOUR);
      const [entry] = (await runAsTenant(tenant(marked.owner), () => collectNeedsYou(db.prisma, tenant(marked.owner), now))).items.filter((one) => one.kind === "forgotten");
      expect(entry).toBeDefined();
      expect(await runAsTenant(tenant(marked.owner), () =>
        updateNeedsYouItem(db.prisma, tenant(marked.owner), { key: entry!.key, since: entry!.since, action, kind: entry!.kind, count: entry!.count }, now))).toEqual({ changed: true });
      await quiet(marked.owner, marked.routine);
      // A new forgotten item makes the entry another one: its topics count again.
      await system.scratchpadItem.create({ data: { ...scopeOf(marked.owner), title: "\u21BA~ Router drops: reset not tried", status: "open", notes: "", updatedAt: ago(14 * HOUR) } });
      expect(await gate(marked.owner, marked.routine)).toEqual({ run: true });
    }
  });

  it("hands topics over with references, records a reminder only for the delivered ones, skips them until they change and parks them after two", async () => {
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    const { routine, scheduledAt } = await due(owner);
    const router = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA~ Router drops: reset not tried", status: "open", notes: "Asked on Monday.", updatedAt: ago(14 * HOUR) } });
    const printer = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA~ Printer jams: driver not tried", status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
    const claimed = await claim(owner, { ...routine, timezone: routine.timezone }, scheduledAt);
    const check = (claimed as { run: Parameters<typeof prepareOpenLoopsTurn>[1] }).run;
    const when = new Date(now.getTime() + MINUTE);
    const turn = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    if (!turn.ok) throw new Error(`not ready: ${turn.reason}`);
    expect(turn.given.topics).toEqual([{ ref: "t1", id: router.id }, { ref: "t2", id: printer.id }]);
    expect(turn.note).toContain(`[t1] \u21BA~ Router drops: reset not tried (id ${router.id}`);
    expect(turn.note).toContain("[t2]");
    // Its items are re-checked like every other loop it holds: the owner's edit ends it.
    expect(turn.given.items.map((item) => item.id).sort()).toEqual([router.id, printer.id].sort());

    // A topic is recorded against the version it was handed over at, notes included.
    const snapshot = (row: { id: string; title: string; status: string; updatedAt: Date; notes: string }) => ({ id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt, notes: row.notes });
    const work = (at: Date) => runAsTenant(tenant(owner), () => openLoopsWork(db.prisma, scopeOf(owner), at));
    const record = (rows: Array<{ id: string; title: string; status: string; updatedAt: Date; notes: string }>, at: Date) =>
      runAsTenant(tenant(owner), () => recordOpenLoopReminders(db.prisma, scopeOf(owner), rows.map(snapshot), at));

    // Only the router was in the delivered message.
    expect(await record([router], when)).toBe(true);
    const reminded = await system.scratchpadItem.findUniqueOrThrow({ where: { id: router.id } });
    expect(reminded.notes).toBe(`Asked on Monday.\n\u21BA reminded ${when.toISOString()} (1)`);
    expect(reminded.updatedAt).toEqual(router.updatedAt);
    expect(reminded.title).toBe(router.title);
    // The next check is not handed the router until it changes; the printer still is.
    const next = new Date(when.getTime() + DAY);
    expect((await work(next)).topics.map((item) => item.id)).toEqual([printer.id]);
    // A stale snapshot (the item changed since the turn read it) records nothing.
    const changedAt = new Date(when.getTime() + MINUTE);
    await system.scratchpadItem.update({ where: { id: router.id }, data: { title: "\u21BA~ Router drops: reset tried, still drops", updatedAt: changedAt } });
    expect(await record([router], new Date(when.getTime() + 2 * MINUTE))).toBe(false);
    // Changed after its reminder (and 12 hours old again): handed over again.
    const later = new Date(changedAt.getTime() + 13 * HOUR);
    const again = (await work(later)).topics.find((item) => item.id === router.id);
    expect(again).toBeDefined();
    // A second reminder, then another change: parked for the check after two reminders.
    expect(await record([again!], later)).toBe(true);
    await system.scratchpadItem.update({ where: { id: router.id }, data: { title: "\u21BA~ Router drops: firmware next", updatedAt: new Date(later.getTime() + MINUTE) } });
    const parkedAt = new Date(later.getTime() + 14 * HOUR);
    expect((await work(parkedAt)).topics.map((item) => item.id)).not.toContain(router.id);
    // Still listed in Needs you, the passive list.
    const listed = (await runAsTenant(tenant(owner), () => collectNeedsYou(db.prisma, tenant(owner), parkedAt))).items.filter((one) => one.kind === "forgotten");
    expect(listed.map((one) => one.count)).toEqual([2]);
  });

  it("is turned on only by its owner with a time zone, never rewrites unreadable preferences, and reports each state", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true }, {})).toEqual({ ok: false, code: "off" });

    // No time zone: refused, nothing written, and never a UTC schedule.
    const nowhere = await provision(null);
    expect(await update(nowhere, { enabled: true })).toEqual({ ok: false, code: "no_timezone" });
    expect(await system.routine.count({ where: { botId: nowhere.botId } })).toBe(0);

    // Unreadable preferences: refused and left exactly as they were.
    const broken = await mico(owner);
    await system.bot.update({ where: { id: broken.botId }, data: { micoPreferences: { openLoops: { enabled: true, hour: 3 } } } });
    expect(await update(broken, { enabled: true })).toEqual({ ok: false, code: "unreadable" });
    expect(await prefsOf(broken.botId)).toEqual({ openLoops: { enabled: true, hour: 3 } });
    expect(await status(broken)).toMatchObject({ unreadable: true, enabled: false });

    // Another engine: refused.
    const cli = await mico(owner);
    await system.bot.update({ where: { id: cli.botId }, data: { agentEngine: "claude" } });
    expect(await update(cli, { enabled: true })).toEqual({ ok: false, code: "engine" });

    // On: one managed routine in the main chat, at the chosen hour in the person's zone.
    await system.bot.update({ where: { id: owner.botId }, data: { micoPreferences: { showPlan: false } } });
    expect(await update(owner, { enabled: true, hour: 20 })).toEqual({ ok: true });
    const routine = await routineOf(owner);
    expect(routine).toMatchObject({ threadId: owner.threadId, timezone: "Europe/Madrid", active: true, createdByTokenId: null, notify: true,
      webhookEnabled: false });
    expect(routine.crons).toEqual([expect.stringMatching(/^\d{1,2} 20 \* \* \*$/)]);
    expect(await prefsOf(owner.botId)).toEqual({ showPlan: false, openLoops: { enabled: true, hour: 20, since: now.toISOString() } });
    expect(await status(owner)).toMatchObject({ available: true, enabled: true, hour: 20, timezone: "Europe/Madrid", pausedReason: null, routineId: routine.id });
    // Twice at once: still one routine.
    await Promise.all([update(owner, { enabled: true }), update(owner, { enabled: true })]);
    expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } })).toBe(1);

    // Two weeks without the person: paused for inactivity.
    await system.bot.update({ where: { id: owner.botId }, data: { micoPreferences: { openLoops: { enabled: true, hour: 20, since: ago(20 * DAY).toISOString() } } } });
    expect(await status(owner)).toMatchObject({ pausedReason: "inactive" });
    // Off keeps the record and stops the routine; with the switch off it still turns off.
    expect(await update(owner, { enabled: false }, {})).toEqual({ ok: true });
    expect((await routineOf(owner)).active).toBe(false);
    expect(await status(owner, {})).toMatchObject({ available: false, enabled: false });
  });

  it("claims one scheduled check a day per Mico, even with ten wake-ups at once (five times), and Run now never spends it", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      const { routine, scheduledAt } = await due(owner);
      // Nothing open: quiet, no model and nothing written.
      expect(await gate(owner, routine)).toEqual({ run: false, reason: "nothing" });
      expect(await manual(owner)).toEqual({ ok: true, runId: null, created: false, nothing: true });
      expect(await checkRuns(owner.botId)).toHaveLength(0);

      await openQuestion(owner);
      expect(await gate(owner, routine)).toEqual({ run: true });
      // Run now first: a run of its own, the day stays free.
      const asked = await manual(owner);
      expect(asked).toMatchObject({ ok: true, created: true, nothing: false });
      expect(await manual(owner)).toEqual({ ok: true, runId: asked.ok ? asked.runId : null, created: false, nothing: false });
      expect(await prefsOf(owner.botId)).not.toHaveProperty("openLoops.lastAt");

      const claims = await Promise.all(Array.from({ length: 10 }, () => claim(owner, routine, scheduledAt)));
      const admitted = claims.filter((entry) => entry && "run" in entry);
      expect(admitted).toHaveLength(1);
      expect(claims.filter((entry) => entry === null)).toHaveLength(9);
      const scheduled = (admitted[0] as { run: { id: string; clientNonce: string | null; routineId: string | null; trigger: string; spaceId: string; userId: string; botId: string } }).run;
      expect(scheduled.clientNonce).toBe(`mycellios:open-loops:${owner.botId}:${now.toISOString()}`);
      expect(await prefsOf(owner.botId)).toMatchObject({ openLoops: { lastAt: now.toISOString(), attemptRunId: scheduled.id } });
      expect(await runAsTenant(tenant(owner), () => classifyManagedRoutineRun(db.prisma, scheduled))).toBe("loops");
      // Without its nonce the run is still the check, by its routine's provenance.
      expect(await runAsTenant(tenant(owner), () => classifyManagedRoutineRun(db.prisma, { ...scheduled, clientNonce: null }))).toBe("loops");

      // Later the same evening: the day is spent, a re-armed occurrence is skipped as same day.
      const again = new Date(now.getTime() + 30 * MINUTE);
      expect(await gate(owner, routine, again)).toEqual({ run: false, reason: "same_day" });
      await system.routine.update({ where: { id: routine.id }, data: { nextRunAt: ago(5 * MINUTE, again) } });
      expect(await claim(owner, routine, ago(5 * MINUTE, again), again)).toEqual({ skipped: "same_day", advanced: true });
      // Run now still works after the scheduled check (once the earlier one finished).
      await system.run.update({ where: { id: asked.ok ? asked.runId! : "" }, data: { status: "completed" } });
      expect(await manual(owner, again)).toMatchObject({ ok: true, created: true });
      expect((await checkRuns(owner.botId)).filter((row) => !row.clientNonce!.endsWith(":manual"))).toHaveLength(1);
    }
  });

  it("gives the turn the open chats as data and ends quiet once the person answered", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    const { routine, scheduledAt } = await due(owner);
    await openQuestion(owner);
    const claimed = await claim(owner, { ...routine, timezone: routine.timezone }, scheduledAt);
    const check = (claimed as { run: Parameters<typeof prepareOpenLoopsTurn>[1] }).run;
    const turn = (when: Date) => runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    const ready = await turn(new Date(now.getTime() + MINUTE));
    expect(ready).toMatchObject({ ok: true, note: expect.stringContaining(`/app/${owner.botId}`) });
    expect(ready.ok && ready.note).toContain("Shall I book the table for Friday?");
    // Another Mico's run never passes as this one's check.
    expect(await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, { ...check, clientNonce: `mycellios:open-loops:other:${now.toISOString()}` }, on, now)))
      .toEqual({ ok: false, reason: "not_admitted" });
    // The person answers before the turn starts: nothing is open, so no model.
    await say(owner.threadId, "person", "Yes, book it", 1);
    expect(await turn(new Date(now.getTime() + 2 * MINUTE))).toEqual({ ok: false, reason: "nothing" });
    // Past the evening window: quiet too.
    expect(await turn(new Date(now.getTime() + 4 * HOUR))).toEqual({ ok: false, reason: "outside_window" });
  });

  it("invalidates the loops a turn was given: an answer or the owner's edit ends it, its own writes and new loops do not", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    const { routine, scheduledAt } = await due(owner);
    await openQuestion(owner);
    const side = await thread(owner, { taskBotId: owner.botId });
    await say(side.id, "mico", "Should I order the tags?", 3 * 60);
    const item = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Confirm the venue", status: "open", notes: "", updatedAt: ago(5 * HOUR) } });
    const claimed = await claim(owner, { ...routine, timezone: routine.timezone }, scheduledAt);
    const check = (claimed as { run: Parameters<typeof prepareOpenLoopsTurn>[1] }).run;
    const when = new Date(now.getTime() + MINUTE);
    const ready = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    if (!ready.ok) throw new Error(`not ready: ${ready.reason}`);
    expect(ready.given.threads.map((given) => given.threadId).sort()).toEqual([owner.threadId, side.id].sort());
    expect(ready.given.items).toEqual([{ id: item.id, title: item.title, status: "open", updatedAt: item.updatedAt }]);
    const recheck = (given: OpenLoopsGiven, lock = false) =>
      runAsTenant(tenant(owner), () => db.prisma.$transaction((tx) => recheckOpenLoopsTurn(tx as unknown as PrismaClient, check, given, on, when, { lock })));
    expect(await recheck(ready.given)).toEqual({ ok: true });
    expect(await recheck(ready.given, true)).toEqual({ ok: true });
    // The check rewords its own item through its tool, from what its model saw: the turn advances
    // its snapshot to the row it wrote, and that is still the same loop.
    const own = await runAsTenant(tenant(owner), () => updateScratchpadItemFromTool({ prisma: db.prisma }, { ...scopeOf(owner), itemId: item.id, title: "Confirm the venue and time" }, { openLoopOnly: true, expected: ready.given.items[0] }));
    if (!("item" in own) || !own.item) throw new Error("own edit refused");
    const advanced: OpenLoopsGiven = { threads: ready.given.threads, items: [{ id: item.id, title: own.item.title, status: own.item.status, updatedAt: new Date(own.item.updatedAt) }] };
    // A new loop appears elsewhere: not one it was given, nothing to invalidate.
    const other = await thread(owner, { taskBotId: owner.botId });
    await say(other.id, "mico", "Do you want the blue one?", 3 * 60);
    expect(await recheck(advanced, true)).toEqual({ ok: true });
    // The owner's own edit of an item it was given (here a rename) ends it: never the model's version.
    await system.scratchpadItem.update({ where: { id: item.id }, data: { title: "\u21BA Venue booked by me" } });
    expect(await recheck(advanced)).toEqual({ ok: false, reason: "answered" });
    expect(await recheck(advanced, true)).toEqual({ ok: false, reason: "answered" });
    // The person answers one of the two questions: what the turn holds is out of date, it stops.
    await system.scratchpadItem.update({ where: { id: item.id }, data: { updatedAt: ago(5 * HOUR) } });
    const again = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    if (!again.ok) throw new Error(`not ready: ${again.reason}`);
    expect(await recheck(again.given)).toEqual({ ok: true });
    await say(side.id, "person", "No tags this time", 0);
    expect(await recheck(again.given)).toEqual({ ok: false, reason: "answered" });
    // An item it was given that the owner completed invalidates it too.
    const fresh = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    if (!fresh.ok) throw new Error(`not ready: ${fresh.reason}`);
    await system.scratchpadItem.update({ where: { id: item.id }, data: { status: "done" } });
    expect(await recheck(fresh.given)).toEqual({ ok: false, reason: "answered" });
    // ...and the model's stale edit never reopens it.
    expect(await runAsTenant(tenant(owner), () => updateScratchpadItemFromTool({ prisma: db.prisma }, { ...scopeOf(owner), itemId: item.id, status: "open" }, { openLoopOnly: true, expected: fresh.given.items[0] })))
      .toHaveProperty("error");
    expect((await system.scratchpadItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe("done");
    // The switch turned off in between: never another model call.
    expect(await runAsTenant(tenant(owner), () => recheckOpenLoopsTurn(db.prisma, check, fresh.given, {}, when))).toEqual({ ok: false, reason: "off" });
  });

  /** A claimed check turned into a running run held by worker-1 under fence 1, with its attempt. */
  async function runningCheck(owner: Identity, leaseExpiresAt = new Date(Date.now() + 5 * MINUTE)) {
    const { routine, scheduledAt } = await due(owner);
    const claimed = await claim(owner, { ...routine, timezone: routine.timezone }, scheduledAt);
    const check = (claimed as { run: Parameters<typeof prepareOpenLoopsTurn>[1] & { id: string; taskId: string; threadId: string } }).run;
    await system.run.update({ where: { id: check.id }, data: { status: "running", startedAt: new Date(), leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt } });
    const attempt = await system.attempt.create({ data: { runId: check.id, fence: 1, status: "running" } });
    return { check, attempt };
  }
  const publish = (owner: Identity, check: { id: string; taskId: string; threadId: string }, attemptId: string, stillCurrent?: (tx: Prisma.TransactionClient) => Promise<boolean>) =>
    runAsTenant(tenant(owner), () => finalizeRun(db.prisma, {
      spaceId: owner.spaceId, threadId: check.threadId, botId: owner.botId, runId: check.id, taskId: check.taskId, attemptId,
      leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }],
      privateRun: { requireLiveLease: true, ...(stillCurrent ? { stillCurrent } : {}) },
    }));
  /** The check's own reply in its conversation (the fixture's Mico question lives there too). */
  const posted = async (threadId: string) =>
    (await system.message.findMany({ where: { threadId, role: "bot" }, select: { blocks: true } }))
      .filter((message) => JSON.stringify(message.blocks).includes("Did you book the table?")).length;

  it("publishes only while its lease is live, and withholds the reply when a source changed in the same transaction", async () => {
    for (let round = 0; round < 3; round += 1) {
      const when = new Date(now.getTime() + MINUTE);
      // An expired lease (same owner and fence) publishes nothing and leaves the run to its next holder.
      const late = await provision();
      expect(await update(late, { enabled: true })).toEqual({ ok: true });
      await openQuestion(late);
      const lapsed = await runningCheck(late, new Date(Date.now() - 1_000));
      expect(await publish(late, lapsed.check, lapsed.attempt.id)).toBe(false);
      expect((await system.run.findUniqueOrThrow({ where: { id: lapsed.check.id } })).status).toBe("running");
      expect(await posted(lapsed.check.threadId)).toBe(0);

      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      await openQuestion(owner);

      // The person answers while the publication waits on its locked read: the reply is withheld.
      const { check, attempt } = await runningCheck(owner);
      const ready = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
      if (!ready.ok) throw new Error(`not ready: ${ready.reason}`);
      let answering!: () => void;
      const answerLocked = new Promise<void>((resolve) => { answering = resolve; });
      const answer = system.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${owner.threadId} FOR UPDATE`;
        answering();
        await new Promise((resolve) => setTimeout(resolve, 400));
        await say(owner.threadId, "person", "Yes, booked", 0, {}, tx as unknown as PrismaClient);
      }, { timeout: 10_000 });
      await answerLocked;
      const result = await publish(owner, check, attempt.id, (tx) =>
        recheckOpenLoopsTurn(tx as unknown as PrismaClient, check, ready.given, on, when, { lock: true }).then((turn) => turn.ok));
      await answer;
      expect(result).toMatchObject({ withheld: true });
      expect(await posted(check.threadId)).toBe(0);
      expect((await system.run.findUniqueOrThrow({ where: { id: check.id } })).status).toBe("completed");
    }
  });

  it("publishes when every source is still as it was read", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    await openQuestion(owner);
    const when = new Date(now.getTime() + MINUTE);
    const { check, attempt } = await runningCheck(owner);
    const ready = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
    if (!ready.ok) throw new Error(`not ready: ${ready.reason}`);
    const result = await publish(owner, check, attempt.id, (tx) =>
      recheckOpenLoopsTurn(tx as unknown as PrismaClient, check, ready.given, on, when, { lock: true }).then((turn) => turn.ok));
    expect(result).not.toBe(false);
    expect(result && result.withheld).toBeUndefined();
    expect(await posted(check.threadId)).toBe(1);
  });

  it("writes a private scratchpad change only inside a transaction that holds the live lease (five times, under a racing takeover)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      const { check } = await runningCheck(owner);
      const lease = { runId: check.id, leaseOwner: "worker-1", leaseFence: 1 };
      const takeover = () => system.run.updateMany({ where: { id: check.id, leaseFence: 1 }, data: { leaseOwner: "worker-2", leaseFence: 2 } });
      // The write holds the run's row: a takeover that starts meanwhile waits for it to commit.
      let held!: () => void;
      const holding = new Promise<void>((resolve) => { held = resolve; });
      let committedAt = 0;
      const write = runAsTenant(tenant(owner), () => db.prisma.$transaction(async (tx) => {
        const live = await holdsLiveRunLease(tx, lease);
        held();
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (live) await tx.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Call the venue", status: "open", notes: "" } });
        return live;
      }, { timeout: 10_000 })).then((live) => { committedAt = Date.now(); return live; });
      await holding;
      const taken = await takeover();
      const takenAt = Date.now();
      expect(await write).toBe(true);
      expect(taken.count).toBe(1);
      expect(takenAt).toBeGreaterThanOrEqual(committedAt);
      // After the takeover the former holder writes nothing.
      const late = await runAsTenant(tenant(owner), () => db.prisma.$transaction(async (tx) => {
        if (!(await holdsLiveRunLease(tx, lease))) return false;
        await tx.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Stale", status: "open", notes: "" } });
        return true;
      }));
      expect(late).toBe(false);
      expect(await system.scratchpadItem.count({ where: { botId: owner.botId } })).toBe(1);
      // An expired lease with the same owner and fence is not held either.
      await system.run.update({ where: { id: check.id }, data: { leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt: new Date(Date.now() - 1_000) } });
      expect(await runAsTenant(tenant(owner), () => db.prisma.$transaction((tx) => holdsLiveRunLease(tx, lease)))).toBe(false);
    }
  });

  it("keeps each Mico's day its own: deleting one Mico neither frees nor spends another's", async () => {
    const owner = await provision();
    const leo = await mico(owner);
    for (const who of [owner, leo]) {
      expect(await update(who, { enabled: true })).toEqual({ ok: true });
      await openQuestion(who);
    }
    const first = await due(owner);
    const second = await due(leo);
    // Per Mico, not per person: both Micos get their check the same evening.
    expect(await claim(owner, first.routine, first.scheduledAt)).toMatchObject({ run: expect.anything() });
    expect(await claim(leo, second.routine, second.scheduledAt)).toMatchObject({ run: expect.anything() });

    const bot = await system.bot.findUniqueOrThrow({ where: { id: leo.botId } });
    const context = { operationId: randomUUID(), traceId: randomUUID(), spaceId: leo.spaceId, userId: leo.userId, botId: leo.botId, signal: new AbortController().signal };
    await runAsTenant(tenant(leo), () => destroyBot({ ...deps(), sandbox: {} as never, home: {} as never } as never, { ...bot, archivedAt: null }, context, { deleteMemories: true }));
    expect(await system.bot.count({ where: { id: leo.botId } })).toBe(0);
    expect(await system.routine.count({ where: { botId: leo.botId } })).toBe(0);
    expect(await checkRuns(leo.botId)).toHaveLength(0);
    // The first Mico's day is still spent, and its record untouched.
    const later = new Date(now.getTime() + 20 * MINUTE);
    expect(await gate(owner, first.routine, later)).toEqual({ run: false, reason: "same_day" });
    expect(await prefsOf(owner.botId)).toMatchObject({ openLoops: { lastAt: now.toISOString() } });
  });

  it("pays only from a wallet in Credit mode with Credits left after expired lots", async () => {
    const owner = await provision();
    const available = () => runAsTenant(tenant(owner), () => openLoopsCreditsAvailable(db.prisma, tenant(owner), now));
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: owner.spaceId }, select: { organizationId: true } });
    await system.modelCreditAccount.deleteMany({ where: { organizationId } });
    expect(await available()).toBe(false);
    await system.modelCreditAccount.create({ data: { organizationId, mode: "credits", balanceMicros: 300_000n } });
    expect(await available()).toBe(true);
    await system.modelCreditLot.create({ data: { id: randomUUID(), organizationId, amountMicros: 300_000n, availableMicros: 300_000n, expiresAt: ago(HOUR) } });
    expect(await available()).toBe(false);
    await system.modelCreditAccount.update({ where: { organizationId }, data: { mode: "byok" } });
    expect(await available()).toBe(false);
  });

  describe("topics left open: review fixes (R2)", () => {
    const topicTitle = "\u21BA~ Router drops: reset not tried";
    /** An owner with the check on, one topic 13 hours old (or `age`), and the check's turn as handed over. */
    async function topicTurn(age = 13 * HOUR, at = new Date(now.getTime() + MINUTE)) {
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      const topic = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "Asked on Monday.", updatedAt: ago(age) } });
      const { check, attempt } = await runningCheck(owner);
      const ready = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, at));
      if (!ready.ok) throw new Error(`not ready: ${ready.reason}`);
      return { owner, topic, check, attempt, ready, at };
    }
    const topicsOf = (given: OpenLoopsGiven) => given.items.filter((item) => given.topics?.some((topic) => topic.id === item.id));
    const notesOf = async (id: string) => (await system.scratchpadItem.findUniqueOrThrow({ where: { id } })).notes;
    const markForgotten = async (owner: Identity, action: "done" | "not_useful", at = now) => {
      const [entry] = (await runAsTenant(tenant(owner), () => collectNeedsYou(db.prisma, tenant(owner), at))).items.filter((one) => one.kind === "forgotten" && one.botId === owner.botId);
      expect(entry).toBeDefined();
      expect(await runAsTenant(tenant(owner), () =>
        updateNeedsYouItem(db.prisma, tenant(owner), { key: entry!.key, since: entry!.since, action, kind: entry!.kind, count: entry!.count }, at))).toEqual({ changed: true });
    };

    it("records the reminder in the publication's own transaction, under the live lease, and only when it is posted (finding 1, five rounds)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      for (let round = 0; round < 5; round += 1) {
        const { owner, topic, check, attempt, ready, at } = await topicTurn();
        const publishWith = (stillCurrent?: (tx: Prisma.TransactionClient) => Promise<boolean>) =>
          runAsTenant(tenant(owner), () => finalizeRun(db.prisma, {
            spaceId: owner.spaceId, threadId: check.threadId, botId: owner.botId, runId: check.id, taskId: check.taskId, attemptId: attempt.id,
            leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }],
            privateRun: {
              requireLiveLease: true,
              ...(stillCurrent ? { stillCurrent } : {}),
              afterPublish: (tx: Prisma.TransactionClient) =>
                recordOpenLoopReminders(tx as unknown as PrismaClient, scopeOf(owner), topicsOf(ready.given), at),
            },
          }));
        // Two workers try to publish the same run at once, while the lease is taken over: whatever wins,
        // the reminder exists exactly when the reply was posted.
        const takeover = round % 2 === 0
          ? system.run.updateMany({ where: { id: check.id, leaseFence: 1 }, data: { leaseOwner: "worker-2", leaseFence: 2 } })
          : Promise.resolve({ count: 0 });
        const [first, second, taken] = await Promise.all([publishWith(), publishWith(), takeover]);
        const published = [first, second].filter((result) => result && !result.withheld).length;
        expect(published).toBeLessThanOrEqual(1);
        expect(await posted(check.threadId)).toBe(published);
        expect(await notesOf(topic.id)).toBe(published ? `Asked on Monday.\n\u21BA reminded ${at.toISOString()} (1)` : "Asked on Monday.");
        if (taken.count === 0) expect(published).toBe(1);
      }

      // An expired lease posts nothing and records nothing.
      const lapsed = await topicTurn();
      await system.run.update({ where: { id: lapsed.check.id }, data: { leaseExpiresAt: new Date(Date.now() - 1_000) } });
      let called = 0;
      expect(await runAsTenant(tenant(lapsed.owner), () => finalizeRun(db.prisma, {
        spaceId: lapsed.owner.spaceId, threadId: lapsed.check.threadId, botId: lapsed.owner.botId, runId: lapsed.check.id, taskId: lapsed.check.taskId,
        attemptId: lapsed.attempt.id, leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }],
        privateRun: { requireLiveLease: true, afterPublish: async () => { called += 1; return true; } },
      }))).toBe(false);
      expect(called).toBe(0);

      // A withheld reply (a source changed) records nothing either.
      const changed = await topicTurn();
      await system.scratchpadItem.update({ where: { id: changed.topic.id }, data: { title: "\u21BA~ Router drops: reset tried", updatedAt: new Date() } });
      let withheldCalls = 0;
      const withheld = await runAsTenant(tenant(changed.owner), () => finalizeRun(db.prisma, {
        spaceId: changed.owner.spaceId, threadId: changed.check.threadId, botId: changed.owner.botId, runId: changed.check.id, taskId: changed.check.taskId,
        attemptId: changed.attempt.id, leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }],
        privateRun: {
          requireLiveLease: true,
          stillCurrent: (tx) => recheckOpenLoopsTurn(tx as unknown as PrismaClient, changed.check, changed.ready.given, on, changed.at, { lock: true }).then((turn) => turn.ok),
          afterPublish: async () => { withheldCalls += 1; return true; },
        },
      }));
      expect(withheld).toMatchObject({ withheld: true });
      expect(withheldCalls).toBe(0);
    });

    it("records one reminder per delivery: a repeat with the same version changes nothing, and the old version is no longer current (finding 2)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const { owner, topic, check, ready, at } = await topicTurn();
      const record = (when: Date) => runAsTenant(tenant(owner), () => recordOpenLoopReminders(db.prisma, scopeOf(owner), topicsOf(ready.given), when));
      expect(await record(at)).toBe(true);
      expect(await record(at)).toBe(false);
      expect(await record(new Date(at.getTime() + HOUR))).toBe(false);
      expect(await notesOf(topic.id)).toBe(`Asked on Monday.\n\u21BA reminded ${at.toISOString()} (1)`);
      // The version handed over before the reminder is no longer what the item is.
      expect(await runAsTenant(tenant(owner), () => recheckOpenLoopsTurn(db.prisma, check, ready.given, on, new Date(at.getTime() + MINUTE)))).toEqual({ ok: false, reason: "answered" });
    });

    it("never records a third reminder, even from a snapshot that still says two", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      const at = new Date(now.getTime() + MINUTE);
      const twice = `\u21BA reminded ${ago(3 * DAY).toISOString()} (1)`.replace("(1)", "(2)");
      const row = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: twice, updatedAt: ago(13 * HOUR) } });
      const snapshot = { id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt, notes: row.notes };
      expect(await runAsTenant(tenant(owner), () => recordOpenLoopReminders(db.prisma, scopeOf(owner), [snapshot], at))).toBe(false);
      expect(await notesOf(row.id)).toBe(twice);
    });

    it("publishes nothing about a topic that stopped being eligible: marked Done, Not useful, or past seven days by one millisecond (finding 7)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      for (const action of ["done", "not_useful"] as const) {
        const { owner, check, ready, at } = await topicTurn();
        await markForgotten(owner, action, at);
        expect(await runAsTenant(tenant(owner), () => recheckOpenLoopsTurn(db.prisma, check, ready.given, on, new Date(at.getTime() + MINUTE)))).toMatchObject({ ok: false });
        expect(await runAsTenant(tenant(owner), () => recordOpenLoopReminders(db.prisma, scopeOf(owner), topicsOf(ready.given), at))).toBe(false);
      }
      // Exactly seven days old when handed over; one millisecond later it is ignored.
      const edge = await topicTurn(7 * DAY, now);
      const later = new Date(now.getTime() + 1);
      expect(await runAsTenant(tenant(edge.owner), () => recheckOpenLoopsTurn(db.prisma, edge.check, edge.ready.given, on, later))).toMatchObject({ ok: false });
      expect(await runAsTenant(tenant(edge.owner), () => recordOpenLoopReminders(db.prisma, scopeOf(edge.owner), topicsOf(edge.ready.given), later))).toBe(false);
      expect(await notesOf(edge.topic.id)).toBe("Asked on Monday.");
    });

    it("finds an eligible topic behind more than fifty that were already reminded (finding 9)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      const reminded = `\u21BA reminded ${ago(2 * HOUR).toISOString()} (1)`;
      await system.scratchpadItem.createMany({ data: Array.from({ length: 60 }, (_, index) => ({
        ...scopeOf(owner), title: `\u21BA~ Old ${index}`, status: "open", notes: reminded, updatedAt: ago(20 * HOUR + index * MINUTE),
      })) });
      const fresh = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      const work = await runAsTenant(tenant(owner), () => openLoopsWork(db.prisma, scopeOf(owner), now));
      expect(work.topics.map((item) => item.id)).toEqual([fresh.id]);
      expect(work.gate).toEqual({ run: true });
    });

    it("reads the person's Done on this Mico's own entry, whatever other Micos have and with the switch passed in (finding 10)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      await markForgotten(owner, "done");
      const eligible = (env?: Record<string, string | undefined>) =>
        runAsTenant(tenant(owner), () => eligibleTopicItems(db.prisma, scopeOf(owner), now, ...(env ? [env] : [])));
      expect(await eligible()).toEqual([]);
      // Two hundred other Micos with older forgotten items fill the list's own bound.
      const others = Array.from({ length: 201 }, () => randomUUID());
      await system.bot.createMany({ data: others.map((id, index) => ({ id, userId: owner.userId, spaceId: owner.spaceId, name: `Other ${index}`, color: "ink" })) });
      await system.scratchpadItem.createMany({ data: others.map((botId) => ({ spaceId: owner.spaceId, userId: owner.userId, botId, title: "\u21BA Q", status: "open", notes: "", updatedAt: ago(20 * HOUR) })) });
      expect(await eligible()).toEqual([]);
      // The switch the caller passes decides, not the process environment.
      vi.unstubAllEnvs();
      expect(await eligible(on)).toEqual([]);
    });

    describe("fix cycle 2", () => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      type Turn = Awaited<ReturnType<typeof topicTurn>>;
      /** The publication as the executor composes it: the publication's own re-check (at the fixture's clock) and the record with the terminal write's instant. */
      const inlinePublication = (t: Turn, ids: string[], recordAt?: (now: Date) => Date) => ({
        requireLiveLease: true as const,
        stillCurrent: (tx: Prisma.TransactionClient) => recheckOpenLoopsTurn(tx as unknown as PrismaClient, t.check, t.ready.given, on, t.at, { lock: true }).then((turn) => turn.ok),
        afterPublish: (tx: Prisma.TransactionClient, now?: Date) => recordOpenLoopReminders(tx as unknown as PrismaClient, scopeOf(t.owner), t.ready.given.items.filter((item) => ids.includes(item.id)),
          recordAt ? recordAt(now ?? t.at) : (now ?? t.at), on) as unknown as Promise<boolean>,
      });
      const publishTurn = (t: Turn, privateRun: Parameters<typeof finalizeRun>[1]["privateRun"]) =>
        runAsTenant(tenant(t.owner), () => finalizeRun(db.prisma, {
          spaceId: t.owner.spaceId, threadId: t.check.threadId, botId: t.owner.botId, runId: t.check.id, taskId: t.check.taskId, attemptId: t.attempt.id,
          leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }], privateRun,
        }));
      const runOf = (id: string) => system.run.findUniqueOrThrow({ where: { id } });

      it("publishes nothing when it waited for the run's lock past its lease, and publishes once the lock is free in time (A, three rounds)", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        for (let round = 0; round < 3; round += 1) {
          const t = await topicTurn();
          // Another transaction holds the run's row for 950 ms; the lease it commits ends 650 ms after the lock.
          let locked!: (leaseAt: number) => void;
          const held = new Promise<number>((resolve) => { locked = resolve; });
          const holder = system.$transaction(async (tx) => {
            const expiry = Date.now() + 650;
            await tx.$executeRaw`UPDATE runs SET "leaseExpiresAt" = ${new Date(expiry)} WHERE id = ${t.check.id}`;
            locked(expiry);
            await sleep(950);
          }, { timeout: 10_000 });
          const leaseAt = await held;
          const result = await publishTurn(t, inlinePublication(t, [t.topic.id]));
          await holder;
          expect(Date.now()).toBeGreaterThan(leaseAt);
          expect(result).toBe(false);
          expect(await posted(t.check.threadId)).toBe(0);
          expect(await notesOf(t.topic.id)).toBe("Asked on Monday.");
          expect((await runOf(t.check.id)).status).toBe("running");
        }
        // The same wait inside a live lease publishes and records.
        const t = await topicTurn();
        let locked!: () => void;
        const held = new Promise<void>((resolve) => { locked = resolve; });
        const holder = system.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM runs WHERE id = ${t.check.id} FOR UPDATE`;
          locked();
          await sleep(300);
        }, { timeout: 10_000 });
        await held;
        const result = await publishTurn(t, inlinePublication(t, [t.topic.id]));
        await holder;
        expect(result && result.withheld).toBeFalsy();
        expect(await posted(t.check.threadId)).toBe(1);
        expect(await notesOf(t.topic.id)).toMatch(/^Asked on Monday\.\n\u21BA reminded \S+ \(1\)$/);
      });

      it("rolls the whole publication back when a named topic was marked Done during it or passed seven days by a millisecond (B)", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        for (const action of ["done", "not_useful"] as const) {
          const t = await topicTurn();
          const publication = inlinePublication(t, [t.topic.id]);
          const record = publication.afterPublish;
          const result = await publishTurn(t, {
            ...publication,
            afterPublish: async (tx, now) => {
              await markForgotten(t.owner, action, t.at);
              return record(tx, now);
            },
          });
          expect(result, action).toMatchObject({ withheld: true });
          expect(await posted(t.check.threadId), action).toBe(0);
          expect(await notesOf(t.topic.id), action).toBe("Asked on Monday.");
          expect(await runOf(t.check.id), action).toMatchObject({ status: "completed", quiet: true });
        }
        // Exactly seven days old when handed over; recorded one millisecond later.
        const edge = await topicTurn(7 * DAY, now);
        const result = await publishTurn(edge, inlinePublication(edge, [edge.topic.id], () => new Date(edge.at.getTime() + 1)));
        expect(result).toMatchObject({ withheld: true });
        expect(await posted(edge.check.threadId)).toBe(0);
        expect(await notesOf(edge.topic.id)).toBe("Asked on Monday.");
      });

      it("serializes with a Done that is being written: the publication waits for it, sees it and posts nothing (B, three rounds)", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        for (let round = 0; round < 3; round += 1) {
          const t = await topicTurn();
          const [entry] = (await runAsTenant(tenant(t.owner), () => collectNeedsYou(db.prisma, tenant(t.owner), t.at))).items.filter((one) => one.kind === "forgotten" && one.botId === t.owner.botId);
          expect(entry).toBeDefined();
          let written!: () => void;
          const holding = new Promise<void>((resolve) => { written = resolve; });
          // The person's Done: written, then its transaction (and the person's lock) held a while.
          const slow = new Proxy(db.prisma, {
            get(target, property) {
              if (property !== "$transaction") return Reflect.get(target, property, target);
              return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction(async (tx) => {
                const value = await fn(tx);
                written();
                await sleep(400);
                return value;
              }, { timeout: 10_000 });
            },
          }) as PrismaClient;
          const done = runAsTenant(tenant(t.owner), () => updateNeedsYouItem(slow, tenant(t.owner), { key: entry!.key, since: entry!.since, action: "done", kind: entry!.kind, count: entry!.count }, t.at));
          await holding;
          const result = await publishTurn(t, inlinePublication(t, [t.topic.id]));
          expect(await done).toEqual({ changed: true });
          expect(result).toMatchObject({ withheld: true });
          expect(await posted(t.check.threadId)).toBe(0);
          expect(await notesOf(t.topic.id)).toBe("Asked on Monday.");
        }
      });

      it("keeps a reminder confirmed between a Mico tool's read and its write (C2, three rounds)", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        for (let round = 0; round < 3; round += 1) {
          const t = await topicTurn();
          let first = true;
          const delegate = db.prisma.scratchpadItem;
          const interleaved = { scratchpadItem: {
            findFirst: async (args: Parameters<typeof delegate.findFirst>[0]) => {
              const snapshot = await delegate.findFirst(args);
              if (first) {
                first = false;
                // The evening check publishes and records its reminder right after the tool read the item.
                const result = await finalizeRun(db.prisma, {
                  spaceId: t.owner.spaceId, threadId: t.check.threadId, botId: t.owner.botId, runId: t.check.id, taskId: t.check.taskId, attemptId: t.attempt.id,
                  leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Did you book the table?" }], privateRun: inlinePublication(t, [t.topic.id]),
                });
                expect(result && result.withheld).toBeFalsy();
              }
              return snapshot;
            },
            updateManyAndReturn: (args: Parameters<typeof delegate.updateManyAndReturn>[0]) => delegate.updateManyAndReturn(args),
          } };
          const edit = await runAsTenant(tenant(t.owner), () => updateScratchpadItemFromTool({ prisma: interleaved as never }, { ...scopeOf(t.owner), itemId: t.topic.id, notes: "New detail." }));
          expect(edit).toHaveProperty("item");
          expect(await posted(t.check.threadId)).toBe(1);
          expect(await notesOf(t.topic.id)).toMatch(/^New detail\.\n\u21BA reminded \S+ \(1\)$/);
        }
      });

      it("keeps every note within 4,000 characters, never splits a character, and keeps no line once the person renamed the topic (C3, C4)", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        const t = await topicTurn();
        const long = `${"a".repeat(3_958)}\u{1F600}${"b".repeat(40)}`;
        await system.scratchpadItem.update({ where: { id: t.topic.id }, data: { notes: long, updatedAt: t.topic.updatedAt } });
        const given = { ...t.ready.given, items: t.ready.given.items.map((item) => (item.id === t.topic.id ? { ...item, notes: long } : item)) };
        const result = await publishTurn(t, inlinePublication({ ...t, ready: { ...t.ready, given } }, [t.topic.id]));
        expect(result && result.withheld).toBeFalsy();
        const stored = await notesOf(t.topic.id);
        expect(stored.length).toBeLessThanOrEqual(4_000);
        expect(stored).not.toContain("\uFFFD");
        expect(stored.startsWith(`${"a".repeat(3_958)}…\n\u21BA reminded `)).toBe(true);
        // The person renames it to a question: a Mico's 4,000-character note keeps no line and stays within the limit.
        await system.scratchpadItem.update({ where: { id: t.topic.id }, data: { title: "\u21BA Question" } });
        const edit = await runAsTenant(tenant(t.owner), () => updateScratchpadItemFromTool({ prisma: db.prisma }, { ...scopeOf(t.owner), itemId: t.topic.id, notes: "y".repeat(4_000) }));
        expect(edit).toHaveProperty("item");
        expect(await notesOf(t.topic.id)).toBe("y".repeat(4_000));
      });

      it("composes the executor's publication: it records with the terminal write's instant, and withholds everything when a named topic cannot be recorded", async () => {
        vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
        const steps = (t: Turn) => ({ recheck: ((tx, run, given, env, _now, options) => recheckOpenLoopsTurn(tx, run, given, env, t.at, options)) as typeof recheckOpenLoopsTurn });
        const t = await topicTurn();
        const before = Date.now();
        const result = await publishTurn(t, openLoopsPublication(t.check, () => t.ready.given, [t.topic.id], on, steps(t)));
        expect(result && result.withheld).toBeFalsy();
        const stamped = /reminded (\S+) \(1\)$/.exec(await notesOf(t.topic.id))?.[1];
        expect(Date.parse(stamped!)).toBeGreaterThanOrEqual(before);
        expect((await runOf(t.check.id)).completedAt?.toISOString()).toBe(stamped);
        // A named topic the turn does not hold: nothing is posted.
        const missing = await topicTurn();
        expect(await publishTurn(missing, openLoopsPublication(missing.check, () => missing.ready.given, [missing.topic.id, "not-held"], on, steps(missing))))
          .toMatchObject({ withheld: true });
        expect(await posted(missing.check.threadId)).toBe(0);
      });
    });

    it("stores the current instructions on every check run, whatever prompt it was given (finding 5)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      await openQuestion(owner);
      const { routine, scheduledAt } = await due(owner);
      await system.routine.update({ where: { id: routine.id }, data: { prompt: "An older wording of the check" } });
      const claimed = await claim(owner, { ...routine, timezone: routine.timezone }, scheduledAt);
      const scheduled = (claimed as { run: { taskId: string } }).run;
      expect((await system.task.findUniqueOrThrow({ where: { id: scheduled.taskId } })).prompt).toBe(OPEN_LOOPS_PROMPT);
      const pressed = await manual(owner);
      if (!pressed.ok || !pressed.runId) throw new Error("Run now did not start");
      const run = await system.run.findUniqueOrThrow({ where: { id: pressed.runId }, select: { taskId: true } });
      expect((await system.task.findUniqueOrThrow({ where: { id: run.taskId } })).prompt).toBe(OPEN_LOOPS_PROMPT);
    });
  });
});
