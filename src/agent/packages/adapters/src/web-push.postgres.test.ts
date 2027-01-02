import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createDb, runAsSystem } from "@mycellios/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import webpush from "web-push";
import { sweepRequestReminders } from "./request-reminders.js";
import { WebPushService, notificationChannels } from "./web-push.js";
import type { VapidConfig } from "./web-push.js";
import { micoAvatarValue, type WebPushSubscription } from "@mycellios/contracts";
import { MORNING_BRIEF_RUN_NONCE_PREFIX } from "@mycellios/core";
import type { AdapterContext, JobPublisher, NotificationMessage } from "@mycellios/adapter-kit";

// This suite can only touch the task's disposable, loopback database.
const connection = process.env.WEB_PUSH_TEST_DATABASE;
const database = connection ? new URL(connection) : undefined;
const suite = database?.protocol === "postgresql:" && database.hostname === "127.0.0.1" &&
  database.port === "55448" && database.pathname === "/notifications"
  ? describe.sequential
  : describe.skip;
suite("Web Push on isolated PostgreSQL", () => {
  let db: ReturnType<typeof createDb>;
  let worker: ReturnType<typeof createDb>;
  let service: WebPushService;
  const jobs = { enqueue: vi.fn(async () => undefined) } as unknown as JobPublisher;
  const sender = vi.fn(
    async (_subscription: WebPushSubscription, _payload: string, _config: VapidConfig) => undefined,
  );
  const pair = webpush.generateVAPIDKeys();
  const subscription = (id = "a") => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    keys: { p256dh: pair.publicKey, auth: Buffer.alloc(16).toString("base64url") },
  });
  const clientId = randomUUID();
  const context = { userId: "alice", spaceId: "space", runId: "run" } as AdapterContext;
  const message: NotificationMessage = {
    kind: "help",
    title: "Private question",
    body: "private content",
    botId: "bot",
    threadId: "thread",
  };
  const sql = <T>(fn: () => Promise<T>) => runAsSystem("isolated web push fixture", fn);
  beforeAll(async () => {
    db = createDb(connection!, { encryptContent: false });
    worker = createDb(connection!, { encryptContent: false });
    // Fixtures deliberately have no business data or production credentials.
    await db.pool.query(`
      CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS "session" (id text PRIMARY KEY, "userId" text, "expiresAt" timestamp);
      CREATE TABLE IF NOT EXISTS bots (id text PRIMARY KEY, "userId" text, name text, "notifyOnFinish" boolean, "archivedAt" timestamptz);
      ALTER TABLE bots ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '#8654e6';
      ALTER TABLE bots ADD COLUMN IF NOT EXISTS "spaceId" text;
      CREATE TABLE IF NOT EXISTS chat_groups (id text PRIMARY KEY, name text NOT NULL);
      CREATE TABLE IF NOT EXISTS spaces (id text PRIMARY KEY, "organizationId" text);
      CREATE TABLE IF NOT EXISTS space_members (id text PRIMARY KEY, "spaceId" text, "organizationId" text, "userId" text);
      CREATE TABLE IF NOT EXISTS threads (id text PRIMARY KEY, unread boolean);
      ALTER TABLE threads ADD COLUMN IF NOT EXISTS "groupId" text;
      ALTER TABLE threads ADD COLUMN IF NOT EXISTS "taskBotId" text;
      ALTER TABLE threads ADD COLUMN IF NOT EXISTS "taskKey" text;
      ALTER TABLE threads ADD COLUMN IF NOT EXISTS "userId" text DEFAULT 'alice',
        ADD COLUMN IF NOT EXISTS "spaceId" text DEFAULT 'space', ADD COLUMN IF NOT EXISTS "memberUserId" text,
        ADD COLUMN IF NOT EXISTS "archivedAt" timestamp, ADD COLUMN IF NOT EXISTS "deleteAfter" timestamp;
      CREATE TABLE IF NOT EXISTS events (id text PRIMARY KEY, "runId" text, type text, seq integer);
      ALTER TABLE events ADD COLUMN IF NOT EXISTS "createdAt" timestamptz NOT NULL DEFAULT now();
      CREATE TABLE IF NOT EXISTS runs (id text PRIMARY KEY, "userId" text, "spaceId" text, "botId" text, "threadId" text, status text, "updatedAt" timestamptz);
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS "requestedByUserId" text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS checkpoint text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS "createdAt" timestamptz NOT NULL DEFAULT now();
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS trigger text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS "clientNonce" text;
    `);
    const migration = await fs.readFile(
      new URL("../../db/prisma/migrations/20261108010000_web_push/migration.sql", import.meta.url),
      "utf8",
    );
    await db.pool.query(
      "DROP TABLE IF EXISTS pc_away_notices, notification_requests, web_push_deliveries, web_push_devices, web_push_settings, web_push_presence CASCADE",
    );
    await db.pool.query(migration);
    // The additive follow-up: sent receipts and the request registry for cross-device closes.
    await db.pool.query(
      await fs.readFile(
        new URL("../../db/prisma/migrations/20261122230000_notification_requests/migration.sql", import.meta.url),
        "utf8",
      ),
    );
    // The pc_away notice registry (specs/pc-away-work), also system-only.
    await db.pool.query(
      await fs.readFile(
        new URL("../../db/prisma/migrations/20261205130000_pc_away_notices/migration.sql", import.meta.url),
        "utf8",
      ),
    );
  });
  beforeEach(async () => {
    await db.pool.query(`TRUNCATE pc_away_notices, notification_requests, web_push_deliveries, web_push_devices, web_push_settings, web_push_presence, "user", "session", bots, spaces, space_members, threads, events, runs CASCADE;
      INSERT INTO "user" VALUES ('alice'), ('bob');
      INSERT INTO "session" VALUES
        ('session-a','alice',(now() AT TIME ZONE 'UTC')+interval '1 hour'),
        ('session-b','bob',(now() AT TIME ZONE 'UTC')+interval '1 hour');
      INSERT INTO bots (id, "userId", name, "notifyOnFinish", "archivedAt", "spaceId") VALUES ('bot','alice','Mico',true,null,'space'), ('foreign','bob','Other',true,null,'space');
      INSERT INTO spaces VALUES ('space','org');
      INSERT INTO space_members VALUES ('member','space','org','alice');
      INSERT INTO threads (id, unread, "groupId") VALUES ('thread',true,null);
      INSERT INTO events (id,"runId",type,seq) VALUES ('event-ask','run','run.waiting_input',1);
      INSERT INTO runs VALUES ('run','alice','space','bot','thread','waiting_input',now());`);
    sender.mockReset();
    sender.mockResolvedValue(undefined);
    vi.mocked(jobs.enqueue).mockClear();
    service = new WebPushService(
      db.prisma,
      "fixture-encryption-only",
      jobs,
      { ...pair, subject: "mailto:test@example.invalid" },
      sender,
    );
  });
  afterAll(async () => {
    service?.stop();
    await Promise.all([db?.pool.end(), worker?.pool.end()]);
  });
  const register = () => service.register("alice", "session-a", clientId, subscription());
  const pending = () =>
    sql(
      () =>
        db.prisma.$queryRaw<
          Array<{ id: string; attempts: number; ciphertext: string; finishedAt: Date | null }>
        >`SELECT * FROM web_push_deliveries`,
    );
  async function due() {
    await db.pool.query("UPDATE web_push_deliveries SET \"dueAt\"=now()-interval '1 second'");
  }
  it("encrypts subscriptions, supports multiple devices and survives independent API/worker instances", async () => {
    await register();
    await service.register("alice", "session-a", randomUUID(), subscription("second"));
    const rows = await sql(
      () =>
        db.prisma.$queryRaw<Array<{ ciphertext: string }>>`SELECT ciphertext FROM web_push_devices`,
    );
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("fcm.googleapis.com");
    const other = new WebPushService(
      worker.prisma,
      "fixture-encryption-only",
      jobs,
      { ...pair, subject: "mailto:test@example.invalid" },
      sender,
    );
    expect((await other.status("alice", "session-a", clientId)).registered).toBe(true);
    expect((await other.status("bob", "session-b", clientId)).registered).toBe(false);
  });
  it("rejects expired/foreign sessions and endpoint transfers between accounts", async () => {
    await expect(service.register("alice", "session-b", clientId, subscription())).rejects.toThrow(
      "session ended",
    );
    await register();
    await expect(
      service.register("bob", "session-b", randomUUID(), subscription()),
    ).rejects.toThrow("changing accounts");
    await db.pool.query(
      "UPDATE \"session\" SET \"expiresAt\"=(now() AT TIME ZONE 'UTC')-interval '1 second' WHERE id='session-a'",
    );
    await expect(register()).rejects.toThrow("session ended");
  });
  it("preserves other devices when revoking one and prevents re-registration after logout", async () => {
    await register();
    await service.register("alice", "session-a", randomUUID(), subscription("second"));
    await service.unregister("alice", "session-a", clientId);
    expect((await service.status("alice", "session-a", clientId)).registered).toBe(false);
    await service.endSession("alice", "session-a");
    await db.pool.query("DELETE FROM \"session\" WHERE id='session-a'");
    await expect(register()).rejects.toThrow();
    expect(
      await sql(() => db.prisma.$queryRaw<unknown[]>`SELECT * FROM web_push_devices`),
    ).toHaveLength(0);
  });
  it("protects per-Mico preferences from cross-account writes", async () => {
    await expect(
      service.saveSettings("alice", {
        level: "all",
        previews: false,
        mutedUntil: null,
        bots: { foreign: "off" },
        taskReplies: true,
      }),
    ).rejects.toThrow();
    const settings = {
      level: "needs_me" as const,
      previews: false,
      mutedUntil: null,
      bots: { bot: "all" as const },
      taskReplies: false,
    };
    await service.saveSettings("alice", settings);
    expect(await service.settings("alice")).toEqual(settings);
    expect((await service.settings("bob")).level).toBe("all");
  });
  it("deduplicates durable jobs and sends only one notification after worker contention", async () => {
    await register();
    await Promise.all([service.enqueue(message, context), service.enqueue(message, context)]);
    const rows = await pending();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ciphertext).not.toContain("private content");
    await due();
    await Promise.all([service.deliver(rows[0]!.id), service.deliver(rows[0]!.id)]);
    expect(sender).toHaveBeenCalledOnce();
    expect(JSON.parse(sender.mock.calls[0]![1] as string)).toMatchObject({
      accountId: "alice",
      body: "Your Mico needs your answer.",
    });
    expect((await pending())[0]!.finishedAt).not.toBeNull();
  });
  it.each([429, 503])(
    "retries a transient %s durably, without re-running tools",
    async (statusCode) => {
      await register();
      await service.enqueue(message, context);
      await due();
      const [row] = await pending();
      sender.mockRejectedValueOnce({ statusCode });
      await service.deliver(row!.id);
      expect((await pending())[0]!.finishedAt).toBeNull();
      await due();
      await service.deliver(row!.id);
      expect(sender).toHaveBeenCalledTimes(2);
      expect((await pending())[0]!.finishedAt).not.toBeNull();
    },
  );
  it.each([404, 410])("removes gone subscription (%s)", async (statusCode) => {
    await register();
    await service.enqueue(message, context);
    await due();
    sender.mockRejectedValueOnce({ statusCode });
    const [row] = await pending();
    await service.deliver(row!.id);
    expect((await service.status("alice", "session-a", clientId)).registered).toBe(false);
  });
  async function enqueueCompletion() {
    await db.pool.query(`
      UPDATE runs SET status = 'completed';
      INSERT INTO events (id, "runId", type, seq) VALUES ('event-done', 'run', 'run.completed', 2)
    `);
    return service.enqueue({ ...message, kind: "completion" }, context);
  }
  it("sends one private proactive look target per device after repeated enqueues", async () => {
    await register();
    await db.pool.query(`
      UPDATE runs SET status = 'completed';
      INSERT INTO events (id, "runId", type, seq) VALUES ('event-done', 'run', 'run.completed', 2)
    `);
    const look = { ...message, kind: "completion" as const, lookRunId: "run" };
    await service.enqueue(look, context);
    await service.enqueue(look, context);
    const rows = await pending();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ciphertext).not.toContain("lookRunId");
    await due();
    await service.deliver(rows[0]!.id);

    expect(sender).toHaveBeenCalledOnce();
    expect(JSON.parse(sender.mock.calls[0]![1])).toMatchObject({
      id: "event-done", kind: "completion", lookRunId: "run", preview: false, title: "Mycellios",
    });
    expect(sender.mock.calls[0]![1]).not.toContain(message.body);
  });
  it.each(["answered", "result read", "session", "member", "muted"])(
    "drops stale notifications after %s",
    async (condition) => {
      await register();
      const queued = condition === "result read"
        ? await enqueueCompletion()
        : await service.enqueue(message, context);
      expect(queued).toBe(1);
      await due();
      const [row] = await pending();
      if (condition === "answered")
        await db.pool.query("UPDATE runs SET status='running', \"updatedAt\"=now()");
      if (condition === "result read") await db.pool.query("UPDATE threads SET unread=false");
      if (condition === "session") await db.pool.query('DELETE FROM "session"');
      if (condition === "member") await db.pool.query("DELETE FROM space_members");
      if (condition === "muted")
        await service.saveSettings("alice", {
          level: "off",
          previews: false,
          mutedUntil: null,
          bots: {},
          taskReplies: true,
        });
      await service.deliver(row!.id);
      expect(sender).not.toHaveBeenCalled();
      expect((await pending())[0]!.finishedAt).not.toBeNull();
    },
  );
  it("holds while a device is active and drops the hold once the result is read", async () => {
    await register();
    expect(await enqueueCompletion()).toBe(1);
    await due();
    const [row] = await pending();
    await service.presence("alice", "session-a", clientId, true);
    await service.deliver(row!.id);
    expect(sender).not.toHaveBeenCalled();
    await db.pool.query("UPDATE threads SET unread=false");
    await due();
    await service.deliver(row!.id);
    expect(sender).not.toHaveBeenCalled();
    expect((await pending())[0]?.finishedAt).toBeTruthy();
  });
  it("delivers a still-open question after leaving even when the chat was read", async () => {
    await register();
    await service.enqueue(message, context);
    await due();
    const [row] = await pending();
    await db.pool.query("UPDATE threads SET unread=false");
    await service.deliver(row!.id);
    expect(sender).toHaveBeenCalledOnce();
  });
  it("closes a superseded question while the same run waits on a new one", async () => {
    await register();
    const first = { ...message, requestId: "event-ask" };
    await service.enqueue(first, context);
    await service.recordRequest(first, context);
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    await db.pool.query("INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-new','run','run.waiting_input',2)");
    expect(await service.requestEvent(first, context)).toBeUndefined();
    expect(await service.enqueue(first, context)).toBe(0);
    expect(await service.resolveRequests()).toBe(1);
    expect(await service.requestEvent(message, context)).toBe("event-new");
    expect(await pending()).toHaveLength(2);
  });
  it("queues a close when the push service accepts the request after it was answered", async () => {
    await register();
    const question = { ...message, requestId: "event-ask" };
    await service.enqueue(question, context);
    await service.recordRequest(question, context);
    await due();
    const [row] = await pending();
    sender.mockImplementationOnce(async () => {
      await db.pool.query("UPDATE runs SET status='running'");
      expect(await service.resolveRequests()).toBe(1);
      expect(await pending()).toHaveLength(1);
    });
    await service.deliver(row!.id);
    const close = (await pending()).find(item => item.id !== row!.id);
    expect(close).toBeDefined();
    await service.deliver(close!.id);
    expect(JSON.parse(sender.mock.calls.at(-1)![1])).toMatchObject({ type: "dismiss", notice: "event-ask" });
  });
  it("keeps new avatar artwork out of the field used by older installed workers", async () => {
    await db.pool.query("UPDATE bots SET color=$1 WHERE id='bot'", [micoAvatarValue(1012, "#7D859A")]);
    await service.saveSettings("alice", { level: "all", previews: true, mutedUntil: null, bots: {}, taskReplies: true });
    await register();
    await service.enqueue(message, context);
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    const payload = JSON.parse(sender.mock.calls[0]![1] as string);
    // Saved raven artwork is migrated to bridge before it is sent to the worker.
    expect(payload.avatarArt).toBe("bridge");
    expect(payload.avatarVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(payload).not.toHaveProperty("avatar");
  });
  it("turning previews off while queued removes previously enabled content", async () => {
    await db.pool.query("UPDATE bots SET color=$1 WHERE id='bot'", [micoAvatarValue(1012, "#7D859A")]);
    await service.saveSettings("alice", {
      level: "all",
      previews: true,
      mutedUntil: null,
      bots: {},
      taskReplies: true,
    });
    await register();
    await service.enqueue(message, context);
    await due();
    const [row] = await pending();
    await service.saveSettings("alice", {
      level: "all",
      previews: false,
      mutedUntil: null,
      bots: {},
      taskReplies: true,
    });
    await service.deliver(row!.id);
    const payload = JSON.parse(sender.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({
      title: "Mycellios",
      body: "Your Mico needs your answer.",
    });
    expect(payload).not.toHaveProperty("avatarArt");
    expect(payload).not.toHaveProperty("avatarVersion");
  });
  it("executor cleanup does not invalidate an unanswered question", async () => {
    await register(); await service.enqueue(message, context); await due(); const [row] = await pending();
    await db.pool.query("UPDATE runs SET \"updatedAt\"=now()+interval '1 second'");
    await service.deliver(row!.id); expect(sender).toHaveBeenCalledOnce();
  });
  it("a later question in the same run supersedes the pending earlier question", async () => {
    await register(); await service.enqueue(message, context); await due(); const [row] = await pending();
    await db.pool.query("INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-next','run','run.waiting_input',2)");
    await service.deliver(row!.id); expect(sender).not.toHaveBeenCalled();
    await service.enqueue(message, context); await due(); const next = (await pending()).find(item => item.id !== row!.id);
    await service.deliver(next!.id); expect(sender).toHaveBeenCalledOnce();
  });
  it("a focused Desktop session holds phone delivery without registering a push endpoint", async () => {
    await register(); await service.enqueue(message, context); await due(); const [row] = await pending();
    await service.presence("alice", "session-a", randomUUID(), true);
    await service.deliver(row!.id); expect(sender).not.toHaveBeenCalled();
  });
  it("holds a Leadflow decision only on the session displaying Mycellios", async () => {
    await db.pool.query(`UPDATE runs SET checkpoint='leadflow-wait:question';
      INSERT INTO "session" VALUES ('desktop','alice',(now() AT TIME ZONE 'UTC')+interval '1 hour')`);
    await register();
    await service.register("alice", "desktop", randomUUID(), subscription("desktop"));
    await service.presence("alice", "desktop", randomUUID(), true);
    await service.enqueue(message, context);
    await due();
    for (const row of await pending()) await service.deliver(row.id);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender.mock.calls[0]![0].endpoint).toBe(subscription().endpoint);
  });
  it("sends a refined failure under a kind older installed workers accept", async () => {
    await db.pool.query("UPDATE runs SET status='failed'; INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-failed','run','run.failed',2)");
    await register();
    await service.saveSettings("alice", { ...(await service.settings("alice")), level: "needs_me" });
    await service.enqueue({ ...message, kind: "usage_limit", body: "Provider quota exhausted" }, context);
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    const payload = JSON.parse(sender.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ kind: "failure", detail: "usage_limit", title: "Mycellios" });
    expect(JSON.stringify(payload)).not.toContain("quota exhausted");
  });
  it("keeps a usage limit for an hour while the app is open, unless a later turn replaces it", async () => {
    await db.pool.query("UPDATE runs SET status='failed'; INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-failed','run','run.failed',2)");
    await register();
    await service.enqueue({ ...message, kind: "usage_limit" }, context);
    const left = await db.pool.query("SELECT \"expiresAt\" > now() + interval '50 minutes' AS kept FROM web_push_deliveries");
    expect(left.rows).toEqual([{ kept: true }]);
    await due();
    const [row] = await pending();
    await service.presence("alice", "session-a", randomUUID(), true);
    await service.deliver(row!.id);
    expect(sender).not.toHaveBeenCalled();
    await db.pool.query("TRUNCATE web_push_presence");
    await due();
    await service.deliver(row!.id);
    expect(sender).toHaveBeenCalledOnce();
    // A morning brief in the same chat replaces nothing.
    await db.pool.query(`UPDATE web_push_deliveries SET "finishedAt"=NULL, "leaseUntil"=NULL, attempts=0`);
    await db.pool.query(
      `INSERT INTO runs (id,"userId","spaceId","botId","threadId",status,"updatedAt","createdAt",trigger,"clientNonce")
       VALUES ('brief','alice','space','bot','thread','completed',now(),now()+interval '1 second','routine',$1)`,
      [`${MORNING_BRIEF_RUN_NONCE_PREFIX}1`],
    );
    await due();
    await service.deliver(row!.id);
    expect(sender).toHaveBeenCalledTimes(2);
    await db.pool.query(`UPDATE web_push_deliveries SET "finishedAt"=NULL, "leaseUntil"=NULL, attempts=0;
      INSERT INTO runs (id,"userId","spaceId","botId","threadId",status,"updatedAt","createdAt") VALUES ('later','alice','space','bot','thread','completed',now(),now()+interval '1 second')`);
    await due();
    await service.deliver(row!.id);
    expect(sender).toHaveBeenCalledTimes(2);
  });
  it("reminds once across workers, rechecks membership and closes both deliveries on answer", async () => {
    await register();
    await service.recordRequest({ ...message, requestId: "event-ask" }, context);
    await service.enqueue(message, context);
    await due();
    await service.deliver((await pending())[0]!.id);
    await db.pool.query(`UPDATE events SET "createdAt"=now()-interval '3 hours';
      UPDATE notification_requests SET "createdAt"=now()-interval '3 hours';
      UPDATE space_members SET "userId"='bob'`);
    const notifications = notificationChannels({ send: async () => {}, describe: vi.fn(),
      deliver: async () => "undeliverable" }, service);
    const sweep = () => sweepRequestReminders({ prisma: db.prisma, notifications, settings: id => service.settings(id) });
    expect(await sweep()).toEqual({ sent: 0 });
    await db.pool.query(`UPDATE space_members SET "userId"='alice'`);
    const raced = await sweepRequestReminders({
      prisma: db.prisma, notifications, settings: async id => {
        await db.pool.query("UPDATE runs SET status='completed'");
        return service.settings(id);
      },
    });
    expect(raced.sent).toBe(0);
    await db.pool.query("UPDATE runs SET status='waiting_input'");
    const counts = await Promise.all([sweep(), sweep()]);
    expect(counts.map(r => r.sent).sort()).toEqual([0, 1]);
    await due();
    await service.deliver((await pending()).find(row => !row.finishedAt)!.id);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sender.mock.calls[1]![1] as string)).toMatchObject({ id: "remind:event-ask", kind: "help" });
    await db.pool.query("UPDATE runs SET status='completed'");
    await service.resolveRequests();
    const closed = await db.pool.query("SELECT count(*)::int AS n FROM web_push_deliveries WHERE kind='dismiss'");
    expect(closed.rows[0].n).toBe(2);
  });

  it("keeps an already queued failure when the account switches to needs-me", async () => {
    await db.pool.query("UPDATE runs SET status='failed'; INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-failed','run','run.failed',2)");
    await register();
    const failure = { ...message, kind: "failure" as const };
    expect(await service.enqueue(failure, context)).toBe(1);
    await service.saveSettings("alice", { ...(await service.settings("alice")), level: "needs_me" });
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    expect(sender).toHaveBeenCalledOnce();
    expect((await pending())[0]?.finishedAt).toBeTruthy();
  });
  it("honors the task-replies switch for a Mico's own task conversation but not its routine one", async () => {
    await db.pool.query("UPDATE runs SET status='completed'; UPDATE threads SET \"taskBotId\"='bot'; INSERT INTO events (id,\"runId\",type,seq) VALUES ('event-done','run','run.completed',2)");
    await register();
    const completion = { ...message, kind: "completion" as const, taskConversation: true };
    await service.enqueue(completion, context);
    await service.saveSettings("alice", { level: "all", previews: false, mutedUntil: null, bots: {}, taskReplies: false });
    expect(await service.enqueue(completion, context)).toBe(0);
    await due();
    const [queued] = await pending();
    await service.deliver(queued!.id);
    expect(sender).not.toHaveBeenCalled();
    // A routine's own conversation follows the routine, not the task-replies switch.
    await db.pool.query("UPDATE threads SET \"taskKey\"='routine:r1'; UPDATE web_push_deliveries SET \"finishedAt\"=NULL, \"leaseUntil\"=NULL, attempts=0");
    await due();
    await service.deliver(queued!.id);
    expect(sender).toHaveBeenCalledOnce();
  });
  it("closes an answered question on devices that showed it, even while another device is focused", async () => {
    await register();
    await service.register("alice", "session-a", randomUUID(), subscription("held"));
    await service.enqueue(message, context);
    await due();
    const rows = await pending();
    // Only the first device's push service accepted the notice.
    await service.deliver(rows[0]!.id);
    await db.pool.query("UPDATE web_push_deliveries SET \"finishedAt\"=now() WHERE id=$1", [rows[1]!.id]);
    await service.recordRequest({ ...message, requestId: "event-ask" }, context);
    expect(await service.resolveRequests()).toBe(0);
    await db.pool.query("UPDATE runs SET status='queued'");
    expect(await service.resolveRequests()).toBe(1);
    expect(await service.resolveRequests()).toBe(0);
    const dismissals = (await pending()).filter((row) => !rows.some((item) => item.id === row.id));
    expect(dismissals).toHaveLength(1);
    await service.presence("alice", "session-a", randomUUID(), true);
    sender.mockClear();
    await service.deliver(dismissals[0]!.id);
    expect(sender).toHaveBeenCalledOnce();
    expect(JSON.parse(sender.mock.calls[0]![1] as string)).toEqual({
      version: 2, type: "dismiss", id: "dismiss:event-ask", accountId: "alice", notice: "event-ask", threadId: "thread",
      expiresAt: expect.any(Number),
    });
  });
  it("never sends a silent close to Apple, which requires a visible notice per push", async () => {
    await service.register("alice", "session-a", clientId, { ...subscription(), endpoint: "https://web.push.apple.com/device" });
    await service.enqueue(message, context);
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    await service.recordRequest({ ...message, requestId: "event-ask" }, context);
    await db.pool.query("UPDATE runs SET status='cancelled'");
    await service.resolveRequests();
    const dismissal = (await pending()).find((item) => item.id !== row!.id);
    sender.mockClear();
    await service.deliver(dismissal!.id);
    expect(sender).not.toHaveBeenCalled();
  });
  const away: NotificationMessage = {
    ...message, kind: "pc_away", title: "MAC is away", body: "3 items wait for it.",
    pcAway: { noticeId: "pcaway-1" }, requestId: "pcaway-1",
  };
  const noRun = { userId: "alice", spaceId: "space" } as AdapterContext;
  const openNotice = () => db.pool.query(`INSERT INTO pc_away_notices (id, "userId", "spaceId", "deviceKey", "awaySince", "botId", "threadId")
    VALUES ('pcaway-1', 'alice', 'space', 'mac', (now() AT TIME ZONE 'UTC') - interval '2 days', 'bot', 'thread')`);
  it("sends an open pc_away notice without a run and closes it on the device that showed it", async () => {
    await register();
    await openNotice();
    await service.saveSettings("alice", { ...(await service.settings("alice")), level: "needs_me" });
    expect(await service.enqueue(away, noRun)).toBe(1);
    expect(await service.enqueue({ ...away, pcAway: { noticeId: "pcaway-2" }, requestId: "pcaway-2" }, noRun)).toBe(0);
    await due();
    const [row] = await pending();
    await service.deliver(row!.id);
    expect(JSON.parse(sender.mock.calls[0]![1] as string)).toMatchObject({
      id: "pcaway-1", kind: "failure", detail: "pc_away", title: "Mycellios",
      body: "Work is waiting for one of your PCs. Open Mycellios to see it.",
    });
    await db.pool.query(`UPDATE pc_away_notices SET "resolvedAt" = now()`);
    await service.closeNotice({ userId: "alice", spaceId: "space", botId: "bot", threadId: "thread", requestId: "pcaway-1" });
    const close = (await pending()).find(item => item.id !== row!.id);
    await service.deliver(close!.id);
    expect(JSON.parse(sender.mock.calls.at(-1)![1] as string)).toMatchObject({ type: "dismiss", notice: "pcaway-1", threadId: "thread" });
    // A closed notice is never sent again.
    expect(await service.enqueue(away, noRun)).toBe(0);
  });
  it("drops a queued pc_away notice once its PC returned", async () => {
    await register();
    await openNotice();
    expect(await service.enqueue(away, noRun)).toBe(1);
    await due();
    const [row] = await pending();
    await db.pool.query(`UPDATE pc_away_notices SET "resolvedAt" = now()`);
    await service.deliver(row!.id);
    expect(sender).not.toHaveBeenCalled();
    expect((await pending())[0]!.finishedAt).not.toBeNull();
  });
  it("RLS denies unscoped account registrations even with direct SQL", async () => {
    await register();
    // A real non-owner role, so the table owner's PostgreSQL bypass cannot hide missing policies.
    await db.pool.query(
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='notification_reader') THEN CREATE ROLE notification_reader; END IF; END $$; GRANT SELECT ON web_push_devices TO notification_reader",
    );
    const c = await db.pool.connect();
    try {
      await c.query(
        "BEGIN; SET LOCAL ROLE notification_reader; SELECT set_config('app.rls_bypass','off',true)",
      );
      expect((await c.query("SELECT * FROM web_push_devices")).rows).toHaveLength(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
