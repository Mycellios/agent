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
  ensureOpenLoopsRoutine,
  evaluateOpenLoops,
  openLoopsCreditsAvailable,
  openLoopsStatus,
  prepareOpenLoopsTurn,
  openLoopsWork,
  OPEN_LOOPS_MANUAL_OVERLAP_MS,
  queueManualOpenLoops,
  recheckOpenLoopsTurn,
  realignOpenLoopsTimezone,
  staleOpenLoopItems,
  updateOpenLoops,
  type OpenLoopsGiven,
} from "./open-loops.js";
import { ensurePendingReviewRoutine } from "./pending-review.js";
import { MAX_ACTIVE_ROUTINES_PER_BOT } from "./schedule-tools.js";
import { listScratchpadItemsFromTool, updateScratchpadItemFromTool } from "./scratchpad-tools.js";
import { classifyManagedRoutineRun } from "./proactive-look.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

type Identity = { userId: string; spaceId: string; botId: string; threadId: string };
const on = { MYCELLIOS_OPEN_LOOPS: "true" };
/** The operator turned the feature off (unset is on by default). */
const switchedOff = { MYCELLIOS_OPEN_LOOPS: "false" };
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
    const off = await realign(switchedOff);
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
    vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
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

  it("is turned on only by its owner with a time zone, never rewrites unreadable preferences, and reports each state", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true }, switchedOff)).toEqual({ ok: false, code: "off" });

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
    expect(await update(owner, { enabled: false }, switchedOff)).toEqual({ ok: true });
    expect((await routineOf(owner)).active).toBe(false);
    expect(await status(owner, switchedOff)).toMatchObject({ available: false, enabled: false });
  });

  it("is on by default for a Mico with nothing saved: made with its first open loop, quiet and free with nothing open, and a saved off always wins", async () => {
    const unset = {};
    const owner = await provision();
    const ensure = (who: Identity) => runAsTenant(tenant(who), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(who), unset, now));
    // Nothing saved, switch unset: on at the default hour, not made yet.
    expect((await prefsOf(owner.botId))?.openLoops).toBeUndefined();
    expect(await status(owner, unset)).toMatchObject({ available: true, enabled: true, hour: 19, timezone: "Europe/Madrid", pausedReason: null, routineId: null, nextRunAt: null });
    // The first open loop makes it (twice at once: one routine), with the default hour and its record.
    await Promise.all([ensure(owner), ensure(owner)]);
    const routine = await routineOf(owner);
    expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } })).toBe(1);
    expect(routine).toMatchObject({ threadId: owner.threadId, timezone: "Europe/Madrid", active: true, createdByTokenId: null });
    expect(routine.crons).toEqual([expect.stringMatching(/^\d{1,2} 19 \* \* \*$/)]);
    expect((await prefsOf(owner.botId))?.openLoops).toEqual({ enabled: true, hour: 19, since: now.toISOString() });
    expect(await status(owner, unset)).toMatchObject({ enabled: true, routineId: routine.id });
    // Nothing open: the evening gate and Run now end before any model turn, and nothing is queued.
    const evaluateUnset = () => runAsTenant(tenant(owner), async () => {
      const bot = await db.prisma.bot.findUniqueOrThrow({ where: { id: owner.botId }, select: { micoPreferences: true } });
      return evaluateOpenLoops(db.prisma, { id: routine.id, spaceId: owner.spaceId, userId: owner.userId, botId: owner.botId, timezone: routine.timezone }, bot.micoPreferences, unset, now);
    });
    expect(await evaluateUnset()).toEqual({ run: false, reason: "nothing" });
    expect(await runAsTenant(tenant(owner), () => queueManualOpenLoops(db.prisma, { scope: scopeOf(owner), threadId: owner.threadId, env: unset, now })))
      .toEqual({ ok: true, runId: null, created: false, nothing: true });
    expect(await checkRuns(owner.botId)).toEqual([]);
    // Something open: the same default check runs.
    await openQuestion(owner);
    expect(await evaluateUnset()).toEqual({ run: true });

    // A routine the owner deleted stays deleted: the record exists, so nothing is made again.
    await system.routine.delete({ where: { id: routine.id } });
    expect(await ensure(owner)).toEqual({ ok: true });
    expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } })).toBe(0);
    expect(await status(owner, unset)).toMatchObject({ enabled: false });

    // A saved off always wins: the first open loop makes nothing.
    const leo = await mico(owner);
    expect(await update(leo, { enabled: false }, unset)).toEqual({ ok: true });
    expect((await prefsOf(leo.botId))?.openLoops).toEqual({ enabled: false, hour: 19 });
    expect(await status(leo, unset)).toMatchObject({ enabled: false, routineId: null });
    expect(await ensure(leo)).toEqual({ ok: true });
    expect(await system.routine.count({ where: { botId: leo.botId } })).toBe(0);
    expect((await prefsOf(leo.botId))?.openLoops).toEqual({ enabled: false, hour: 19 });

    // Choosing an hour on a Mico with nothing saved makes it at that hour.
    const ana = await mico(owner);
    expect(await update(ana, { hour: 21 }, unset)).toEqual({ ok: true });
    expect((await routineOf(ana)).crons).toEqual([expect.stringMatching(/^\d{1,2} 21 \* \* \*$/)]);
    expect((await prefsOf(ana.botId))?.openLoops).toEqual({ enabled: true, hour: 21, since: now.toISOString() });

    // Without a time zone or with a CLI engine: shown on but paused, and nothing is written or made.
    const nowhere = await provision(null);
    expect(await status(nowhere, unset)).toMatchObject({ enabled: true, pausedReason: "no_timezone", nextRunAt: null });
    expect(await ensure(nowhere)).toEqual({ ok: false, code: "no_timezone" });
    expect((await prefsOf(nowhere.botId))?.openLoops).toBeUndefined();
    expect(await system.routine.count({ where: { botId: nowhere.botId } })).toBe(0);
    const cli = await mico(owner);
    await system.bot.update({ where: { id: cli.botId }, data: { agentEngine: "claude" } });
    expect(await status(cli, unset)).toMatchObject({ enabled: true, pausedReason: "engine" });
    expect(await ensure(cli)).toEqual({ ok: false, code: "engine" });
    expect(await system.routine.count({ where: { botId: cli.botId } })).toBe(0);

    // The operator turned it off: nothing is made.
    const late = await mico(owner);
    expect(await runAsTenant(tenant(late), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(late), switchedOff, now))).toEqual({ ok: false, code: "off" });
    expect(await system.routine.count({ where: { botId: late.botId } })).toBe(0);
  });

  it("never passes the per-Mico routine limit when its pending review and its evening check are made at the same time (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      // One free slot left: 49 active ordinary routines.
      await system.routine.createMany({ data: Array.from({ length: MAX_ACTIVE_ROUTINES_PER_BOT - 1 }, (_, index) => ({
        spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, threadId: owner.threadId,
        name: `Routine ${index}`, prompt: "fixture", crons: ["0 9 * * *"], timezone: "Europe/Madrid", active: true,
      })) });
      const [review, loops] = await Promise.all([
        runAsTenant(tenant(owner), () => ensurePendingReviewRoutine(deps() as never, { ...scopeOf(owner), threadId: owner.threadId }, {}, now)),
        runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), {}, now)),
      ]);
      expect(await system.routine.count({ where: { botId: owner.botId, active: true } })).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
      // Exactly one of the two took the last slot; the other was refused without leaving a row.
      const made = [review === "created", loops.ok && await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } }) === 1];
      expect(made.filter(Boolean)).toHaveLength(1);
      expect(await system.routine.count({ where: { botId: owner.botId } })).toBe(MAX_ACTIVE_ROUTINES_PER_BOT);
    }
  });

  it("reports a check it cannot make yet (no free routine slot) as paused, and refuses a Mico whose model lives on its PC before making or queueing anything", async () => {
    const unset = {};
    const owner = await provision();
    await system.routine.createMany({ data: Array.from({ length: MAX_ACTIVE_ROUTINES_PER_BOT }, (_, index) => ({
      spaceId: owner.spaceId, botId: owner.botId, userId: owner.userId, threadId: owner.threadId,
      name: `Routine ${index}`, prompt: "fixture", crons: ["0 9 * * *"], timezone: "Europe/Madrid", active: true,
    })) });
    // On by default, but the routine cannot be made: the screen says so instead of on and running.
    expect(await status(owner, unset)).toMatchObject({ enabled: true, pausedReason: "routine_limit", routineId: null, nextRunAt: null });
    expect(await runAsTenant(tenant(owner), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(owner), unset, now))).toMatchObject({ ok: false, code: "failed" });
    expect(await system.routine.count({ where: { botId: owner.botId, createdByTokenName: OPEN_LOOPS_SOURCE } })).toBe(0);
    // A slot frees up: no longer paused.
    const one = await system.routine.findFirstOrThrow({ where: { botId: owner.botId } });
    await system.routine.update({ where: { id: one.id }, data: { active: false } });
    expect(await status(owner, unset)).toMatchObject({ enabled: true, pausedReason: null });

    // A Pi Mico whose model lives on its PC: shown paused for its engine, never made, never queued.
    const local = await mico(owner);
    await system.bot.update({ where: { id: local.botId }, data: { modelProvider: "device", modelId: "qwen3-4b" } });
    expect(await status(local, unset)).toMatchObject({ enabled: true, pausedReason: "engine" });
    expect(await runAsTenant(tenant(local), () => ensureOpenLoopsRoutine(deps() as never, scopeOf(local), unset, now))).toEqual({ ok: false, code: "engine" });
    expect(await update(local, { hour: 20 }, unset)).toEqual({ ok: false, code: "engine" });
    expect(await system.routine.count({ where: { botId: local.botId } })).toBe(0);
    // Its routine made earlier (before the model moved to the PC): Run now queues nothing.
    await system.bot.update({ where: { id: local.botId }, data: { modelProvider: null, modelId: null } });
    expect(await update(local, { enabled: true }, unset)).toEqual({ ok: true });
    await system.bot.update({ where: { id: local.botId }, data: { modelProvider: "device", modelId: "qwen3-4b" } });
    await openQuestion(local);
    expect(await manual(local)).toEqual({ ok: false, code: "engine" });
    expect(await checkRuns(local.botId)).toEqual([]);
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

  it("returns the original manual check for a repeated client request even after another check", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    await openQuestion(owner);
    const press = (clientNonce: string, at: Date) =>
      runAsTenant(tenant(owner), () =>
        queueManualOpenLoops(db.prisma, {
          scope: scopeOf(owner),
          threadId: owner.threadId,
          env: on,
          now: at,
          clientNonce,
        }),
      );
    const nonce = "routine-mention:trial:one";
    const concurrent = await Promise.all([press(nonce, now), press(nonce, now)]);
    const first = concurrent.find((result) => result.ok && result.created);
    if (!first?.ok || !first.runId) throw new Error("no first check");
    expect(concurrent).toContainEqual({ ...first, created: false });
    const [saved] = await checkRuns(owner.botId);
    expect(saved?.clientNonce).not.toContain(nonce);
    expect(saved?.clientNonce?.endsWith(":manual")).toBe(true);
    const end = new Date(now.getTime() + 1_000);
    await system.run.update({
      where: { id: first.runId },
      data: { status: "completed", completedAt: end },
    });
    const later = new Date(end.getTime() + OPEN_LOOPS_MANUAL_OVERLAP_MS + 1_000);
    const second = await press("routine-mention:trial:two", later);
    if (!second.ok || !second.runId || !second.created) throw new Error("no second check");
    expect(second.runId).not.toBe(first.runId);
    expect(await press(nonce, later)).toEqual({ ...first, created: false });
    await system.run.update({
      where: { id: second.runId },
      data: { status: "completed", completedAt: later },
    });
    const after = new Date(later.getTime() + OPEN_LOOPS_MANUAL_OVERLAP_MS + 1_000);
    expect(await press(nonce, after)).toEqual({ ...first, created: false });
    expect(await checkRuns(owner.botId)).toHaveLength(2);
  });

  it("returns the Run now a press overlaps, also one that ended just before or while the press was read, and never a cancelled one", async () => {
    const owner = await provision();
    expect(await update(owner, { enabled: true })).toEqual({ ok: true });
    await openQuestion(owner);
    const asked = await manual(owner);
    if (!asked.ok || !asked.runId) throw new Error("no Run now");
    expect(asked.created).toBe(true);
    // It ends two seconds later, stamped by the worker (its publication commits after that stamp).
    const ended = new Date(now.getTime() + 2_000);
    await system.run.update({ where: { id: asked.runId }, data: { status: "completed", completedAt: ended } });
    const same = { ok: true, runId: asked.runId, created: false, nothing: false };
    // Pressed before it ended, read after: the same turn.
    expect(await manual(owner, new Date(now.getTime() + 1_000))).toEqual(same);
    // Pressed just after it ended (a second click, the worker's clock a little behind): the same turn.
    expect(await manual(owner, new Date(ended.getTime() + OPEN_LOOPS_MANUAL_OVERLAP_MS - 1_000))).toEqual(same);
    // Pressed well after it ended: a new check.
    const later = new Date(ended.getTime() + OPEN_LOOPS_MANUAL_OVERLAP_MS + 1_000);
    // Setup took longer than the window, but the request arrived before completion.
    expect(await runAsTenant(tenant(owner), () => queueManualOpenLoops(db.prisma, {
      scope: scopeOf(owner), threadId: owner.threadId, env: on, pressedAt: now, now: later,
    }))).toEqual(same);
    const next = await manual(owner, later);
    expect(next).toMatchObject({ ok: true, created: true });
    if (!next.ok || !next.runId) throw new Error("no second Run now");
    // The person cancels it and presses again at once: another check, never the cancelled run.
    await system.run.update({ where: { id: next.runId }, data: { status: "cancelled", completedAt: later } });
    const again = await manual(owner, new Date(later.getTime() + 1_000));
    expect(again).toMatchObject({ ok: true, created: true });
    expect(again.ok && again.runId).not.toBe(next.runId);
  });

  it("makes one turn of a press made while the Run now it overlaps is being published, even when its first read comes after that commit (five times)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      // A topic left open five hours ago (real time: the press below uses the real clock).
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Return the call", status: "open", notes: "", updatedAt: new Date(Date.now() - 5 * HOUR) } });
      const first = await runAsTenant(tenant(owner), () => queueManualOpenLoops(db.prisma, { scope: scopeOf(owner), threadId: owner.threadId, env: on }));
      if (!first.ok || !first.runId) throw new Error("no Run now");
      expect(first.created).toBe(true);
      const check = await system.run.update({ where: { id: first.runId }, data: {
        status: "running", startedAt: new Date(), leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 5 * MINUTE),
      } });
      const attempt = await system.attempt.create({ data: { runId: check.id, fence: 1, status: "running" } });
      // The second press starts during the publication; its first run read is held until that has committed.
      let pressed: Promise<Awaited<ReturnType<typeof queueManualOpenLoops>>> | undefined;
      let reading!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => { reading = resolve; });
      const committed = new Promise<void>((resolve) => { release = resolve; });
      const delayed = new Proxy(db.prisma, { get(client, key) {
        if (key !== "run") return Reflect.get(client, key);
        return { ...client.run, findFirst: async (query: Parameters<PrismaClient["run"]["findFirst"]>[0]) => {
          reading();
          await committed;
          return client.run.findFirst(query);
        } };
      } });
      const finished = await runAsTenant(tenant(owner), () => finalizeRun(db.prisma, {
        spaceId: owner.spaceId, threadId: check.threadId, botId: owner.botId, runId: check.id, taskId: check.taskId, attemptId: attempt.id,
        leaseOwner: "worker-1", leaseFence: 1, outcome: "completed", blocks: [{ kind: "text", text: "Call back?" }],
        privateRun: { requireLiveLease: true, stillCurrent: async () => {
          pressed = runAsTenant(tenant(owner), () => queueManualOpenLoops(delayed as PrismaClient, { scope: scopeOf(owner), threadId: owner.threadId, env: on }));
          await reached;
          return true;
        } },
      }));
      release();
      expect(finished).toBeTruthy();
      expect(await pressed).toEqual({ ok: true, runId: first.runId, created: false, nothing: false });
      expect(await checkRuns(owner.botId)).toHaveLength(1);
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
    expect(await runAsTenant(tenant(owner), () => recheckOpenLoopsTurn(db.prisma, check, fresh.given, switchedOff, when))).toEqual({ ok: false, reason: "off" });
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

  describe("topics left open", () => {
    const topicTitle = "\u21BA~ Router drops: reset not tried";
    const topicsOf = (owner: Identity, at = now) => runAsTenant(tenant(owner), () => eligibleTopicItems(db.prisma, scopeOf(owner), at));
    const forgottenEntries = async (owner: Identity, at = now) =>
      (await runAsTenant(tenant(owner), () => collectNeedsYou(db.prisma, tenant(owner), at))).items.filter((one) => one.kind === "forgotten" && one.botId === owner.botId);
    const markForgotten = async (owner: Identity, action: "done" | "not_useful", at = now) => {
      const [entry] = await forgottenEntries(owner, at);
      expect(entry).toBeDefined();
      expect(await runAsTenant(tenant(owner), () =>
        updateNeedsYouItem(db.prisma, tenant(owner), { key: entry!.key, since: entry!.since, action, kind: entry!.kind, count: entry!.count }, at))).toEqual({ changed: true });
    };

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
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "false");
      expect(await list()).toEqual([
        [leo.botId, 1, "\u21BA~ Boiler noise: plumber not called"],
        [owner.botId, 1, "\u21BA~ Roof leak: no quote yet"],
      ].sort());

      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      // On: the 13-hour topic and the 4-hour question; the 11-hour topic is too fresh and the 8-day ones are ignored.
      expect(await list()).toEqual([[owner.botId, 2, "\u21BA~ Printer jams: driver not tried"]]);
      // The question path of the check reads only questions and tasks; topics are read on their own.
      expect((await runAsTenant(tenant(owner), () => staleOpenLoopItems(db.prisma, scopeOf(owner), now))).map((row) => row.title)).toEqual(["\u21BA Confirm the venue"]);
      expect((await topicsOf(owner)).map((row) => row.title)).toEqual(["\u21BA~ Printer jams: driver not tried"]);
    });

    it("hands a topic to the check only from 12 hours to just under 48, and keeps it in Needs you until 7 days", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const at = (age: number) => async () => {
        const owner = await provision();
        await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(age) } });
        return { owner, handed: (await topicsOf(owner)).length, listed: (await forgottenEntries(owner)).length };
      };
      expect(await at(12 * HOUR)()).toMatchObject({ handed: 1, listed: 1 });
      expect(await at(47 * HOUR + 59 * MINUTE)()).toMatchObject({ handed: 1, listed: 1 });
      expect(await at(11 * HOUR + 59 * MINUTE)()).toMatchObject({ handed: 0, listed: 0 });
      // Aged out of the check, still in the passive list until 7 days.
      expect(await at(48 * HOUR)()).toMatchObject({ handed: 0, listed: 1 });
      expect(await at(6 * DAY)()).toMatchObject({ handed: 0, listed: 1 });
      expect(await at(8 * DAY)()).toMatchObject({ handed: 0, listed: 0 });
    });

    it("runs the check for an eligible topic with no question chat, and stays quiet at zero cost outside the window, done, parked, Done or Not useful", async () => {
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

      for (const age of [12 * HOUR, 47 * HOUR + 59 * MINUTE]) {
        const eligible = await ready(age);
        expect(await gate(eligible.owner, eligible.routine)).toEqual({ run: true });
      }
      for (const [age, status] of [[11 * HOUR + 59 * MINUTE, "open"], [48 * HOUR, "open"], [3 * DAY, "open"], [13 * HOUR, "done"], [13 * HOUR, "parked"]] as const) {
        const skipped = await ready(age, status);
        await quiet(skipped.owner, skipped.routine);
      }

      // The person marked this Mico's forgotten entry Done, or Not useful, in Needs you: quiet.
      for (const action of ["done", "not_useful"] as const) {
        const marked = await ready(13 * HOUR);
        await markForgotten(marked.owner, action);
        await quiet(marked.owner, marked.routine);
        // A new forgotten item makes the entry another one: its topics count again.
        await system.scratchpadItem.create({ data: { ...scopeOf(marked.owner), title: "\u21BA~ Router drops: reset not tried", status: "open", notes: "", updatedAt: ago(14 * HOUR) } });
        expect(await gate(marked.owner, marked.routine)).toEqual({ run: true });
      }
    });

    it("hands over at most two topics, the oldest first, out of five eligible, and the oldest age out the next evening", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      const ages = [13, 20, 30, 40, 47];
      const rows = [];
      for (const [index, hours] of ages.entries()) {
        rows.push(await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: `\u21BA~ Topic ${index}`, status: "open", notes: "", updatedAt: ago(hours * HOUR) } }));
      }
      const [h13, h20, , h40, h47] = rows;
      expect((await topicsOf(owner)).map((row) => row.id)).toEqual([h47!.id, h40!.id]);
      // The check is handed exactly those two, without references, and nothing else of the topics.
      const { check } = await runningCheck(owner);
      const turn = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, new Date(now.getTime() + MINUTE)));
      if (!turn.ok) throw new Error(`not ready: ${turn.reason}`);
      expect(turn.given.topicIds).toEqual([h47!.id, h40!.id]);
      expect(turn.given.items.map((item) => item.id)).toEqual([h47!.id, h40!.id]);
      expect(turn.note).toContain("Topic 4");
      expect(turn.note).toContain("Topic 3");
      expect(turn.note).not.toContain("Topic 2");
      expect(turn.note).not.toMatch(/\[t\d\]/);
      // The next evening the oldest have aged out of the check (still listed in Needs you).
      const nextEvening = new Date(now.getTime() + DAY);
      expect((await topicsOf(owner, nextEvening)).map((row) => row.id)).toEqual([h20!.id, h13!.id]);
      expect(await forgottenEntries(owner, nextEvening)).toHaveLength(1);
    });

    it("restarts a topic's window when it is edited", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      const topic = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(40 * HOUR) } });
      expect((await topicsOf(owner)).map((row) => row.id)).toEqual([topic.id]);
      // Any edit (the Mico's tools or the person's) moves the update time: 12 hours again, then 48.
      await system.scratchpadItem.update({ where: { id: topic.id }, data: { title: "\u21BA~ Router drops: reset tried, still drops", updatedAt: now } });
      expect(await topicsOf(owner)).toEqual([]);
      expect(await topicsOf(owner, new Date(now.getTime() + 11 * HOUR + 59 * MINUTE))).toEqual([]);
      expect((await topicsOf(owner, new Date(now.getTime() + 12 * HOUR))).map((row) => row.id)).toEqual([topic.id]);
      expect(await topicsOf(owner, new Date(now.getTime() + 48 * HOUR))).toEqual([]);
    });

    it("ends the turn quiet when the person marks this Mico's entry Done while it runs, or edits a handed topic", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const when = new Date(now.getTime() + MINUTE);
      const start = async () => {
        const owner = await provision();
        expect(await update(owner, { enabled: true })).toEqual({ ok: true });
        const topic = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
        const { check } = await runningCheck(owner);
        const turn = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
        if (!turn.ok) throw new Error(`not ready: ${turn.reason}`);
        const recheck = () => runAsTenant(tenant(owner), () => recheckOpenLoopsTurn(db.prisma, check, turn.given, on, when));
        expect(await recheck()).toEqual({ ok: true });
        return { owner, topic, recheck };
      };
      const done = await start();
      await markForgotten(done.owner, "done");
      expect(await done.recheck()).toEqual({ ok: false, reason: "not_eligible" });
      const edited = await start();
      await system.scratchpadItem.update({ where: { id: edited.topic.id }, data: { title: "\u21BA~ Router drops: reset tried" } });
      expect(await edited.recheck()).toEqual({ ok: false, reason: "answered" });
    });

    it("withholds the reply when the person's Done on this Mico's entry committed before the publication's revalidation", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const when = new Date(now.getTime() + MINUTE);
      const owner = await provision();
      expect(await update(owner, { enabled: true })).toEqual({ ok: true });
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      const { check, attempt } = await runningCheck(owner);
      const turn = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
      if (!turn.ok || !turn.given.topicIds?.length) throw new Error("no topic handed");
      await markForgotten(owner, "done");
      const result = await publish(owner, check, attempt.id, (tx) =>
        recheckOpenLoopsTurn(tx as unknown as PrismaClient, check, turn.given, on, when, { lock: true }).then((current) => current.ok));
      expect(result).toMatchObject({ withheld: true });
      expect(await posted(check.threadId)).toBe(0);
    });

    it("leaves unhanded topics out of the check's list before its bound, leading spaces or not", async () => {
      const owner = await provision();
      const question = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: "\u21BA Confirm the venue", status: "open", notes: "", updatedAt: ago(14 * HOUR) } });
      const handed = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      await system.scratchpadItem.createMany({ data: Array.from({ length: 150 }, (_, index) => ({ ...scopeOf(owner), title: `${" ".repeat(1 + (index % 2))}\u21BA~ Other topic ${index}`, status: "open", notes: "" })) });
      const list = (onlyTopics: string[]) => runAsTenant(tenant(owner), () => listScratchpadItemsFromTool({ prisma: db.prisma }, { ...scopeOf(owner), onlyTopics }));
      const withHanded = await list([handed.id]);
      expect(withHanded.items.map((item) => item.id)).toEqual([handed.id, question.id]);
      expect(withHanded).not.toHaveProperty("truncated");
      const none = await list([]);
      expect(none.items.map((item) => item.id)).toEqual([question.id]);
      expect(none).not.toHaveProperty("truncated");
    });

    /** Resolves once `settled()` or some session of this database waits on a lock whose query matches. */
    const lockWaitOr = async (pattern: string, settled: () => boolean) => {
      const until = Date.now() + 3_000;
      for (;;) {
        if (settled()) return;
        const { rowCount } = await db.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND wait_event_type = 'Lock' AND query ILIKE $1`, [pattern]);
        if (rowCount || settled()) return;
        if (Date.now() > until) throw new Error(`no lock wait on ${pattern}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };

    it("returns the pending Run now and starts no second turn when pressed again during its publication (three times)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const when = new Date(now.getTime() + MINUTE);
      for (let round = 0; round < 3; round += 1) {
        const owner = await provision();
        expect(await update(owner, { enabled: true })).toEqual({ ok: true });
        await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
        const prior = await manual(owner);
        if (!prior.ok || !prior.runId) throw new Error("no Run now");
        const check = await system.run.update({ where: { id: prior.runId }, data: { status: "running", startedAt: new Date(), leaseOwner: "worker-1", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 5 * MINUTE) } });
        const attempt = await system.attempt.create({ data: { runId: check.id, fence: 1, status: "running" } });
        const turn = await runAsTenant(tenant(owner), () => prepareOpenLoopsTurn(db.prisma, check, on, when));
        if (!turn.ok || !turn.given.topicIds?.length) throw new Error("no topic handed");
        // The second press arrives while the first run's reply is being published.
        let pressed!: Promise<Awaited<ReturnType<typeof manual>>>;
        let settled = false;
        const result = await publish(owner, check, attempt.id, async (tx) => {
          pressed = manual(owner, when).finally(() => { settled = true; });
          await lockWaitOr("%", () => settled);
          return (await recheckOpenLoopsTurn(tx as unknown as PrismaClient, check, turn.given, on, when, { lock: true })).ok;
        });
        expect(result).not.toBe(false);
        expect(result && result.withheld).toBeUndefined();
        expect(await pressed).toMatchObject({ ok: true, created: false, runId: prior.runId });
        expect(await checkRuns(owner.botId)).toHaveLength(1);
      }
    });

    it("answers not_found, never a deadlock, to a Run now pressed while the Mico is being deleted (three times)", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      for (let round = 0; round < 3; round += 1) {
        const owner = await provision();
        expect(await update(owner, { enabled: true })).toEqual({ ok: true });
        await openQuestion(owner);
        const bot = await system.bot.findUniqueOrThrow({ where: { id: owner.botId } });
        const context = { operationId: randomUUID(), traceId: randomUUID(), spaceId: owner.spaceId, userId: owner.userId, botId: owner.botId, signal: new AbortController().signal };
        let pressed!: Promise<unknown>;
        let attempts = 0;
        let settled = false;
        // The deletion holds the Mico's row; Run now waits on it, then the deletion cascades into the conversation.
        const within = async () => {
          if (attempts++) return undefined;
          pressed = manual(owner).then((answer) => answer, (error: Error) => ({ error: error.message })).finally(() => { settled = true; });
          await lockWaitOr("%FROM bots WHERE id%FOR UPDATE%", () => settled);
          return undefined;
        };
        await runAsTenant(tenant(owner), () => destroyBot({ ...deps(), sandbox: {} as never, home: {} as never } as never, bot, context, { deleteMemories: true, within }));
        expect(await pressed).toEqual({ ok: false, code: "not_found" });
        expect(attempts).toBe(1);
        expect(await system.bot.count({ where: { id: owner.botId } })).toBe(0);
      }
    });

    it("never puts back a topic marker the person removed while the Mico rewords the item", async () => {
      vi.stubEnv("MYCELLIOS_OPEN_LOOPS", "true");
      const owner = await provision();
      const topic = await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      // The Mico reads the item, then the person's rename without the marker lands before its write.
      const racing = {
        scratchpadItem: {
          findFirst: async (query: Parameters<PrismaClient["scratchpadItem"]["findFirst"]>[0]) => {
            const read = await db.prisma.scratchpadItem.findFirst(query);
            await system.scratchpadItem.update({ where: { id: topic.id }, data: { title: "Router drops (sorted)" } });
            return read;
          },
          updateManyAndReturn: (query: Parameters<PrismaClient["scratchpadItem"]["updateManyAndReturn"]>[0]) => db.prisma.scratchpadItem.updateManyAndReturn(query),
        },
      } as unknown as PrismaClient;
      const result = await runAsTenant(tenant(owner), () =>
        updateScratchpadItemFromTool({ prisma: racing }, { ...scopeOf(owner), itemId: topic.id, title: "Router drops: reset tried" }));
      expect(result).toHaveProperty("error");
      expect((await system.scratchpadItem.findUniqueOrThrow({ where: { id: topic.id } })).title).toBe("Router drops (sorted)");
    });

    it("reads the person's Done on this Mico's own entry, whatever other Micos have and with the switch passed in", async () => {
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

    it("stores the current instructions on every check run, whatever prompt the routine keeps", async () => {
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

    it("finds nothing and reads no topic with the switch off", async () => {
      const owner = await provision();
      await system.scratchpadItem.create({ data: { ...scopeOf(owner), title: topicTitle, status: "open", notes: "", updatedAt: ago(13 * HOUR) } });
      expect(await runAsTenant(tenant(owner), () => eligibleTopicItems(db.prisma, scopeOf(owner), now, switchedOff))).toEqual([]);
      expect((await runAsTenant(tenant(owner), () => openLoopsWork(db.prisma, scopeOf(owner), now, switchedOff))).topics).toEqual([]);
    });
  });
});
