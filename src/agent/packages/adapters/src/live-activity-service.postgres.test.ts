import fs from "node:fs/promises";
import { createDb, runAsSystem, runAsTenant } from "@mycellios/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveActivityPush } from "./live-activity-push.js";
import {
  LIVE_ACTIVITY_TOKEN_LIMIT,
  LiveActivityForbiddenError,
  LiveActivitySessionEndedError,
  LiveActivityService,
  LiveActivityUnavailableError,
} from "./live-activity-service.js";

// Only a disposable loopback database created for this suite (scripts/verify-notification-devices-db.ts).
const connection = process.env.LIVE_ACTIVITY_TEST_DATABASE;
const database = connection ? new URL(connection) : undefined;
const suite =
  database?.protocol === "postgresql:" &&
  database.hostname === "127.0.0.1" &&
  database.pathname === "/live_activities"
    ? describe.sequential
    : describe.skip;

const migration = (name: string) =>
  fs.readFile(new URL(`../../db/prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

suite("Live Activities on isolated PostgreSQL", () => {
  let admin: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>;
  let service: LiveActivityService;
  const sent: Array<{ token: string; push: LiveActivityPush }> = [];
  let outcome: "sent" | "forget" | "retry" = "sent";
  const sender = {
    send: vi.fn(async (token: string, push: LiveActivityPush) => {
      sent.push({ token, push });
      return outcome;
    }),
  };
  const apns = { sender, bundleId: "com.mycellios.agent" };
  const key = "offline-live-activity-encryption-key";
  const token = (id: string) => id.repeat(32).slice(0, 64);
  const sql = <T>(fn: () => Promise<T>) => runAsSystem("isolated Live Activity fixture", fn);
  const q = (text: string) => admin.pool.query(text);

  beforeAll(async () => {
    admin = createDb(connection!, { encryptContent: false });
    // A minimal, synthetic schema: only the columns these queries read, no business data.
    await q(`
      DROP SCHEMA public CASCADE; CREATE SCHEMA public;
      CREATE TABLE "user" (id text PRIMARY KEY);
      CREATE TABLE "session" (id text PRIMARY KEY, "userId" text NOT NULL, "expiresAt" timestamp(3) NOT NULL);
      CREATE TABLE spaces (id text PRIMARY KEY, "organizationId" text NOT NULL);
      CREATE TABLE space_members (id text PRIMARY KEY, "spaceId" text, "organizationId" text, "userId" text);
      CREATE TABLE bots (id text PRIMARY KEY, "userId" text, name text, "notifyOnFinish" boolean NOT NULL DEFAULT true, "archivedAt" timestamp(3));
      CREATE TABLE threads (id text PRIMARY KEY, "spaceId" text, "userId" text, "botId" text, "taskBotId" text,
        "taskKey" text, "groupId" text, "memberUserId" text);
      CREATE TABLE routines (id text PRIMARY KEY, notify boolean NOT NULL DEFAULT true);
      CREATE TABLE runs (id text PRIMARY KEY, "userId" text, "spaceId" text, "botId" text, "threadId" text, status text,
        trigger text, "routineId" text, "createdAt" timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'), "startedAt" timestamp(3));
      CREATE TABLE messages (id text PRIMARY KEY, "threadId" text, "runId" text, role text, seq integer,
        "createdAt" timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'), blocks jsonb);
    `);
    await q(await migration("20261108010000_web_push"));
    await q(await migration("20261128130000_live_activity_tokens"));
    const password = `fixture${Math.random().toString(36).slice(2)}`;
    await q(`DROP ROLE IF EXISTS live_activity_runtime; CREATE ROLE live_activity_runtime LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS;
      ALTER ROLE live_activity_runtime SET timezone = 'Europe/Paris';
      GRANT USAGE ON SCHEMA public TO live_activity_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO live_activity_runtime;`);
    const runtime = new URL(connection!);
    runtime.username = "live_activity_runtime";
    runtime.password = password;
    db = createDb(runtime.href, { encryptContent: false });
  });

  beforeEach(async () => {
    sent.length = 0;
    outcome = "sent";
    sender.send.mockClear();
    await q(`TRUNCATE live_activity_deliveries, live_activity_tokens, web_push_settings, web_push_presence,
        "user", "session", spaces, space_members, bots, threads, routines, runs, messages CASCADE;
      INSERT INTO "user" VALUES ('alice'), ('bob');
      INSERT INTO "session" VALUES ('session-a', 'alice', (now() AT TIME ZONE 'UTC') + interval '1 hour'),
        ('session-b', 'bob', (now() AT TIME ZONE 'UTC') + interval '1 hour'),
        ('session-old', 'alice', (now() AT TIME ZONE 'UTC') - interval '1 hour');
      INSERT INTO spaces VALUES ('space', 'org');
      INSERT INTO space_members VALUES ('m-a', 'space', 'org', 'alice'), ('m-b', 'space', 'org', 'bob');
      INSERT INTO bots (id, "userId", name) VALUES ('kuma', 'alice', 'Kuma'), ('other', 'bob', 'Other');
      INSERT INTO threads (id, "spaceId", "userId", "botId") VALUES ('chat', 'space', 'alice', 'kuma'), ('bob-chat', 'space', 'bob', 'other');
      INSERT INTO threads (id, "spaceId", "userId", "groupId") VALUES ('group', 'space', 'alice', 'g');`);
    service = new LiveActivityService(db.prisma, key, apns, { lineThrottleMs: 0 });
  });

  afterEach(() => service.stop());

  afterAll(async () => {
    await db?.pool.end();
    await admin?.pool.end();
  });

  const run = (id: string, status: string) =>
    q(`INSERT INTO runs (id, "userId", "spaceId", "botId", "threadId", status, trigger)
      VALUES ('${id}', 'alice', 'space', 'kuma', 'chat', '${status}', 'user')`);
  const setStatus = (id: string, status: string) => q(`UPDATE runs SET status = '${status}' WHERE id = '${id}'`);
  const previews = (on: boolean, extra = "") =>
    q(`INSERT INTO web_push_settings ("userId", settings) VALUES ('alice', '{"previews": ${on}${extra}}')
      ON CONFLICT ("userId") DO UPDATE SET settings = EXCLUDED.settings`);
  const deliveries = async () =>
    (await q(`SELECT event, "finishedAt" IS NOT NULL AS finished, "sentAt" IS NOT NULL AS sent, ciphertext,
      extract(epoch FROM "dueAt" - now())::float8 AS "dueIn" FROM live_activity_deliveries ORDER BY "createdAt"`)).rows as Array<{
      event: string;
      finished: boolean;
      sent: boolean;
      ciphertext: string;
      dueIn: number;
    }>;
  const tokens = async () =>
    (await q(`SELECT kind, "sessionId", ciphertext, "lastPhase" FROM live_activity_tokens ORDER BY "updatedAt"`)).rows as Array<{
      kind: string;
      sessionId: string;
      ciphertext: string;
      lastPhase: string | null;
    }>;

  it("stores session-bound, encrypted tokens for the account's own conversations only", async () => {
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    const [row] = await tokens();
    expect(row).toMatchObject({ kind: "activity", sessionId: "session-a" });
    expect(row!.ciphertext).not.toContain(token("a"));
    await expect(
      service.register("alice", "session-old", { kind: "start", token: token("b") }),
    ).rejects.toBeInstanceOf(LiveActivitySessionEndedError);
    await expect(
      service.register("alice", "session-a", { kind: "activity", token: token("c"), botId: "other", threadId: "bob-chat" }),
    ).rejects.toBeInstanceOf(LiveActivityForbiddenError);
    await expect(
      service.register("alice", "session-a", { kind: "activity", token: token("c"), botId: "kuma", threadId: "group" }),
    ).rejects.toBeInstanceOf(LiveActivityForbiddenError);
    // The same device token moves to whoever registers it last.
    await service.register("bob", "session-b", { kind: "start", token: token("d") });
    await service.register("alice", "session-a", { kind: "start", token: token("d") });
    expect((await q(`SELECT "userId" FROM live_activity_tokens WHERE kind = 'start'`)).rows).toEqual([{ userId: "alice" }]);
  });

  it("keeps at most the newest tokens per account", async () => {
    await q(`INSERT INTO threads (id, "spaceId", "userId", "botId")
      SELECT 'chat-' || n, 'space', 'alice', 'kuma' FROM generate_series(1, ${LIVE_ACTIVITY_TOKEN_LIMIT + 3}) n`);
    for (let n = 1; n <= LIVE_ACTIVITY_TOKEN_LIMIT + 3; n += 1)
      await service.register("alice", "session-a", {
        kind: "activity",
        token: n.toString(16).padStart(64, "0"),
        botId: "kuma",
        threadId: `chat-${n}`,
      });
    expect(await tokens()).toHaveLength(LIVE_ACTIVITY_TOKEN_LIMIT);
  });

  it("updates on phase changes and ends the activity, with hidden previews by default", async () => {
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    expect(await service.deliverDue()).toBe(1);
    expect(sent[0]!.token).toBe(token("a"));
    expect(sent[0]!.push.payload.aps).toMatchObject({ event: "update", "content-state": { phase: "working", line: "Working…" } });
    // A line without previews changes nothing on screen, so nothing is queued.
    await service.observe({ userId: "alice", threadId: "chat", runId: "r1", line: "Reading the private report" });
    expect((await deliveries()).filter((row) => !row.finished)).toHaveLength(0);
    await setStatus("r1", "waiting_input");
    await service.observe({ userId: "alice", threadId: "chat", runId: "r1", line: "Which account should I use?" });
    await service.deliverDue();
    expect(sent[1]!.push.payload.aps["content-state"]).toMatchObject({ phase: "waiting", line: "Needs your answer" });
    expect(JSON.stringify(sent[1]!.push.payload)).not.toContain("account");
    expect(sent[1]!.push.headers["apns-priority"]).toBe("10");
    for (const row of await deliveries()) expect(row.ciphertext).not.toContain("account");
    await setStatus("r1", "completed");
    await service.observe({ userId: "alice", threadId: "chat" });
    await service.deliverDue();
    expect(sent[2]!.push.payload.aps).toMatchObject({ event: "end", "content-state": { phase: "done", line: "Done" } });
    // An ended activity takes no further pushes; its token is gone.
    expect(await tokens()).toHaveLength(0);
  });

  it("shows the real line with previews and rate-limits progress", async () => {
    await previews(true);
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    await service.deliverDue();
    await service.observe({ userId: "alice", threadId: "chat", runId: "r1", line: "Searching the web: flights" });
    const pending = (await deliveries()).filter((row) => !row.finished);
    expect(pending).toHaveLength(1);
    // The first update just went out, so progress waits for the interval.
    expect(pending[0]!.dueIn).toBeGreaterThan(10);
    expect(pending[0]!.ciphertext).not.toContain("flights");
    await q(`UPDATE live_activity_deliveries SET "dueAt" = now() WHERE "finishedAt" IS NULL`);
    await service.deliverDue();
    expect(sent.at(-1)!.push.payload.aps["content-state"]).toMatchObject({ phase: "working", line: "Searching the web: flights" });
    expect(sent.at(-1)!.push.headers["apns-priority"]).toBe("5");
    // A stale line from an older turn is not shown.
    await run("r2", "running");
    await service.observe({ userId: "alice", threadId: "chat", runId: "r1", line: "Old turn" });
    expect((await deliveries()).filter((row) => !row.finished)).toHaveLength(0);
  });

  it("offers an ordinary question's answers while waiting, never an approval's, and hides them without previews", async () => {
    const ask = (id: string, seq: number, block: Record<string, unknown>) =>
      q(`INSERT INTO messages (id, "threadId", "runId", role, seq, blocks)
        VALUES ('${id}', 'chat', 'r1', 'bot', ${seq}, '${JSON.stringify([{ kind: "ask", ...block }])}')`);
    const answers = [
      { id: "yes", label: "Book it" },
      { id: "no", label: "Not now" },
    ];
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    await service.deliverDue();
    await ask("ask-1", 1, { text: "Book the Lisbon flight?", actions: answers });
    await setStatus("r1", "waiting_input");
    await service.observe({ userId: "alice", threadId: "chat", runId: "r1", line: "Book the Lisbon flight?" });
    await service.deliverDue();
    const hidden = sent.at(-1)!.push.payload.aps["content-state"];
    expect(hidden).toEqual({ phase: "waiting", line: "Needs your answer", startedAt: expect.any(Number), askId: "ask-1", runId: "r1" });
    expect(JSON.stringify(sent.at(-1)!.push.payload)).not.toMatch(/Lisbon|Book it/);
    for (const row of await deliveries()) expect(row.ciphertext).not.toMatch(/Lisbon|Book it/);
    // A new question is a change; with previews its answers become buttons.
    await previews(true);
    await q(`UPDATE messages SET blocks = jsonb_set(blocks, '{0,status}', '"answered"') WHERE id = 'ask-1'`);
    await ask("ask-2", 2, { text: "Window seat?", actions: answers });
    await service.observe({ userId: "alice", threadId: "chat" });
    await service.deliverDue();
    expect(sent.at(-1)!.push.payload.aps["content-state"]).toMatchObject({ askId: "ask-2", runId: "r1", actions: answers });
    // An approval or a typed answer is never offered outside the app.
    await ask("ask-3", 3, { text: "Allow the payment?", approvalEffectId: "effect-1", actions: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }] });
    await service.observe({ userId: "alice", threadId: "chat" });
    await service.deliverDue();
    const approval = sent.at(-1)!.push.payload.aps["content-state"];
    expect(approval).toMatchObject({ phase: "waiting" });
    expect(approval).not.toHaveProperty("askId");
    expect(approval).not.toHaveProperty("actions");
    await q(`DELETE FROM messages WHERE id = 'ask-3'`);
    await ask("ask-4", 4, { text: "What name?", input: "text" });
    await service.observe({ userId: "alice", threadId: "chat" });
    expect((await deliveries()).filter((row) => !row.finished)).toHaveLength(0);
  });

  it("pauses updates while notices are paused, but still ends the activity", async () => {
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    await previews(false, `, "level": "off"`);
    await service.deliverDue();
    expect(sent).toHaveLength(0);
    await setStatus("r1", "cancelled");
    await service.observe({ userId: "alice", threadId: "chat" });
    await service.deliverDue();
    expect(sent.map((item) => item.push.payload.aps.event)).toEqual(["end"]);
    expect(sent[0]!.push.payload.aps["content-state"]).toMatchObject({ phase: "stopped" });
  });

  it("forgets a token APNs rejects and retries a temporary failure", async () => {
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    outcome = "retry";
    await service.deliverDue();
    const [retry] = await deliveries();
    expect(retry).toMatchObject({ finished: false, sent: false });
    expect(retry!.dueIn).toBeGreaterThan(0);
    outcome = "forget";
    await q(`UPDATE live_activity_deliveries SET "dueAt" = now()`);
    await service.deliverDue();
    expect(await tokens()).toHaveLength(0);
  });

  it("ends at once when the token arrives after the turn finished", async () => {
    await run("r1", "failed");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    await service.deliverDue();
    expect(sent[0]!.push.payload.aps).toMatchObject({ event: "end", "content-state": { phase: "failed" } });
  });

  it("starts an activity remotely for a turn begun elsewhere, privately and once", async () => {
    await service.register("alice", "session-a", { kind: "start", token: token("5") });
    await run("r1", "running");
    await service.tick();
    await service.tick();
    const queued = await deliveries();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ event: "start", finished: false });
    await q(`UPDATE live_activity_deliveries SET "dueAt" = now()`);
    await service.deliverDue();
    const aps = sent[0]!.push.payload.aps;
    expect(aps).toMatchObject({
      event: "start",
      "attributes-type": "TurnActivityAttributes",
      attributes: { botId: "kuma", threadId: "chat", botName: "Mycellios" },
      alert: { title: "Mycellios" },
    });
    expect(aps.sound).toBeUndefined();
    expect(JSON.stringify(aps)).not.toContain("Kuma");
  });

  it("holds a remote start while the person is looking at the app, and skips other Micos' turns", async () => {
    await previews(true);
    await service.register("alice", "session-a", { kind: "start", token: token("5") });
    await q(`INSERT INTO web_push_presence VALUES ('alice', 'session-a', 'tab', now() + interval '45 seconds')`);
    await run("r1", "running");
    await service.observe({ userId: "alice", threadId: "chat" });
    await q(`UPDATE live_activity_deliveries SET "dueAt" = now()`);
    await service.deliverDue();
    expect(sent).toHaveLength(0);
    expect((await deliveries())[0]).toMatchObject({ finished: false });
    await q(`DELETE FROM web_push_presence; UPDATE live_activity_deliveries SET "dueAt" = now()`);
    await service.deliverDue();
    expect(sent[0]!.push.payload.aps).toMatchObject({ attributes: { botName: "Kuma" }, alert: { title: "Kuma" } });
    await q(`DELETE FROM live_activity_deliveries; DELETE FROM runs`);
    await run("r2", "running");
    await q(`UPDATE runs SET trigger = 'bot_message' WHERE id = 'r2'`);
    await service.tick();
    expect(await deliveries()).toHaveLength(0);
  });

  it("lets the owner read only their own rows and nobody else", async () => {
    await run("r1", "running");
    await service.register("alice", "session-a", { kind: "activity", token: token("a"), botId: "kuma", threadId: "chat" });
    await service.register("bob", "session-b", { kind: "start", token: token("b") });
    const visible = (userId: string) =>
      runAsTenant({ userId, spaceId: "space" }, () =>
        db.prisma.$queryRaw<Array<{ userId: string }>>`SELECT "userId" FROM live_activity_tokens`,
      );
    expect(await visible("alice")).toEqual([{ userId: "alice" }]);
    expect(await visible("bob")).toEqual([{ userId: "bob" }]);
    expect(await db.pool.query(`SELECT count(*)::int AS n FROM live_activity_tokens`).then((r) => r.rows[0].n)).toBe(0);
    expect(await sql(() => db.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM live_activity_tokens`)).toEqual([{ n: 2 }]);
  });

  it("removes a signed-out session's tokens and keeps them across a session replacement", async () => {
    await service.register("alice", "session-a", { kind: "start", token: token("5") });
    await q(`INSERT INTO "session" VALUES ('session-a2', 'alice', (now() AT TIME ZONE 'UTC') + interval '1 hour')`);
    await service.endSession("alice", "session-a", "session-a2");
    expect((await tokens())[0]).toMatchObject({ sessionId: "session-a2" });
    await service.endSession("alice", "session-a2");
    expect(await tokens()).toHaveLength(0);
  });

  it("stays unavailable, not failing, while the tables are missing", async () => {
    await q(`ALTER TABLE live_activity_deliveries RENAME TO live_activity_deliveries_hidden`);
    try {
      const early = new LiveActivityService(db.prisma, key, apns);
      expect(await early.available()).toBe(false);
      await expect(early.register("alice", "session-a", { kind: "start", token: token("5") })).rejects.toBeInstanceOf(
        LiveActivityUnavailableError,
      );
      await expect(early.observe({ userId: "alice", threadId: "chat" })).resolves.toBeUndefined();
      await expect(early.tick()).resolves.toBeUndefined();
      expect(await early.deliverDue()).toBe(0);
    } finally {
      await q(`ALTER TABLE live_activity_deliveries_hidden RENAME TO live_activity_deliveries`);
    }
    expect(await new LiveActivityService(db.prisma, key).available()).toBe(false);
  });
});
