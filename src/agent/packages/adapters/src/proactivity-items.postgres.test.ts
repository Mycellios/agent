import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem, createDb, runAsTenant, type PrismaClient } from "@mycellios/db";
import { DEFAULT_FOLLOW_UP_SETTINGS, MicoDefaults } from "@mycellios/contracts";
import { assistanceView, updateAssistance } from "./assistance.js";
import { proactivityItems } from "./proactivity-items.js";
import { followUpContext } from "./follow-ups.js";

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)("private chat follow-ups on encrypted PostgreSQL", () => {
  let db: ReturnType<typeof createDb>, system: PrismaClient;
  const scope = { userId: randomUUID(), spaceId: randomUUID(), botId: randomUUID() };
  const { userId, spaceId, botId } = scope;
  const threadId = randomUUID(),
    runId = randomUUID(),
    sourceMessageId = randomUUID(),
    original = randomUUID();
  const turn = { ...scope, threadId, runId, sourceMessageId, fence: 1 };
  const invoke = (args: unknown) =>
    runAsTenant(scope, () => proactivityItems(db.prisma, turn, args));
  const pending = () => runAsTenant(scope, () => assistanceView(db.prisma, scope));
  const connectPrimary = async () => {
    const before = await pending();
    const bot = before.bots.find((row) => row.id === botId)!;
    const jobs = {
      enqueue: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    return runAsTenant(scope, () =>
      updateAssistance(db.prisma, jobs, scope, {
        revision: before.revision,
        change: { kind: "connectChat", botId, version: bot.version },
      }),
    );
  };
  const list = async () => {
    const result = await invoke({ action: "list" });
    if (!("items" in result)) throw new Error("Expected a list");
    return result.items;
  };
  const prefs = async () =>
    MicoDefaults.parse(
      (await system.user.findUniqueOrThrow({ where: { id: userId } })).micoDefaults ?? {},
    );
  const text = "Tengo que entregar la propuesta a dirección";
  const command = async (body: string) =>
    system.message.update({
      where: { id: sourceMessageId },
      data: { blocks: [{ kind: "text", text: body }] },
    });
  beforeEach(async () => {
    db = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    const now = new Date(),
      past = new Date(+now - 60000);
    await system.user.create({
      data: { id: userId, name: "Owner", email: userId + "@example.invalid", timezone: "UTC" },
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
      data: {
        id: randomUUID(),
        userId,
        spaceId,
        organizationId: spaceId,
        role: "owner",
        createdAt: now,
      },
    });
    await system.bot.create({ data: { id: botId, spaceId, userId, name: "Mico", color: "ink" } });
    await system.thread.create({ data: { id: threadId, ...scope, nextMessageSeq: 2 } });
    for (const [seq, body] of [text, "Marca como hecha la propuesta"].entries()) {
      await system.message.create({
        data: {
          id: seq ? sourceMessageId : original,
          threadId,
          seq,
          role: "user",
          createdAt: seq ? now : past,
          blocks: [{ kind: "text", text: body }],
        },
      });
    }
    const task = await system.task.create({
      data: { ...scope, threadId, prompt: "current", status: "running" },
    });
    await system.run.create({
      data: {
        ...scope,
        id: runId,
        threadId,
        status: "running",
        taskId: task.id,
        trigger: "user",
        sourceMessageId,
        leaseFence: 1,
        leaseExpiresAt: new Date(+now + 600000),
        requestedByUserId: userId,
      },
    });
    const id = randomUUID();
    await system.localMemoryReview.create({
      data: {
        id,
        ...scope,
        threadId,
        generation: -1,
        lastSeq: 0,
        status: "completed",
        connectionDigest: "local-rules",
        idempotencyKey: id,
        result: {
          contextStart: 0,
          lastAlert: null,
          items: [
            {
              id: "opaque-internal-id",
              source: original,
              at: past.toISOString(),
              topic: "goal",
              title: "Entregar la propuesta",
              quote: text,
              evidenceHash: createHash("sha256").update(text).digest("hex"),
              due: null,
              notified: false,
            },
          ],
        },
      },
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    try {
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
  it("lists unchanged plans without source data and commits manual completion once", async () => {
    const items = await list();
    expect(items).toEqual([
      {
        ref: expect.stringMatching(/^plan:[a-f0-9]{64}$/),
        title: "Entregar la propuesta",
        due: null,
        laterUntil: null,
      },
    ]);
    const request = { action: "complete", ref: items[0]!.ref };
    expect(await invoke({ ...request, evidence: text })).toHaveProperty("error");
    expect(await invoke(request)).toEqual({ action: "complete" });
    expect(await invoke(request)).toHaveProperty("error");
    expect((await prefs()).planFeedback).toEqual([{ key: expect.any(String), done: true }]);
    expect(await list()).toEqual([]);
  });
  it("enforces the owner's action, changes references on snooze and hides a dismissed plan", async () => {
    const ref = (await list())[0]!.ref;
    expect(await invoke({ action: "dismiss", ref })).toHaveProperty("error");
    await command("Aplaza la propuesta dos horas");
    const before = Date.now();
    expect(await invoke({ action: "snooze", ref })).toMatchObject({ action: "snooze" });
    const item = (await list())[0]!;
    expect(item.laterUntil).toBeGreaterThanOrEqual(before + 7200000);
    expect(item.ref).not.toEqual(ref);
    await command("Descarta la propuesta");
    expect(await invoke({ action: "dismiss", ref })).toHaveProperty("error");
    expect(await invoke({ action: "dismiss", ref: item.ref })).toEqual({ action: "dismiss" });
    expect(await list()).toEqual([]);
  });
  it("matches the primary projection once, respects snooze in the list and the prompt, and allows a later new task", async () => {
    const before = await connectPrimary();
    expect(before.offers).toHaveLength(1);
    expect(await list()).toHaveLength(1);
    const [entry] = await list();
    await command("Aplaza la propuesta dos horas");
    const action = await invoke({ action: "snooze", ref: entry!.ref });
    expect(action).toMatchObject({ action: "snooze" });
    const after = await pending();
    expect(after.offers[0]?.laterUntil).toEqual((await list())[0]?.laterUntil);
    expect(after.offers[0]?.laterUntil).toBeGreaterThan(Date.now());
    const context = await runAsTenant(scope, () => followUpContext(db.prisma, threadId, false));
    expect(context).not.toContain("propuesta");
    await command("Marca como hecha la propuesta");
    const [current] = await list();
    expect(await invoke({ action: "complete", ref: current!.ref })).toEqual({ action: "complete" });
    expect((await pending()).offers).toEqual([]);
    const time = new Date();
    await system.thread.update({ where: { id: threadId }, data: { nextMessageSeq: 3 } });
    const next = await system.message.create({
      data: {
        threadId,
        seq: 2,
        role: "user",
        createdAt: time,
        blocks: [{ kind: "text", text }],
      },
    });
    const id = randomUUID();
    await system.localMemoryReview.create({
      data: {
        id,
        ...scope,
        threadId,
        generation: -1,
        lastSeq: 2,
        status: "completed",
        connectionDigest: "local-rules",
        idempotencyKey: id,
        result: {
          contextStart: 0,
          lastAlert: null,
          items: [
            {
              id: "opaque-internal-id",
              source: next.id,
              at: time.toISOString(),
              topic: "goal",
              title: "Entregar la propuesta",
              quote: text,
              evidenceHash: createHash("sha256").update(text).digest("hex"),
              due: null,
              notified: false,
            },
          ],
        },
      },
    });
    expect((await pending()).offers).toHaveLength(1);
    expect(await invoke({ action: "complete", ref: current!.ref })).toHaveProperty("error");
  });
  it("snoozes and dismisses a verified local suggestion before a review, never sending the draft", async () => {
    await system.localMemoryReview.deleteMany({ where: { ...scope, generation: -1 } });
    const before = await connectPrimary();
    expect(before.offers).toHaveLength(1);
    const [suggestion] = await list();
    expect(suggestion?.ref).toMatch(/^offer:/);
    expect(JSON.stringify(suggestion)).not.toContain("draft");
    await command("Aplaza la propuesta");
    expect(await invoke({ action: "snooze", ref: suggestion!.ref })).toMatchObject({
      action: "snooze",
    });
    expect((await pending()).offers[0]?.laterUntil).toBeGreaterThan(Date.now());
    await command("Descarta la propuesta");
    const ref = (await list())[0]!.ref;
    expect(await invoke({ action: "dismiss", ref })).toEqual({ action: "dismiss" });
    expect((await pending()).offers).toEqual([]);
    expect(await list()).toEqual([]);
    expect(await system.message.count({ where: { threadId } })).toBe(2);
  });
  it("refuses obsolete history, editing, superseded leases and pending reviews", async () => {
    const ref = (await list())[0]!.ref;
    const request = { action: "complete", ref };
    const id = randomUUID();
    await system.localMemoryReview.create({
      data: {
        id,
        ...scope,
        threadId,
        generation: -1,
        lastSeq: 1,
        status: "submitted",
        connectionDigest: "pending",
        idempotencyKey: id,
      },
    });
    expect(await invoke(request)).toHaveProperty("error");
    await system.localMemoryReview.delete({ where: { id } });
    await system.message.update({
      where: { id: original },
      data: { blocks: [{ kind: "text", text: "Replaced" }] },
    });
    expect(await list()).toEqual([]);
    await system.message.update({
      where: { id: original },
      data: { blocks: [{ kind: "text", text }] },
    });
    await system.thread.update({
      where: { id: threadId },
      data: { historyCompactionGeneration: 1 },
    });
    expect(await list()).toEqual([]);
    expect(await invoke(request)).toHaveProperty("error");
    await system.run.update({ where: { id: runId }, data: { leaseFence: 2 } });
    expect(await invoke({ action: "list" })).toHaveProperty("error");
    expect((await prefs()).planFeedback).toBeUndefined();
  });
  it("permits plans from another private Mico only through the selected primary and current consent", async () => {
    const other = { userId, spaceId, botId: randomUUID(), threadId: randomUUID() };
    const past = new Date(Date.now() - 120000),
      id = randomUUID();
    await system.bot.create({
      data: { id: other.botId, spaceId, userId, name: "Peer", color: "ink" },
    });
    await system.thread.create({
      data: { id: other.threadId, botId: other.botId, userId, spaceId, nextMessageSeq: 1 },
    });
    const body = "Tengo que llamar al dentista";
    const source = await system.message.create({
      data: {
        threadId: other.threadId,
        seq: 0,
        role: "user",
        createdAt: past,
        blocks: [{ kind: "text", text: body }],
      },
    });
    await system.localMemoryReview.create({
      data: {
        id,
        ...other,
        generation: -1,
        lastSeq: 0,
        status: "completed",
        connectionDigest: "local-rules",
        idempotencyKey: id,
        result: {
          contextStart: 0,
          lastAlert: null,
          items: [
            {
              id: "peer",
              source: source.id,
              at: past.toISOString(),
              topic: "goal",
              title: "Llamar al dentista",
              quote: body,
              evidenceHash: createHash("sha256").update(body).digest("hex"),
              due: null,
              notified: false,
            },
          ],
        },
      },
    });
    expect((await list()).some((item) => item.title.includes("dentista"))).toBe(false);
    await connectPrimary();
    const peer = (await list()).find((item) => item.title.includes("dentista"))!;
    expect(peer.ref).toMatch(/^plan:/);
    await command("Marca como hecho llamar al dentista");
    // A main chat is archived with its Mico. Only side threads have their own lifecycle.
    await system.bot.update({ where: { id: other.botId }, data: { archivedAt: new Date() } });
    expect(await invoke({ action: "complete", ref: peer.ref })).toHaveProperty("error");
    expect((await list()).some((item) => item.title.includes("dentista"))).toBe(false);
    expect((await prefs()).planFeedback).toBeUndefined();
    await system.bot.update({ where: { id: other.botId }, data: { archivedAt: null } });
    const current = (await list()).find((item) => item.title.includes("dentista"))!;
    expect(await invoke({ action: "complete", ref: current.ref })).toEqual({ action: "complete" });
    expect((await pending()).offers.some((item) => item.title.includes("dentista"))).toBe(false);
    expect((await list()).map((item) => item.title)).toEqual(["Entregar la propuesta"]);
  });
  it("rechecks owner, source, tool and feature switches after admission", async () => {
    const request = { action: "list" };
    await system.run.update({ where: { id: runId }, data: { requestedByUserId: randomUUID() } });
    expect(await invoke(request)).toHaveProperty("error");
    await system.run.update({
      where: { id: runId },
      data: { requestedByUserId: userId, trigger: "routine" },
    });
    expect(await invoke(request)).toHaveProperty("error");
    await system.run.update({ where: { id: runId }, data: { trigger: "user" } });
    await system.message.update({
      where: { id: sourceMessageId },
      data: { clientNonce: "call:test:test" },
    });
    expect(await invoke(request)).toHaveProperty("error");
    await system.message.update({ where: { id: sourceMessageId }, data: { clientNonce: null } });
    await system.bot.update({
      where: { id: botId },
      data: { disabledBuiltinTools: ["proactivity_items"] },
    });
    expect(await invoke(request)).toHaveProperty("error");
    await system.bot.update({ where: { id: botId }, data: { disabledBuiltinTools: [] } });
    vi.stubEnv("MYCELLIOS_FOLLOW_UPS", "false");
    expect(await invoke(request)).toHaveProperty("error");
    vi.unstubAllEnvs();
    await system.user.update({
      where: { id: userId },
      data: { micoDefaults: { followUps: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } } },
    });
    expect(await invoke(request)).toHaveProperty("error");
  });
});
