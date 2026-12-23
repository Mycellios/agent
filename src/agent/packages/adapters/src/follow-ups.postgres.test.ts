import type { ConnectorProvider } from "@mycellios/adapter-kit";
import { PROACTIVE_LOOK_SOURCE } from "@mycellios/core";
import { followUpNotice } from "./assistance-notice.js";
import { inboxSignal, assistanceView, updateAssistance, dispatchAssistance, AssistanceConflict } from "./assistance.js";
import type { AssistanceUpdate } from "@mycellios/contracts";
import webpush from "web-push";
import { WebPushService } from "./web-push.js";
import { createBackgroundJobHandlers } from "./background-job-handlers.js";
import { dispatchBackgroundJob, followUpJob } from "@mycellios/adapter-kit";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem, createDb, runAsTenant, type PrismaClient } from "@mycellios/db";
import { MicoDefaults, DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { access, handleFollowUp, followUpContext } from "./follow-ups.js";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("Private follow-ups on encrypted PostgreSQL", () => {
  let db: ReturnType<typeof createDb>,
    system: PrismaClient,
    scope: { userId: string; spaceId: string; botId: string },
    threadId: string;
  const text = "Tengo que enviar la propuesta hoy a las 15:00";
  const now = new Date("2026-12-18T12:00:00Z");
  const run = (deps: ReturnType<typeof fixture>, kind: "review" | "alert" = "review") =>
    runAsTenant(scope, () => handleFollowUp(deps, threadId, kind));
  async function send(value: string, at: Date, chat = threadId) {
    const row = await system.thread.update({
      where: { id: chat },
      data: { nextMessageSeq: { increment: 1 } },
    });
    return system.message.create({
      data: {
        threadId: chat,
        role: "user",
        seq: row.nextMessageSeq - 1,
        blocks: [{ kind: "text", text: value }],
        createdAt: at,
      },
    });
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    db = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    scope = { spaceId: randomUUID(), userId: randomUUID(), botId: randomUUID() };
    const { spaceId, userId, botId } = scope;
    threadId = randomUUID();
    await system.user.create({
      data: { id: userId, name: "Example", email: userId + "@example.invalid", timezone: "UTC" },
    });
    await system.organization.create({
      data: {
        id: spaceId,
        name: "Test",
        slug: spaceId,
        createdAt: now,
        spaces: { create: { id: spaceId, name: "Test" } },
      },
    });
    await system.member.create({
      data: { id: randomUUID(), userId, organizationId: spaceId, role: "owner", createdAt: now },
    });
    await system.spaceMember.create({
      data: { id: randomUUID(), userId, spaceId, organizationId: spaceId, role: "owner", createdAt: now },
    });
    await system.bot.create({ data: { id: botId, userId, spaceId, name: "Mico", color: "ink" } });
    await system.thread.create({ data: { id: threadId, ...scope } });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    try {
      await system.organization.deleteMany({ where: { id: scope.spaceId } });
      await system.user.deleteMany({ where: { id: scope.userId } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
  function fixture() {
    const jobs = { enqueue: vi.fn(async (_job: ReturnType<typeof followUpJob>) => {}), cancel: vi.fn(async () => {}), close: vi.fn(async () => {}) };
    const resolveModel = vi.fn(async () => ({
      provider: "openai-compatible",
      id: "mycellios/managed/test",
      apiKey: "test-owned-key",
      baseUrl: "https://mycellios.com/v1",
    }));
    const transport = vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith("/quote")) return Response.json({ token: "quote", maximumMicrounits: 500 });
      const request = JSON.parse(String(init?.body)).request;
      const data = JSON.parse(request.messages[1].content);
      const answer = {
        items: [
          {
            topic: "commitment",
            due: "2026-12-18T15:00",
            title: "¿Revisamos la propuesta?",
            source: data.messages[0].id,
            quote: "enviar la propuesta",
          },
        ],
        resolved: [],
      };
      return Response.json({
        status: "completed",
        response: {
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }],
          mycellios: { creditsMicrounits: 200 },
        },
      });
    });
    const notifications = {
      send: vi.fn(async () => {}),
      describe: () => ({
        id: "test",
        contractVersion: "1",
        adapterVersion: "1",
        capabilities: { push: true, email: false },
      }),
    };
    return { jobs, resolveModel, transport, prisma: db.prisma, notifications };
  }
  const past = new Date("2026-12-18T08:00:00Z");
  it("reviews a single owner's message once, shares the budget and publishes one private alert across retries", async () => {
    await send(text, past);
    const deps = fixture();
    await run(deps);
    await run(deps);
    expect(deps.transport).toHaveBeenCalledTimes(2);
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { threadId, followUp: "alert" } }),
    );
    expect(await runAsTenant(scope, () => followUpContext(db.prisma, threadId, false))).toContain("propuesta");
    const raw = await system.$queryRaw<
      { result: string }[]
    >`SELECT result::text FROM local_memory_reviews WHERE "threadId"=${threadId}`;
    expect(raw[0]?.result).not.toContain("propuesta");
    await Promise.all([run(deps, "alert"), run(deps, "alert")]);
    expect(await system.message.count({ where: { threadId, role: "bot" } })).toBe(1);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(deps.notifications.send.mock.calls)).not.toContain("propuesta");
    expect(await system.event.count({ where: { threadId, type: "thread.message.created" } })).toBe(1);
  });
  it("does not interrupt chat or post a deadline after a new cancellation", async () => {
    const deps = fixture();
    await send(text, past);
    await run(deps);
    await send("Ya la envié", now);
    await run(deps, "alert");
    vi.setSystemTime(now.getTime() + 120000);
    await run(deps, "alert");
    expect(await system.message.count({ where: { threadId, role: "bot" } })).toBe(0);
  });
  it("honors pauses, recent activity and acknowledgements without a quote", async () => {
    const deps = fixture();
    await send("OK, gracias!", past);
    await run(deps);
    await send(text, now);
    await run(deps);
    vi.setSystemTime(now.getTime() + 120000);
    await system.user.update({
      where: { id: scope.userId },
      data: { micoDefaults: { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } } },
    });
    await run(deps);
    expect(deps.transport).not.toHaveBeenCalled();
  });
  it("uses local rules for a device model without reading its key or making a purchase", async () => {
    const deps = fixture();
    await system.bot.update({ where: { id: scope.botId }, data: { agentEngine: "codex" } });
    for (let i = 0; i < 12; i++) await send("ok", past);
    await send(text, past);
    await run(deps);
    await run(deps, "alert");
    expect(deps.resolveModel).not.toHaveBeenCalled();
    expect(deps.transport).not.toHaveBeenCalled();
    expect(await system.message.count({ where: { threadId, role: "bot" } })).toBe(1);
  });
  it("delivers only the committed unread private message through the actual job and web push boundaries", async () => {
    const deps = fixture();
    await send(text, past);
    await run(deps);
    const handlers = createBackgroundJobHandlers({
      ...deps,
      executor: { resolveModel: deps.resolveModel },
      followUpNotifications: deps.notifications,
    } as never);
    const job = followUpJob(threadId, "alert", now);
    await dispatchBackgroundJob(handlers, job.name, job.payload);
    const row = await system.message.findFirstOrThrow({ where: { threadId, role: "bot" } });
    vi.useRealTimers();
    await system.message.update({ where: { id: row.id }, data: { createdAt: new Date() } });
    const pair = webpush.generateVAPIDKeys();
    const sender = vi.fn(async () => {});
    const web = new WebPushService(
      db.prisma,
      "follow-up-test",
      deps.jobs,
      { ...pair, subject: "mailto:test@example.invalid" },
      sender,
    );
    const sessionId = randomUUID();
    await system.session.create({
      data: { id: sessionId, userId: scope.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60000) },
    });
    await web.register(scope.userId, sessionId, randomUUID(), {
      endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(),
      keys: { p256dh: pair.publicKey, auth: Buffer.alloc(16).toString("base64url") },
    });
    const context = { ...scope, operationId: "test", traceId: "test", signal: AbortSignal.timeout(5000) };
    const notice = {
      kind: "completion" as const,
      title: "Mycellios",
      body: "Follow up",
      threadId,
      botId: scope.botId,
      followUpMessageId: row.id,
    };
    expect(await web.enqueue({ ...notice, threadId: "other" }, context)).toBe(0);
    expect(await web.enqueue(notice, context)).toBe(1);
    const queued = await system.$queryRaw<
      { id: string }[]
    >`UPDATE web_push_deliveries SET "dueAt"=now() WHERE "botId"=${scope.botId} RETURNING id`;
    await system.thread.update({ where: { id: threadId }, data: { unread: false, lastReadSeq: row.seq } });
    await web.deliver(queued[0]!.id);
    expect(sender).not.toHaveBeenCalled();
    web.stop();
  });
  it("limits GitHub references to explicit owner links in an authorized look", async () => {
    await send("Mira https://github.com/example/project/pull/42", past);
    expect(await runAsTenant(scope, () => followUpContext(db.prisma, threadId, true))).toContain(
      "example/project#42",
    );
    expect(await runAsTenant(scope, () => followUpContext(db.prisma, threadId, false))).toBe("");
  });
  it("does not pay after a context reset", async () => {
    const deps = fixture();
    await send(text, past);
    const original = deps.transport.getMockImplementation()!;
    deps.transport.mockImplementation(async (input, init) => {
      const result = await original(input, init);
      await system.thread.update({
        where: { id: threadId },
        data: { contextStartSeq: 1, historyCompactionGeneration: 1 },
      });
      return result;
    });
    await run(deps);
    expect(deps.transport).toHaveBeenCalledTimes(1);
    expect(await system.localMemoryReview.count({ where: { threadId } })).toBe(0);
  });
  it("enforces the daily review count across a Space even on zero-cost analyses", async () => {
    const deps = fixture();
    await send(text, past);
    for (let i = 0; i < 12; i++)
      await system.localMemoryReview.create({
        data: {
          ...scope,
          id: randomUUID(),
          threadId,
          lastSeq: 0,
          generation: -2 - i,
          status: "completed",
          createdAt: now,
          connectionDigest: "fixture",
          idempotencyKey: randomUUID(),
        },
      });
    await run(deps);
    expect(deps.transport).not.toHaveBeenCalled();
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { threadId, followUp: "review" },
        availableAt: new Date("2026-12-19T00:00:00Z"),
      }),
    );
  });
  it("respects the existing shared Credit ceiling", async () => {
    const deps = fixture();
    await send(text, past);
    await system.localMemoryReview.create({
      data: {
        ...scope,
        id: randomUUID(),
        threadId,
        lastSeq: 0,
        generation: 0,
        status: "completed",
        createdAt: now,
        connectionDigest: "fixture",
        idempotencyKey: randomUUID(),
        maximumMicrounits: 9900,
      },
    });
    await run(deps);
    expect(deps.transport.mock.calls.some(([input]) => String(input).endsWith("/execute"))).toBe(false);
  });
  it("uses UTC before the first device has supplied a timezone and rechecks a deferred alert", async () => {
    const deps = fixture();
    await system.user.update({ where: { id: scope.userId }, data: { timezone: null } });
    await send(text, past);
    await run(deps);
    expect(deps.transport).toHaveBeenCalledTimes(2);
    deps.jobs.enqueue.mockClear();
    await send("Ya la envié", new Date(now.getTime() - 120000));
    await run(deps, "alert");
    expect(deps.notifications.send).not.toHaveBeenCalled();
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { threadId, followUp: "review" } }),
    );
  });
  it("uses local deadlines when the managed quote exceeds the remaining allowance", async () => {
    const deps = fixture();
    await send(text, past);
    deps.transport.mockImplementation(async () => Response.json({ token: "expensive", maximumMicrounits: 3000 }));
    await run(deps);
    await run(deps, "alert");
    expect(deps.transport).toHaveBeenCalledTimes(1);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
  });
  it("does not deliver an alert after its source has been deleted", async () => {
    const deps = fixture();
    const source = await send(text, past);
    await run(deps);
    await system.message.delete({ where: { id: source.id } });
    await run(deps, "alert");
    expect(deps.notifications.send).not.toHaveBeenCalled();
  });
  it("quotes and executes a cheaper same-family model using the configured connection", async () => {
    const deps = fixture();
    const prefix = "mycellios/managed/antseed/";
    const main = await deps.resolveModel();
    deps.resolveModel.mockResolvedValue({ ...main, id: prefix + "deepseek-v4-pro" });
    const original = deps.transport.getMockImplementation()!;
    const entry = (id: string, price: string) => ({
      id: prefix + id,
      modality: "text",
      processing: "external",
      available: true,
      pricing: { unit: "token", currency: "credits", input: price, output: price, serviceFeeBasisPoints: 400 },
    });
    deps.transport.mockImplementation(async (url, init) =>
      String(url).endsWith("/models")
        ? Response.json({
            data: [
              entry("deepseek-v4-pro", "0.002"),
              entry("deepseek-v4-flash", "0.0001"),
              entry("gpt-4o-mini", "0.00001"),
            ],
          })
        : original(url, init),
    );
    await send(text, past);
    await run(deps);
    const calls = deps.transport.mock.calls;
    expect(calls.map(([u]) => String(u).split("/").pop())).toEqual(["models", "quote", "execute"]);
    const quote = JSON.parse(String(calls[1]![1]!.body));
    expect(quote.model).toBe(prefix + "deepseek-v4-flash");
    expect(JSON.parse(String(calls[2]![1]!.body)).request).toEqual(quote);
  });
  it("rechecks an unrelated new message before delivering the original deadline", async () => {
    const deps = fixture();
    await send(text, past);
    await run(deps);
    await send("Voy a preparar otra reunión", new Date(now.getTime() - 120000));
    await run(deps, "alert");
    expect(deps.notifications.send).not.toHaveBeenCalled();
    await run(deps);
    await run(deps, "alert");
    expect(deps.notifications.send).toHaveBeenCalledOnce();
  });
  it("checks mail on authorized looks even with no chat plans and bounds recent PRs", async () => {
    const look = () => runAsTenant(scope, () => followUpContext(db.prisma, threadId, true));
    expect(await look()).toContain("incoming mail");
    await send("https://github.com/team/project/pull/1", new Date(now.getTime() - 3 * 86400000));
    for (let i = 0; i < 15; i++) await send("otro texto", past);
    expect(await look()).toContain("team/project#1");
    for (let i = 2; i < 7; i++) await send("https://github.com/team/project/pull/" + i, past);
    const note = await look();
    expect(note).toContain("team/project#6");
    expect(note).not.toContain("team/project#1");
    expect(await runAsTenant(scope, () => followUpContext(db.prisma, threadId, false))).toBe("");
  });
  it.each(["released", "invalid"])("recovers deadlines after a %s result without paying twice", async (status) => {
    const deps = fixture();
    await send(text, past);
    const original = deps.transport.getMockImplementation()!;
    deps.transport.mockImplementation(async (url, init) =>
      String(url).endsWith("/quote")
        ? original(url, init)
        : Response.json(
            status === "released"
              ? { status }
              : { status: "completed", response: { choices: [], mycellios: { creditsMicrounits: 200 } } },
          ),
    );
    await run(deps);
    await run(deps);
    await run(deps, "alert");
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    expect(deps.transport).toHaveBeenCalledTimes(2);
  });
  it("restores an alert after queue failure without repeating the model call", async () => {
    const deps = fixture();
    await send(text, past);
    deps.jobs.enqueue.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(run(deps)).rejects.toThrow("queue unavailable");
    deps.jobs.enqueue.mockClear();
    await run(deps);
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { threadId, followUp: "alert" } }),
    );
    expect(deps.transport).toHaveBeenCalledTimes(2);
  });
  it("recovers a stale reservation that was never submitted", async () => {
    const deps = fixture();
    const source = await send(text, past);
    await system.localMemoryReview.create({
      data: {
        ...scope,
        id: randomUUID(),
        threadId,
        lastSeq: source.seq,
        generation: -1,
        status: "reserved",
        createdAt: past,
        connectionDigest: "fixture",
        idempotencyKey: randomUUID(),
        maximumMicrounits: 500,
      },
    });
    await run(deps);
    expect(deps.transport).toHaveBeenCalledTimes(2);
    await run(deps, "alert");
    expect(deps.notifications.send).toHaveBeenCalledOnce();
  });
  it("never replays an uncertain purchase", async () => {
    const deps = fixture();
    await send(text, past);
    const original = deps.transport.getMockImplementation()!;
    deps.transport.mockImplementation(async (input, init) =>
      String(input).endsWith("/quote") ? original(input, init) : Response.json({ status: "pending" }),
    );
    await run(deps);
    await run(deps);
    expect(deps.transport.mock.calls.map(([input]) => String(input).split("/").at(-1))).toEqual([
      "quote",
      "execute",
      "reconcile",
    ]);
  });
  const read = () => runAsTenant(scope, () => assistanceView(db.prisma, scope));
  const change = (revision: number, change: AssistanceUpdate["change"]) =>
    runAsTenant(scope, () =>
      updateAssistance(db.prisma, fixture().jobs, scope, {
        revision,
        change,
      }),
    );
  async function selectPrimary() {
    const state = await read();
    const bot = state.bots.find((b) => b.id === scope.botId)!;
    return change(state.revision, {
      kind: "select",
      botId: bot.id,
      version: bot.version,
    });
  }
  it("keeps the primary's zone out of strict legacy defaults across edits and primary switches", async () => {
    const { userId, spaceId } = scope;
    const defaults = { responseStyle: "classic", gitCoauthor: false };
    await system.user.update({ where: { id: userId }, data: { micoDefaults: defaults } });
    const other = await system.bot.create({ data: { userId, spaceId, name: "Other", color: "ink" } });
    const thread = await system.thread.create({ data: { userId, spaceId, botId: other.id } });
    const selected = await selectPrimary();
    const active = await change(selected.revision, {
      kind: "controls",
      controls: { ...selected.controls, contact: true },
      mailboxVersion: null,
    });
    const settings = { ...active.settings, idea: true, startHour: 8 };
    const zone = "Asia/Tokyo";
    const updated = await change(active.revision, { kind: "topics", settings, zone });
    const user = await system.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.timezone).toBe("UTC");
    expect(user.micoDefaults).toEqual({ ...defaults, followUps: settings });
    expect(MicoDefaults.safeParse(user.micoDefaults).success).toBe(true);
    expect(await read()).toMatchObject({ zone, settings, controls: { contact: true } });
    const edited = await change(updated.revision, { kind: "topics", settings: { ...settings, waiting: false } });
    expect(edited.zone).toBe(zone);
    const switched = await change(edited.revision, {
      kind: "select",
      botId: other.id,
      version: edited.bots.find((b) => b.id === other.id)!.version,
    });
    expect(switched).toMatchObject({ zone, controls: { contact: false } });
    const session = await runAsTenant(scope, () => access(db.prisma, thread.id, now));
    expect(session?.zone).toBe(zone);
    const cleared = await change(switched.revision, { kind: "select", botId: null, version: null });
    expect(cleared.zone).toBe("UTC");
    await expect(change(cleared.revision, { kind: "topics", settings, zone })).rejects.toBeInstanceOf(AssistanceConflict);
    expect(await read()).toMatchObject({ revision: cleared.revision, zone: "UTC", settings: { waiting: false } });
  });
  it.each([false, true])("checks both quotes in the same purchase and drops deleted evidence (separate turns %s)", async (separate) => {
    const deps = fixture();
    const arrival = "Mon train arrive demain à Paris à 18h30.";
    const meeting = "Demain, j’ai rendez-vous avec Léa à Paris à 17h00.";
    const first = await send(arrival, past);
    await selectPrimary();
    if (separate) {
      await run(deps);
      deps.transport.mockClear();
    }
    const second = await send(meeting, new Date(past.getTime() + 1000));
    const original = deps.transport.getMockImplementation()!;
    deps.transport.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/quote")) return original(url, init);
      const { request } = JSON.parse(String(init?.body));
      expect(request.max_tokens).toBe(850);
      expect(request.tools).toBeUndefined();
      expect(request.messages[0].content).toContain("arrivalTime");
      const input = JSON.parse(request.messages[1].content);
      expect([...(input.prior ?? []), ...input.messages].map(m => m.id)).toEqual([first.id, second.id]);
      const conflict = { language:"fr", place:"Paris", person:"Léa", day:"2026-12-19",
        arrivalTime:"18:30", meetingTime:"17:00", arrival:{source:first.id,quote:arrival},meeting:{source:second.id,quote:meeting} };
      return Response.json({status:"completed", response:{choices:[{finish_reason:"stop",message:{content:JSON.stringify({items:[],resolved:[],conflict})}}],mycellios:{creditsMicrounits:200}}});
    });
    await run(deps);
    expect(deps.transport).toHaveBeenCalledTimes(2);
    expect((await read()).offers[0]).toMatchObject({ kind:"conflict", draft: expect.stringContaining("Bonjour Léa") });
    await system.message.delete({where:{id:first.id}});
    expect((await read()).offers).toEqual([]);
    await runAsTenant(scope, () => dispatchAssistance(deps, threadId));
    expect(deps.notifications.send).not.toHaveBeenCalled();
  });
  async function task(value: string, botId = scope.botId, memberUserId: string | null = null) {
    const thread = await system.thread.create({
      data: {
        userId: scope.userId,
        spaceId: scope.spaceId,
        taskBotId: botId,
        projectKey: `mico:${botId}`,
        taskKey: `mico-task:${botId}:${randomUUID()}`,
        startedBy: "user",
        memberUserId,
        nextMessageSeq: 1,
      },
    });
    await system.message.create({
      data: {
        threadId: thread.id,
        role: "user",
        seq: 0,
        createdAt: past,
        blocks: [{ kind: "text", text: value }],
      },
    });
    return thread.id;
  }
  it.each([
    ["I need to reserve a hotel", "Done, I already reserved the hotel"],
    ["I need to reserve a hotel", "I cancelled the hotel"],
    ["Necesito reservar un hotel", "Listo, ya reservé el hotel"],
    ["Necesito reservar un hotel", "He cancelado el hotel"],
  ])("closes only the matching task for %s / %s", async (plan, completion) => {
    const chat = await task(plan);
    await send("I need to reserve a car", past, chat);
    expect((await selectPrimary()).offers).toHaveLength(2);
    await send(completion, now, chat);
    expect((await read()).offers.map((o) => o.title)).toEqual(["I need to reserve a car"]);
  });
  it.each(["It now arrives at 11:30", "I moved my meeting with Kai to 08:00"])(
    "replays the full corrected event beyond both windows: %s",
    async (correction) => {
      await send("My flight arrives in Berlin on 2026-12-31 at 09:00", past);
      const chat = await task("I agreed to meet Kai at Berlin station on 2026-12-31 at 10:00");
      const edit = await send(correction, now, chat);
      const conflict = (await selectPrimary()).offers[0]!;
      expect(conflict.kind).toBe("conflict");
      for (const id of [threadId, chat])
        for (let i = 0; i < 61; i++) await send("thanks", now, id);
      expect((await read()).offers).toEqual([conflict]);
      vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
      expect((await read()).offers).toEqual([conflict]);
      await system.message.delete({ where: { id: edit.id } });
      expect((await read()).offers).toEqual([]);
    },
  );
  it("never restores an obsolete conflict after losing a correction", async () => {
    await send("My flight arrives in Berlin on 2026-12-31 at 11:00", past);
    await task("I agreed to meet Kai at Berlin station on 2026-12-31 at 10:00");
    const edit = await send("It now arrives at 09:00", now);
    expect((await selectPrimary()).offers).toEqual([]);
    await system.message.delete({ where: { id: edit.id } });
    expect((await read()).offers).toEqual([]);
  });
  it("invalidates the entire chain on an edited intermediate correction or a private scope change", async () => {
    await send("My flight arrives in Berlin on 2026-12-31 at 11:00", past);
    await task("I agreed to meet Kai at Berlin station on 2026-12-31 at 10:00");
    const chat = await task("hello");
    const edit = await send("It now arrives at 09:00", new Date(now.getTime() - 1000), chat);
    await send("It now arrives at 11:30", now);
    expect((await selectPrimary()).offers[0]?.sources).toHaveLength(4);
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    expect((await read()).offers[0]?.title).toContain("11:30");
    await system.message.update({
      where: { id: edit.id },
      data: { blocks: [{ kind: "text", text: "It now arrives at 09:05" }] },
    });
    expect((await read()).offers).toEqual([]);
    await system.message.update({
      where: { id: edit.id },
      data: { blocks: [{ kind: "text", text: "It now arrives at 09:00" }] },
    });
    await system.thread.update({ where: { id: chat }, data: { memberUserId: "member" } });
    expect((await read()).offers).toEqual([]);
  });
  it("keeps a reviewed main deadline closed after a private task completion ages out", async () => {
    const deps = fixture();
    await send("Tengo que enviar la propuesta el 2026-12-31 a las 15:00", past);
    deps.transport.mockImplementation(async () =>
      Response.json({ token: "expensive", maximumMicrounits: 3000 }),
    );
    await run(deps);
    expect((await selectPrimary()).offers).toHaveLength(1);
    const other = await system.bot.create({
      data: { userId: scope.userId, spaceId: scope.spaceId, name: "Other", color: "ink" },
    });
    await send("Ya envié la propuesta", now, await task("hello", other.id));
    expect((await read()).offers).toHaveLength(1);
    const chat = await task("hello");
    await send("Ya envié la propuesta", now, chat);
    await runAsTenant(scope, () => dispatchAssistance(deps, chat));
    expect((await read()).offers).toEqual([]);
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    expect((await read()).offers).toEqual([]);
  });
  it("closes only explicit unique tasks across primary private chats", async () => {
    await task("I need to reserve a hotel by Friday");
    await task("I need to reserve a car");
    await send("Done", now);
    expect((await selectPrimary()).offers).toHaveLength(2);
    await send("Done, I already reserved the hotel", now);
    expect((await read()).offers.map((o) => o.title)).toEqual(["I need to reserve a car"]);
    await send("I reserved the car", now, await task("hello"));
    expect((await read()).offers).toEqual([]);
  });
  it("preserves ambiguous tasks across chats and ignores a shared chat", async () => {
    const chat = await task("I need to reserve a hotel");
    await task("I need to reserve a hotel tomorrow");
    await send("I reserved the hotel", now, chat);
    expect((await selectPrimary()).offers).toHaveLength(2);
    await send("I need to reserve a car", past);
    await send("I reserved the car", now, await task("hello", scope.botId, "member"));
    expect((await read()).offers).toHaveLength(3);
  });
  it("includes recently active older tasks ahead of idle newer ones", async () => {
    const chat = await task("hello");
    for (let i = 0; i < 21; i++) await task("hello");
    await send("I need to reserve a car", now, chat);
    expect((await selectPrimary()).offers[0]?.title).toBe("I need to reserve a car");
  });
  it("rechecks open deadlines outside both recent windows in main and private task chats", async () => {
    const deps = fixture();
    const main = await send("I need to send the proposal on 2026-12-31 at 15:00", past);
    const chat = await task("Necesito reservar el hotel el 2026-12-31 a las 16:00");
    expect((await selectPrimary()).offers).toHaveLength(2);
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance(deps, chat));
    await dispatch();
    for (const id of [threadId, chat]) {
      for (let i = 0; i < 61; i++) await send("thanks", now, id);
    }
    expect((await read()).offers).toHaveLength(2);
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    expect((await read()).offers).toHaveLength(2);
    await system.message.update({
      where: { id: main.id },
      data: { blocks: [{ kind: "text", text: "edited" }] },
    });
    expect((await read()).offers.map((o) => o.sources[0]?.quote)).toEqual([
      "Necesito reservar el hotel el 2026-12-31 a las 16:00",
    ]);
    await send("Ya reservé el hotel", new Date(), chat);
    await dispatch();
    expect((await read()).offers).toEqual([]);
    expect(deps.notifications.send).not.toHaveBeenCalled();
  });
  it("drops retained evidence on deletion, reset, loss of private scope and expiry", async () => {
    const deleted = await task("I need to send the contract on 2026-12-31 at 15:00");
    const reset = await task("I need to send the proposal on 2026-12-31 at 15:00");
    const shared = await task("I need to send the drawing on 2026-12-31 at 15:00");
    const active = "I need to send the invoice on 2026-12-31 at 15:00";
    await send(active, past);
    expect((await selectPrimary()).offers).toHaveLength(4);
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    expect((await read()).offers).toHaveLength(4);
    await system.message.deleteMany({ where: { threadId: deleted } });
    await system.thread.update({ where: { id: reset }, data: { contextStartSeq: 1 } });
    await system.thread.update({ where: { id: shared }, data: { memberUserId: "other-member" } });
    expect((await read()).offers.map((o) => o.title)).toEqual([active]);
    vi.setSystemTime(new Date("2026-12-31T15:00:00Z"));
    expect((await read()).offers).toEqual([]);
  });
  it("rechecks a previously reviewed main deadline even without a recent assistance dispatch", async () => {
    const deps = fixture();
    const source = await send("Tengo que enviar la propuesta el 2026-12-31 a las 15:00", past);
    deps.transport.mockImplementation(async () =>
      Response.json({ token: "expensive", maximumMicrounits: 3000 }),
    );
    await run(deps);
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    expect((await selectPrimary()).offers[0]?.sources[0]?.id).toBe(source.id);
    await system.message.delete({ where: { id: source.id } });
    expect((await read()).offers).toEqual([]);
  });
  it("isolates private evidence, invalidates stale writes and suppresses delivery after a correction", async () => {
    const deps = fixture();
    const { userId, spaceId } = scope;
    const other = await system.bot.create({
      data: { userId, spaceId, name: "Other", color: "ink" },
    });
    await system.thread.create({
      data: { userId, spaceId, botId: other.id },
    });
    await send("My train arrives in Berlin at 16:30 today.", past);
    const meeting = "I agreed to meet Kai at Berlin station at 16:00 today.";
    await task(meeting, other.id);
    await task(meeting, scope.botId, "other-member");
    const selected = await selectPrimary();
    expect(selected.controls.contact).toBe(false);
    expect(selected.offers).toEqual([]);
    const id = await task(meeting);
    const list = await read();
    expect(list.offers[0]?.kind).toBe("conflict");
    expect(list.offers[0]?.sources).toHaveLength(2);
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance(deps, id));
    await dispatch();
    expect(deps.notifications.send).not.toHaveBeenCalled();
    const config = await change(list.revision, {
      kind: "controls",
      controls: { ...list.controls, contact: true },
      mailboxVersion: null,
    });
    await expect(change(list.revision, { kind: "reset" })).rejects.toBeInstanceOf(AssistanceConflict);
    await send("Correction. My train arrives in Berlin at 15:30 today.", new Date(past.getTime() + 60000));
    expect((await read()).offers).toEqual([]);
    await dispatch();
    expect(deps.notifications.send).not.toHaveBeenCalled();
    const switched = await change(config.revision, {
      kind: "select",
      botId: other.id,
      version: config.bots.find((b) => b.id === other.id)!.version,
    });
    expect(switched.controls.contact).toBe(false);
    expect(switched.offers).toEqual([]);
    expect(deps.transport).not.toHaveBeenCalled();
  });
  it.each([
    ["quiet", 120],
    ["normal", 60],
    ["active", 30],
  ] as const)("paces distinct %s offers within one day and never repeats a delivery", async (pace, minutes) => {
    const deps = fixture();
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance(deps, threadId));
    await send("I need to prepare the proposal.", past);
    await send("I need to reserve a hotel.", new Date(past.getTime() + 1000));
    const enable = async () => {
      const list = await selectPrimary();
      expect(list.offers).toHaveLength(2);
      await change(list.revision, {
        kind: "controls",
        controls: { ...list.controls, contact: true, pace },
        mailboxVersion: null,
      });
    };
    vi.setSystemTime(new Date("2026-12-18T08:45:00Z"));
    await enable();
    await dispatch();
    expect(deps.notifications.send).not.toHaveBeenCalled();
    vi.setSystemTime(now);
    await Promise.all([dispatch(), dispatch()]);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    // PostgreSQL defaults use the database clock, outside Vitest's fake Date.
    const where = { threadId, role: "bot" as const };
    await system.message.updateMany({ where, data: { createdAt: now } });
    vi.setSystemTime(now.getTime() + (minutes / 2) * 60000);
    await dispatch();
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    vi.setSystemTime(now.getTime() + minutes * 60000);
    await Promise.all([dispatch(), dispatch()]);
    expect(deps.notifications.send).toHaveBeenCalledTimes(2);
    await system.message.updateMany({ where, data: { createdAt: new Date() } });
    const state = await read();
    expect(state.history.filter((r) => r.action === "sent").map((r) => r.id).sort())
      .toEqual(state.offers.map((o) => o.id).sort());
    await change(state.revision, { kind: "reset" });
    await enable();
    vi.setSystemTime(new Date("2026-12-19T10:00:00Z"));
    await dispatch();
    expect(deps.notifications.send).toHaveBeenCalledTimes(2);
    const messages = await system.message.findMany({ where });
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => m.clientNonce?.startsWith("follow-up:"))).toBe(true);
  });
  it.each([
    ["I need to send the report", "I finished the report", "I sent the report"],
    ["I need to pay the taxes", "I completed the taxes", "I paid the taxes"],
    ["Tengo que enviar el informe", "Terminé el informe", "He enviado el informe"],
    ["Necesito pagar los impuestos", "He terminado los impuestos", "Ya pagué los impuestos"],
  ])("requires the same action across private chats: %s", async (plan, unrelated, done) => {
    await task(plan);
    expect((await selectPrimary()).offers).toHaveLength(1);
    await send(unrelated, now);
    expect((await read()).offers).toHaveLength(1);
    await send(done, new Date(now.getTime() + 1000));
    expect((await read()).offers).toEqual([]);
  });
  it("keeps stopped types across history expiry and settings saves until reset", async () => {
    await send("I need to prepare the proposal", past);
    const list = await selectPrimary();
    const stopped = await change(list.revision, { kind: "rate", id: list.offers[0]!.id, action: "stop" });
    vi.setSystemTime(new Date("2027-01-03T12:00:00Z"));
    await send("I need to prepare the budget", new Date());
    const saved = await change(stopped.revision, {
      kind: "controls", controls: { ...stopped.controls, pace: "active" }, mailboxVersion: null,
    });
    expect(saved.offers).toEqual([]);
    expect((await change(saved.revision, { kind: "reset" })).offers.length).toBeGreaterThan(0);
  });
  it.each([
    ["UTC", "2026-12-18T18:50:00Z"],
    ["Europe/Madrid", "2027-03-27T17:50:00Z"],
    ["Europe/Madrid", "2027-10-30T16:50:00Z"],
  ])("sends an early morning conflict before quiet hours in %s on %s", async (timezone, instant) => {
    const evening = Date.parse(instant);
    vi.setSystemTime(evening);
    await system.user.update({ where: { id: scope.userId }, data: { timezone } });
    const deps = fixture();
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance(deps, threadId));
    await send("I need to prepare the proposal", new Date(evening - 120000));
    const list = await selectPrimary();
    await change(list.revision, {
      kind: "controls", controls: { ...list.controls, contact: true }, mailboxVersion: null,
    });
    await dispatch();
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    await send("My train arrives in Berlin tomorrow at 08:30.", new Date());
    await send("I agreed to meet Kai at Berlin station tomorrow at 08:00.", new Date());
    vi.setSystemTime(new Date(evening + 60000));
    await dispatch();
    expect(deps.jobs.enqueue).toHaveBeenLastCalledWith(followUpJob(threadId, "assist", new Date(evening + 9 * 60000)));
    vi.setSystemTime(new Date(evening + 9 * 60000));
    await dispatch();
    expect(deps.notifications.send).toHaveBeenCalledTimes(2);
  });
  it("never wakes a snoozed conflict during quiet hours or after the meeting", async () => {
    const deps = fixture();
    await send("My train arrives in Berlin tomorrow at 08:30.", past);
    await send("I agreed to meet Kai at Berlin station tomorrow at 08:00.", past);
    const list = await selectPrimary();
    vi.setSystemTime(new Date("2026-12-18T18:50:00Z"));
    const later = await change(list.revision, { kind: "rate", id: list.offers[0]!.id, action: "later" });
    await change(later.revision, {
      kind: "controls", controls: { ...later.controls, contact: true }, mailboxVersion: null,
    });
    for (const time of ["2026-12-18T18:59Z", "2026-12-18T21:00Z", "2026-12-19T09:00Z"]) {
      vi.setSystemTime(new Date(time));
      await runAsTenant(scope, () => dispatchAssistance(deps, threadId));
    }
    expect(deps.jobs.enqueue).not.toHaveBeenCalled();
    expect(deps.notifications.send).not.toHaveBeenCalled();
  });
  it("snoozes, stops and resets suggestions, deduplicates dispatch and pauses on model changes", async () => {
    const deps = fixture();
    await send("I need to prepare the proposal.", past);
    const list = await selectPrimary();
    const id = list.offers[0]!.id;
    const later = await change(list.revision, {
      kind: "rate",
      id,
      action: "later",
    });
    expect(later.offers[0]?.laterUntil).toBe(now.getTime() + 7200000);
    const stopped = await change(later.revision, {
      kind: "rate",
      id,
      action: "stop",
    });
    expect(stopped.offers).toEqual([]);
    const reset = await change(stopped.revision, { kind: "reset" });
    expect(reset.offers).toHaveLength(1);
    await change(reset.revision, {
      kind: "controls",
      controls: { ...reset.controls, contact: true, limit: 0 },
      mailboxVersion: null,
    });
    await run(deps);
    expect(deps.transport).not.toHaveBeenCalled();
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance(deps, threadId));
    await dispatch();
    expect(deps.notifications.send).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(now.getTime() + 7200001));
    await dispatch();
    await dispatch();
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    expect(JSON.stringify(deps.notifications.send.mock.calls)).not.toContain("proposal");
    const notice = (action: "show" | "read" | "push", id?: string) =>
      runAsTenant(scope, () => followUpNotice(db.prisma, scope, { action, id }, { level: "all", bots: {}, previews: false, mutedUntil: null, taskReplies: true }));
    const claims = await Promise.all([notice("show"),notice("show")]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const noticeId = (await read()).noticeId!;
    expect(claims.find(Boolean)).toEqual({ id: noticeId });
    expect(await notice("show")).toBeNull();
    expect(await notice("push", noticeId)).toBeNull();
    expect((await read()).noticeId).toBe(noticeId);
    await notice("read", noticeId);
    expect((await read()).noticeId).toBeUndefined();
    await system.bot.update({
      where: { id: scope.botId },
      data: { modelId: "changed" },
    });
    expect(await read()).toMatchObject({ confirm: true, offers: [] });
  });
  it("uses the authorized review for private drafts and drops them when consent changes",async()=>{
    const deps=fixture();
    const message=await send(text,past);
    const primary=await selectPrimary();
    const enabled=await change(primary.revision,{kind:"drafts",enabled:true});
    const original=deps.transport.getMockImplementation()!;
    deps.transport.mockImplementation(async(url,init)=>{
      const response=await original(url,init);
      if(String(url).endsWith("/quote"))return response;
      const result=await response.json();
      const choice=result.response.choices[0];
      choice.message.content=JSON.stringify({...JSON.parse(choice.message.content),drafts:[{
        kind:"commitment",sources:[{id:message.id}],text:"¿Podemos revisar la propuesta?"
      }]});
      return Response.json(result);
    });
    await run(deps);
    expect((await read()).offers[0]).toMatchObject({generated:true,draft:"¿Podemos revisar la propuesta?"});
    expect(deps.transport).toHaveBeenCalledTimes(2);
    expect((await change(enabled.revision,{kind:"drafts",enabled:false})).offers[0]?.generated).toBeUndefined();
  });
  it("requires a live personal assignment for both MCP tools and discards a revoked read",async()=>{
    const {userId,spaceId,botId}=scope;
    const secret=await system.secret.create({data:{userId,spaceId,kind:"mcp",ciphertext:"fixture"}});
    const server=await system.mcpServer.create({data:{userId,spaceId,name:"Personal",slug:"composio-connect",
      endpoint:"https://connect.composio.dev/mcp",transport:"streamable_http",secretId:secret.id}});
    await system.bot.update({where:{id:botId},data:{micoPreferences:{proactive:{enabled:true,every:"hourly"}}}});
    await system.routine.create({data:{...scope,threadId,name:"Look",prompt:"",active:true,crons:["0 * * * *"],createdByTokenName:PROACTIVE_LOOK_SOURCE}});
    await send("I need Maya's approval for Q-184 by Friday.",past);
    expect((await selectPrimary()).mailboxes).toEqual([]);
    const grant=await system.botMcpServer.create({data:{...scope,serverId:server.id,allowAllTools:false,allowedTools:["COMPOSIO_SEARCH_TOOLS"]}});
    expect((await read()).mailboxes).toEqual([]);
    await system.botMcpServer.update({where:{id:grant.id},data:{allowAllTools:true}});
    const state=await read();
    const box=state.mailboxes[0]!;
    expect(box.personal).toBe(true);
    await change(state.revision,{kind:"personalMail",id:box.id,version:box.version,account:"ca_own"});
    const deps=fixture();
    const callServerTool=vi.fn(async()=>{
      await system.botMcpServer.delete({where:{id:grant.id}});
      return {structuredContent:{data:{session:{id:"s"},toolkit_connection_statuses:[{toolkit:"gmail",has_active_connection:true,connected_account:{id:"ca_own"}}]}}};
    });
    await runAsTenant(scope,()=>dispatchAssistance({...deps,mcp:{callServerTool}},threadId));
    expect(callServerTool).toHaveBeenCalledOnce();
    expect((await read()).mailStatus).toBe("unavailable");
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(followUpJob(threadId,"assist",new Date(now.getTime()+1000)));
    expect(deps.transport).not.toHaveBeenCalled();
  });
  it("checks GitHub during three slow Gmail searches through the assistance worker", async () => {
    vi.stubEnv("MYCELLIOS_SHARED_COMPOSIO_ENABLED","true");
    const deps = fixture(), {userId,spaceId,botId} = scope;
    for (const provider of ["gmail","github"])
      await system.connection.create({data:{userId,spaceId,provider,connectorId:"composio",displayName:provider,status:"connected",providerRef:"ca_"+provider}});
    for(const n of [181,182,183]) await send("I can book the venue once Maya approves quote Q-"+n+".",past);
    await send("Review https://github.com/org/repo/pull/7",past);
    await selectPrimary();
    await system.bot.update({where:{id:botId},data:{micoPreferences:{proactive:{enabled:true,every:"hourly"}}}});
    await system.routine.create({data:{...scope,threadId,name:"Look",prompt:"",active:true,crons:["0 * * * *"],createdByTokenName:PROACTIVE_LOOK_SOURCE}});
    const view=await read(), account=view.githubAccounts![0]!, mail=view.mailboxes[0]!;
    const linked=await change(view.revision,{kind:"github",id:account.id,version:account.version});
    await change(linked.revision,{kind:"controls",controls:{...linked.controls,mailboxId:mail.id},mailboxVersion:mail.version});
    let gmail=0, github=0;
    let finish!: () => void;
    const checked = new Promise<void>(resolve => { finish = resolve; });
    let offline = false;
    const sha="a".repeat(40);
    const connector={async *execute(call){
      if(call.tool.startsWith("GMAIL")){
        gmail++;
        // The synthetic clock must not jump past the entire deadline while
        // the four fast GitHub calls are still in their database guards.
        if (gmail === 3) await Promise.race([checked, new Promise(resolve => setTimeout(resolve, 3000))]);
        vi.setSystemTime(Date.now()+30000);
        throw Error("timeout");
      }
      github++;
      if (offline) throw Error("unavailable");
      if (github === 4) finish();
      yield {type:"result",data:{data:call.tool==="GITHUB_GET_A_PULL_REQUEST"?
        {state:"open",merged:false,number:7,base:{repo:{full_name:"org/repo"}},head:{sha}}:
        {total_count:1,check_suites:[{head_sha:sha,status:"completed",conclusion:"failure"}]}}};
    }} satisfies Pick<ConnectorProvider,"execute">;
    const handlers=createBackgroundJobHandlers({...deps, executor:{connector},followUpNotifications:deps.notifications} as never);
    const job=followUpJob(threadId,"assist",now);
    await dispatchBackgroundJob(handlers,job.name,job.payload);
    expect(gmail).toBe(3);
    expect(github).toBe(4);
    expect((await read()).offers.some(o=>o.title.includes("Checks failed"))).toBe(true);
    expect(deps.notifications.send).not.toHaveBeenCalled();
    const state = await read();
    await change(state.revision,{kind:"controls",controls:{...state.controls,mailboxId:null,contact:true},mailboxVersion:null});
    offline=true;
    deps.jobs.enqueue.mockClear();
    await dispatchBackgroundJob(handlers,job.name,job.payload);
    const unavailable = await read();
    expect(unavailable.watches?.[0]?.error).toBe(true);
    expect(unavailable.offers.some(o=>o.title.includes("Checks failed"))).toBe(false);
    expect(deps.notifications.send).not.toHaveBeenCalled();
    const retry=deps.jobs.enqueue.mock.calls.at(-1)![0];
    expect(retry.availableAt!.getTime()).toBe(Date.now()+300000);
    vi.setSystemTime(retry.availableAt!);
    offline=false;
    await dispatchBackgroundJob(handlers,retry.name,retry.payload);
    expect(github).toBe(9);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
  });
  it("pins GitHub to the owner, stops and restores checks, and drops a replaced source",async()=>{
    vi.stubEnv("MYCELLIOS_SHARED_COMPOSIO_ENABLED","true");
    const deps=fixture(),{botId,userId,spaceId}=scope;
    const box=await system.connection.create({data:{userId,spaceId,provider:"github",connectorId:"composio",displayName:"Work",status:"connected",providerRef:"ca_work"}});
    await send("Review https://github.com/org/repo/pull/7",past);
    await selectPrimary();
    await system.bot.update({where:{id:botId},data:{micoPreferences:{proactive:{enabled:true,every:"hourly"}}}});
    await system.routine.create({data:{...scope,threadId,name:"Look",prompt:"",active:true,crons:["0 * * * *"],createdByTokenName:PROACTIVE_LOOK_SOURCE}});
    const view=await read(),account=view.githubAccounts![0]!;
    const configured=await change(view.revision,{kind:"github",id:box.id,version:account.version});
    const linked=await change(configured.revision,{kind:"controls",controls:{...configured.controls,contact:true},mailboxVersion:null});
    let calls=0;
    const sha="a".repeat(40);
    const connector={async *execute(call,context){
      expect(context.connectedConnections?.[0]?.providerRef).toBe("ca_work");
      calls++;
      yield {type:"result",data:{data:call.tool==="GITHUB_GET_A_PULL_REQUEST"?
        {state:"open",merged:false,number:7,base:{repo:{full_name:"org/repo"}},head:{sha}}:
        {total_count:1,check_suites:[{head_sha:sha,status:"completed",conclusion:"failure"}]}}};
    }} satisfies Pick<ConnectorProvider,"execute">;
    const dispatch=()=>runAsTenant(scope,()=>dispatchAssistance({...deps,connector},threadId));
    await dispatch();
    expect((await read()).offers[0]?.title).toContain("Checks failed");
    expect(calls).toBe(4);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    const stop=await change(linked.revision,{kind:"watch",id:"org/repo#7",enabled:false});
    await dispatch();
    expect((await read()).offers).toEqual([]);
    expect(calls).toBe(4);
    await change(stop.revision,{kind:"watch",id:"org/repo#7",enabled:true});
    await dispatch();
    expect(calls).toBe(8);
    expect(deps.notifications.send).toHaveBeenCalledOnce();
    const paused=await change((await read()).revision,{kind:"watch",id:"org/repo#7",enabled:false});
    await send([1,2,3,4,5].map(n=>"https://github.com/org/repo/pull/"+n).join(" "),now);
    expect((await read()).watches).toHaveLength(6);
    await expect(change(paused.revision,{kind:"watch",id:"org/repo#7",enabled:true})).rejects.toBeInstanceOf(AssistanceConflict);
    const room=await change(paused.revision,{kind:"watch",id:"org/repo#1",enabled:false});
    const restored=await change(room.revision,{kind:"watch",id:"org/repo#7",enabled:true});
    expect(restored.watches?.find(w=>w.id==="org/repo#7")?.stopped).toBe(false);
    let current = restored;
    for (const n of [2,3,4,5,7])
      current = await change(current.revision,{kind:"watch",id:"org/repo#"+n,enabled:false});
    expect((await read()).watches?.filter(w=>w.stopped)).toHaveLength(6);
    await dispatch();
    expect(calls).toBe(8);
    await system.connection.update({where:{id:box.id},data:{providerRef:"ca_replaced"}});
    await dispatch();
    expect(calls).toBe(8);
    expect((await read()).offers).toEqual([]);
    expect(deps.transport).not.toHaveBeenCalled();
  });
  it("rechecks Gmail against current Sent, ignores a withdrawal and stops immediately on revocation", async () => {
    const { userId, spaceId, botId } = scope;
    const deps = fixture();
    vi.stubEnv("MYCELLIOS_SHARED_COMPOSIO_ENABLED","true");
    const box = await system.connection.create({
      data: {
        userId,
        spaceId,
        provider: "gmail",
        connectorId: "composio",
        displayName: "Mail",
        status: "connected",
        providerRef: "ca_test",
      },
    });
    const plan = await send("I can book the venue once Maya approves quote Q-184.", past);
    expect((await selectPrimary()).mailboxes).toEqual([]);
    await system.bot.update({
      where: { id: botId },
      data: {
        micoPreferences: { proactive: { enabled: true, every: "hourly" } },
      },
    });
    await system.routine.create({
      data: {
        ...scope,
        threadId,
        name: "Proactive look",
        prompt: "",
        active: true,
        crons: ["0 * * * *"],
        createdByTokenName: PROACTIVE_LOOK_SOURCE,
      },
    });
    const state = await read();
    const selected = state.mailboxes.find((b) => b.id === box.id)!;
    const sent = {
      messageId: "out",
      threadId: "reference",
      sender: "me@example.test",
      to: "Maya <maya@example.test>",
      subject: "Quote Q-184",
      labelIds: ["SENT"],
      internalDate: past.getTime() - 1000,
    };
    const reply = {
      messageId: "in",
      threadId: "reference",
      sender: "maya@example.test",
      to: sent.sender,
      subject: "Re: Quote Q-184",
      labelIds: ["INBOX"],
      internalDate: past.getTime() + 1000,
      messageText: "I approve quote Q-184.",
    };
    const calls: string[] = [];
    const connector = {
      async *execute(call, context) {
        calls.push(call.tool);
        expect(context.connectedConnections?.map((c) => c.id)).toEqual([box.id]);
        yield {
          type: "result",
          data: {
            data: {
              messages: call.tool === "GMAIL_FETCH_EMAILS" ? [sent] : [sent, reply],
            },
          },
        };
      },
    } satisfies Pick<ConnectorProvider, "execute">;
    const dispatch = () => runAsTenant(scope, () => dispatchAssistance({ ...deps, connector }, threadId));
    await dispatch();
    expect(calls).toEqual([]);
    await expect(change(state.revision, { kind: "check" })).rejects.toBeInstanceOf(AssistanceConflict);
    const linked = await change(state.revision, {
      kind: "controls",
      controls: { ...state.controls, mailboxId: box.id },
      mailboxVersion: selected.version,
    });
    await dispatch();
    expect((await read()).offers[0]?.kind).toBe("unblocked");
    expect(deps.notifications.send).not.toHaveBeenCalled();
    const signal=await change(linked.revision,{kind:"signal",enabled:true});
    const ping=(key:string,event:string)=>inboxSignal(system,deps.jobs,"Bearer "+key,event);
    expect((await read()).signalKey).toBeUndefined();
    deps.jobs.enqueue.mockClear();
    expect(await ping(signal.signalKey!,"evt")).toBe(true);
    expect(await ping(signal.signalKey!,"evt")).toBe(true);
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(1);
    const start=Date.now();
    expect(await ping(signal.signalKey!,"evt2")).toBe(true);
    expect(await ping(signal.signalKey!,"evt3")).toBe(true);
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(2);
    expect(deps.jobs.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({
      availableAt:expect.any(Date),replaceKey:expect.not.stringMatching(/^follow-up:assist:/)
    }));
    const trailing=deps.jobs.enqueue.mock.calls[1]![0];
    expect(trailing.availableAt!.getTime()).toBeGreaterThan(start+10000);
    const rotated=await change(signal.revision,{kind:"signal",enabled:true});
    expect(await ping(signal.signalKey!,"other")).toBe(false);
    deps.jobs.enqueue.mockClear();
    deps.jobs.enqueue.mockRejectedValueOnce(Error("queue down"));
    await expect(ping(rotated.signalKey!,"retry")).rejects.toThrow("queue down");
    expect(await ping(rotated.signalKey!,"retry")).toBe(true);
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(2);
    expect(deps.jobs.enqueue.mock.calls[0]).toEqual(deps.jobs.enqueue.mock.calls[1]);
    const disabled=await change(rotated.revision,{kind:"signal",enabled:false});
    expect(await ping(rotated.signalKey!,"other")).toBe(false);
    const queued = await change(disabled.revision, { kind: "check" });
    expect(queued.offers[0]?.kind).toBe("unblocked");
    await system.message.update({ where: {id: plan.id}, data: { blocks: [{ kind:"text", text:"I can book a car once Maya approves quote Q-184." }] } });
    expect((await read()).offers.some(o => o.kind === "unblocked")).toBe(false);
    await change(queued.revision, {
      kind: "controls",
      controls: { ...linked.controls, contact: true },
      mailboxVersion: selected.version,
    });
    reply.messageText = "I withdraw approval for Q-184.";
    await dispatch();
    expect((await read()).offers.some((o) => o.kind === "unblocked")).toBe(false);
    expect(calls).toEqual([
      "GMAIL_FETCH_EMAILS",
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      "GMAIL_FETCH_EMAILS",
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
    ]);
    reply.messageText="Approved Q-184.\n-- \nMaya";
    const scan=await change((await read()).revision,{kind:"inbox",enabled:true});
    const partial={async *execute(call,context){
      if(call.tool==="GMAIL_FETCH_EMAILS" && String(call.args.query).includes("in:inbox")) {
        yield {type:"result",data:{data:{messages:[{...reply,messageText:"x".repeat(100001)}]}}};
      } else yield* connector.execute(call,context);
    }} satisfies Pick<ConnectorProvider,"execute">;
    await runAsTenant(scope,()=>dispatchAssistance({...deps,connector:partial},threadId));
    expect(scan.inbox).toBe(true);
    expect((await read()).offers.some(o=>o.kind==="unblocked")).toBe(true);
    const live=await change(scan.revision,{kind:"signal",enabled:true});
    await ping(live.signalKey!,"first");
    deps.jobs.enqueue.mockClear();
    const racing={async *execute(){
      await ping(live.signalKey!,"during-read");
      yield {type:"result",data:{data:{messages:[sent]}}};
    }} satisfies Pick<ConnectorProvider,"execute">;
    await runAsTenant(scope,()=>dispatchAssistance({...deps,connector:racing},threadId));
    expect(deps.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      availableAt:new Date(Date.now()+15_000),replaceKey:expect.stringMatching(/^inbox:/)
    }));
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(1);
    const beforeRevoke=calls.length;
    await system.connection.update({
      where: { id: box.id },
      data: { status: "revoked" },
    });
    await dispatch();
    expect((await read()).mailStatus).toBe("unavailable");
    expect(calls).toHaveLength(beforeRevoke);
    expect(deps.transport).not.toHaveBeenCalled();
  });
});
