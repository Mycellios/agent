import { randomUUID } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { EncryptedSecretStore, serializeModelSecret } from "@mycellios/adapters";
import { asSystem, createDb } from "@mycellios/db";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";

function response(text: string) {
  const item = { type: "message", id: "msg_1", role: "assistant", content: [] };
  const part = { type: "output_text", text: "" };
  const events = [
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.content_part.added", output_index: 0, item_id: item.id, content_index: 0, part },
    { type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { ...item, content: [{ ...part, text }] } },
    { type: "response.completed", response: { id: "resp_1", status: "completed",
      usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 } } },
  ];
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

describe.skipIf(!process.env.VERIFY_DATABASE || !process.env.DATABASE_URL)("direct chat (PostgreSQL)", () => {
  const spaceId = randomUUID();
  const userId = randomUUID();
  const peerId = randomUUID();
  const email = (id: string) => `${id}@example.test`;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    const system = asSystem(db.prisma);
    await system.organization.create({ data: { id: spaceId, name: "Chat", slug: spaceId, createdAt: new Date() } });
    await system.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Shared" } });
    for (const id of [userId, peerId]) {
      await system.user.create({ data: { id, name: "Member", email: email(id), emailVerified: true } });
      await system.member.create({ data: { id: randomUUID(), organizationId: spaceId, userId: id,
        role: id === userId ? "owner" : "member", createdAt: new Date() } });
      await system.spaceMember.create({ data: { id: randomUUID(), organizationId: spaceId, spaceId, userId: id, createdAt: new Date() } });
    }
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const system = asSystem(db.prisma);
    await system.organization.deleteMany({ where: { id: spaceId } });
    await system.user.deleteMany({ where: { id: { in: [userId, peerId] } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("continues a private project conversation with a personal connection and no Mico", async () => {
    vi.stubEnv("RAKAZO_LIVE_MODEL_CATALOG", "off");
    const requests: { input: unknown; tools?: unknown[]; model: string; authorized: boolean }[] = [];
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
    const access = `header.${Buffer.from(JSON.stringify(claims)).toString("base64")}.fixture`;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const bytes = Buffer.from(await request.arrayBuffer());
      const body = JSON.parse((bytes[0] === 0x28 ? zstdDecompressSync(bytes) : bytes).toString());
      requests.push({ ...body, authorized: request.headers.get("authorization") === `Bearer ${access}` });
      return response(requests.length === 1 ? "First answer" : "Next answer");
    });
    const secrets = new EncryptedSecretStore(randomUUID());
    const credential = { type: "oauth", access, refresh: "fixture", expires: Date.now() + 3600000 };
    const secret = await secrets.put(JSON.stringify({ kind: "oauth", credential }), {
      userId, spaceId, operationId: "fixture", traceId: "fixture", signal: AbortSignal.timeout(15000),
    });
    const system = asSystem(db.prisma);
    await system.secret.create({ data: { id: secret.id, userId, kind: "model", ciphertext: secret.ciphertext } });
    const provider = "openai-codex";
    const connection = await system.userModelCredential.create({
      data: { userId, provider, secretId: secret.id, label: "Personal" },
    });
    const router = createRouter({ prisma: db.prisma, secrets, env: { sandboxProvider: "fake" },
      dataDir: process.cwd() } as unknown as RouterDeps);
    const client = (id: string) => createRouterClient(router, {
      context: { actor: { userId: id, spaceId, email: email(id), isDeploymentOwner: false } },
    }).development;
    const owner = client(userId);
    const peer = client(peerId);
    const choices = await owner.directModels({});
    const choice = choices.find(entry => entry.provider === provider && entry.credentialId === connection.id);
    expect(choice).toBeDefined();
    const model = { provider, credentialId: connection.id, id: choice!.id };
    const id = randomUUID();
    const projectId = randomUUID();
    await owner.saveProject({ id: projectId, name: "Demo" });
    const chat = { id, projectId, model };
    const first = await owner.directSend({ ...chat, revision: 0, text: "First question" });
    expect(first.revision).toBe(1);
    await owner.directSend({ ...chat, revision: first.revision, text: "Next question" });
    expect(await owner.directList({})).toEqual([{ id, projectId, title: "First question" }]);
    expect(await owner.directRead({ id })).toEqual({ model, revision: 2, messages: [
      { role: "user", text: "First question" }, { role: "assistant", text: "First answer" },
      { role: "user", text: "Next question" }, { role: "assistant", text: "Next answer" },
    ] });
    expect(await peer.directList({})).toEqual([]);
    expect(await peer.directModels({})).toEqual([]);
    await expect(peer.directRead({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(peer.directSend({ ...chat, revision: 2, text: "Foreign" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.authorized).toBe(true);
      expect(request.model).toBe(model.id);
      expect(request.tools ?? []).toEqual([]);
    }
    expect(JSON.stringify(requests[1]!.input)).toMatch(/First question.*First answer.*Next question/);
    expect(await system.bot.count({ where: { spaceId } })).toBe(0);
  }, 30000);

  it("uses only the owner's funded managed route, with a bounded quote and no implicit replay", async () => {
    const secrets = new EncryptedSecretStore(randomUUID());
    const apiKey = randomUUID();
    const provider = "openai-compatible";
    const secret = await secrets.put(serializeModelSecret({
      kind: "openai_compatible", apiKey, baseUrl: "https://www.mycellios.com/v1",
      headers: { "x-mycellios-funding": "contribution-credits" },
      enabledModelIds: ["mycellios/managed/free"], maxTokens: 1024,
    }), { userId: peerId, spaceId, operationId: "fixture", traceId: "fixture", signal: AbortSignal.timeout(15000) });
    const system = asSystem(db.prisma);
    await system.secret.create({ data: { id: secret.id, userId: peerId, kind: "model", ciphertext: secret.ciphertext } });
    const connection = await system.userModelCredential.create({
      data: { userId: peerId, provider, secretId: secret.id, label: "Mycellios" },
    });
    const pricing = { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0", output: "0" };
    const free = { id: "mycellios/managed/free", processing: "external", modality: "text", pricing };
    const paid = { ...free, id: "mycellios/managed/vast/muse", max_output_tokens: 512, pricing: { ...pricing, request: "0.01" } };
    let available = 0, maximum = 10000, status = 200;
    const releases: number[] = [];
    const requests: Request[] = [];
    const transport: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      expect(url.origin).toBe("https://www.mycellios.com");
      expect(req.headers.get("authorization") === "Bearer " + apiKey).toBe(true);
      if (url.pathname === "/v1/models") return Response.json({ data: [free, paid, { ...paid, id: "mycellios/managed/disabled", available: false }] });
      if (url.pathname === "/v1/account/economy") return Response.json({
        object: "economic_account", asset: "MYC_MICROCREDITS", balanceMicrounits: 20000, lifetimeMicrounits: 20000,
        availableMicrounits: available, settledJobs: 0, contributionFundingSupported: true,
      });
      expect(req.headers.get("x-mycellios-funding")).toBe("contribution-credits");
      if (url.pathname === "/v1/managed/quote") return Response.json({ maximumMicrounits: maximum });
      expect(url.pathname).toBe("/v1/chat/completions");
      requests.push(req);
      const release = releases.shift();
      if (release) return Response.json({ status: "released", requestId: "fixture-release" }, { status: release });
      return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Answer" } }] }, { status });
    };
    const router = createRouter({ prisma: db.prisma, secrets, env: { sandboxProvider: "fake" },
      modelConnectionFetch: transport, dataDir: process.cwd() } as unknown as RouterDeps);
    const client = (id: string) => createRouterClient(router, {
      context: { actor: { userId: id, spaceId, email: email(id), isDeploymentOwner: false } },
    }).development;
    const owner = client(peerId);
    const choices = await owner.directModels({});
    expect(choices.find(m => m.id === paid.id)).toMatchObject({ priceLabel: "0.01 Credits / request · 4% included" });
    expect(choices.map(m => m.billing).sort()).toEqual(["credits", "free"]);
    const model = { provider, id: paid.id, credentialId: connection.id, billing: "credits" as const };
    const chat = { id: randomUUID(), revision: 0, projectId: null, model, text: "Hello" };
    await expect(client(userId).directSend(chat)).rejects.toThrow();
    await expect(owner.directSend({ ...chat, model: { ...model, billing: "free" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.directSend({ ...chat, model: { ...model, credentialId: "foreign" } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.directSend(chat)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    const freeChat = { ...chat, id: randomUUID(), model: { ...model, id: free.id, billing: "free" as const } };
    await expect(owner.directSend(freeChat)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    expect(requests).toHaveLength(0);
    maximum = 0;
    await owner.directSend(freeChat);
    expect(requests[0]!.headers.get("x-mycellios-max-credit-microunits")).toBe("0");
    maximum = 10000;
    available = 9000;
    await expect(owner.directSend(chat)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    expect(requests).toHaveLength(1);
    available = 20000;
    status = 202;
    await expect(owner.directSend(chat)).rejects.toMatchObject({ code: "DIRECT_PENDING" });
    available = 0;
    await expect(owner.directSend(chat)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    available = 20000;
    expect(requests).toHaveLength(2);
    status = 200;
    expect((await owner.directSend(chat)).messages.at(-1)?.text).toBe("Answer");
    expect(requests).toHaveLength(3);
    expect(requests[2]!.headers.get("idempotency-key")).toMatch(/^direct-[a-f0-9]{64}$/);
    expect(requests[2]!.headers.get("idempotency-key")).toBe(requests[1]!.headers.get("idempotency-key"));
    expect(requests[2]!.headers.get("x-mycellios-max-credit-microunits")).toBe("10000");
    expect(await requests[2]!.json()).toEqual({ model: paid.id, max_tokens: 512, messages: [{ role: "user", content: "Hello" }] });
    const retry = { ...chat, id: randomUUID() };
    releases.push(409);
    status = 202;
    await expect(owner.directSend(retry)).rejects.toMatchObject({ code: "DIRECT_PENDING" });
    expect(requests).toHaveLength(5);
    const key = (index: number) => requests[index]!.headers.get("idempotency-key");
    expect(key(3)).not.toBe(key(4));
    status = 200;
    releases.push(202);
    expect((await owner.directSend(retry)).messages.at(-1)?.text).toBe("Answer");
    expect(key(3)).toBe(key(5));
    expect(key(4)).toBe(key(6));
    expect(requests[6]!.headers.get("x-mycellios-max-credit-microunits")).toBe("10000");
    releases.push(409, 409, 409);
    await expect(owner.directSend({ ...chat, id: randomUUID() })).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    expect(requests).toHaveLength(10);
    expect(await system.bot.count({ where: { spaceId } })).toBe(0);
  }, 30000);
});
