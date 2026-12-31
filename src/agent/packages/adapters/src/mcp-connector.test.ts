import { formatUntrustedDeliveryPayload } from "@mycellios/core";
import { bindGymRun, gymBot, gymOrigin, verifyDelivery } from "./mico-direction-proof.js";
import { hash, generateKeyPairSync, verify } from "node:crypto";
import { writeFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { createLogger, createTestSink, getLogger, installLogger } from "@mycellios/logging";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { TemporaryMcpFailure } from "./connector-safety.js";
import { InfisicalSecretStore } from "./infisical-secret-store.js";
import { allowlistDrift, McpConnector } from "./mcp-connector.js";
import { McpOAuthBroker, type OAuthMaterial, StoredMcpOAuthProvider } from "./mcp-oauth.js";
import { McpSession } from "./mcp-transport.js";
import { InMemoryRealtimeFanout } from "./realtime.js";
import { migrateSecrets } from "./secret-migration.js";
import { ComposedSecretStore } from "./secret-store-factory.js";
import { infisicalFake } from "./secret-store-fake.js";
import { EncryptedSecretStore } from "./secrets.js";

afterEach(() => vi.unstubAllGlobals());

describe("MCP managed tailnet admission", () => {
  function setup() {
    const allowed = new Set(["mico-a", "mico-b"]);
    const server = { id: "private", name: "Private", slug: "private", revision: 1,
      networkId: "network-a", endpoint: "https://mcp.tail123.ts.net/mcp", transport: "streamable_http", secretId: null, args: [] };
    const assignment = { server, serverId: server.id, spaceId: "s", userId: "u", allowAllTools: true, allowedTools: [] };
    const prisma = {
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      mcpServer: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    };
    const state = { failNext: false, initializations: 0 };
    const requests = vi.fn(mcpFetch(state, server.endpoint));
    const tailnets = {
      authorize: vi.fn(async (_id: string, context: { botId?: string }) => {
        if (!allowed.has(context.botId ?? "")) throw new Error("Mico is not authorized for this network");
      }),
      transport: vi.fn(async () => ({ managedFetch: requests })),
    };
    const connector = new McpConnector(prisma as never, {} as never, { tailnets: tailnets as never });
    const context = { operationId: "test", traceId: "test", spaceId: "s", userId: "u", botId: "mico-a", signal: new AbortController().signal };
    return { allowed, state, requests, connector, context, server };
  }
  it("offers no private tools to a Mico without the network grant", async () => {
    const f = setup(); f.allowed.clear();
    try {
      expect(await f.connector.discoverTools(f.context)).toEqual([]);
      expect(f.requests).not.toHaveBeenCalled();
    } finally { await f.connector.close(); }
  });
  it.each([503, 403])("keeps only a safe retry classification for HTTP %s", async (code) => {
    const f = setup();
    const failure = new StreamableHTTPError(code, "Bearer private-example");
    const call = vi.spyOn(McpSession.prototype, "callTool").mockRejectedValueOnce(failure);
    const list = vi.spyOn(McpSession.prototype, "listTools").mockRejectedValueOnce(failure);
    try {
      for (const read of [
        () => f.connector.callServerTool(f.server as never, f.context, "read", {}),
        () => f.connector.listServerTools(f.server as never, f.context),
      ]) {
        const error = await read().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof TemporaryMcpFailure).toBe(code === 503);
        expect(String(error)).toContain("[redacted]");
        expect(String(error)).not.toContain("private-example");
        expect((error as Error).cause).toBeUndefined();
      }
    } finally {
      call.mockRestore();
      list.mockRestore();
      await f.connector.close();
    }
  });
  it("never shares a private session between two Micos", async () => {
    const f = setup();
    try {
      expect(await f.connector.discoverTools(f.context)).toHaveLength(1);
      expect(await f.connector.discoverTools({ ...f.context, botId: "mico-b" })).toHaveLength(1);
      expect(f.state.initializations).toBe(2);
    } finally { await f.connector.close(); }
  });
  it("rechecks the network grant before executing on an existing session", async () => {
    const f = setup();
    try {
      await f.connector.discoverTools(f.context);
      const before = f.requests.mock.calls.length;
      f.allowed.clear();
      const events = [];
      for await (const event of f.connector.execute({ tool: "mcp__private__read", args: {}, executionId: "test",
        route: { connectorId: "mcp", resourceId: f.server.id, toolName: "read" } }, f.context)) events.push(event);
      expect(events).toMatchObject([{ type: "error", message: expect.stringContaining("not authorized") }]);
      expect(f.requests).toHaveBeenCalledTimes(before);
    } finally { await f.connector.close(); }
  });
});

/** Discovery of a failed server offers only its stand-in "unavailable" tool. */
const unavailableOnly = (slug = "demo") => [
  expect.objectContaining({
    name: `mcp__${slug}__unavailable`,
    route: expect.objectContaining({ toolName: "__rakazo_unavailable" }),
  }),
];

const SERVER = {
  id: "server-1",
  slug: "demo",
  transport: "streamable_http",
  endpoint: "https://mcp.example.test/mcp",
  secretId: null,
  args: [],
  revision: 1,
};

const ASSIGNMENT = {
  botId: "bot-1",
  serverId: "server-1",
  spaceId: "w1",
  userId: "u1",
  allowAllTools: true,
  allowedTools: [],
  server: SERVER,
};

const TEST_NETWORK = {
  // Read the global per call so a fetch stubbed after construction still wins.
  fetch: (input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init),
  resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
};

function logicalHref(input: string | URL | Request, init?: RequestInit): string {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? String(input) : input.url,
  );
  const host = new Headers(input instanceof Request ? input.headers : init?.headers).get("host");
  if (host) url.host = host;
  return url.href;
}

function mcpFetch(
  state: {
    failNext: boolean;
    initializations: number;
    /** Tool requests to answer 404, as a server that expired the session. */
    sessionNotFound?: number;
    /** Overrides the 404 with another rejection, e.g. the SDK's 400 after a restart. */
    sessionNotFoundResponse?: { status: number; body: string };
    rejectedRequests?: string[];
    headers?: Record<string, string>[];
    tools?: Array<{
      name: string;
      description?: string;
      inputSchema: Record<string, unknown>;
      annotations?: { readOnlyHint?: boolean };
    }>;
    proofs?: unknown[];
    receipts?: Record<string, unknown>[];
    calls?: string[];
  },
  expectedUrl = "https://mcp.example.test/mcp",
) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    state.headers?.push(Object.fromEntries(request.headers.entries()));
    if (logicalHref(input, init) !== expectedUrl)
      throw new Error(`Unexpected request: ${logicalHref(input, init)}`);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (state.failNext) return new Response("boom", { status: 500 });
    const message = JSON.parse(await request.text()) as {
      id?: number;
      method?: string;
      params?: { name?: string; _meta?: Record<string, unknown> };
    };
    if (
      (message.method === "tools/call" || message.method === "tools/list") &&
      state.sessionNotFound
    ) {
      state.sessionNotFound -= 1;
      state.rejectedRequests?.push(message.method);
      const rejection = state.sessionNotFoundResponse ?? { status: 404, body: "Session not found" };
      return new Response(rejection.body, { status: rejection.status });
    }
    if (message.method === "initialize") {
      state.initializations += 1;
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "test", version: "1" },
        },
      });
    }
    if (message.method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: state.tools ?? [{ name: "echo", inputSchema: { type: "object" } }],
        },
      });
    }
    if (message.method === "tools/call") {
      const receipt = message.params?.name === verifyDelivery ? state.receipts?.shift() : undefined;
      state.proofs?.push(message.params?._meta?.["mycellios.dev/direction"]);
      if (message.params?.name) state.calls?.push(message.params.name);
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result: receipt ? { structuredContent: receipt, content: [{ type: "text", text: JSON.stringify(receipt) }] }
          : { content: [{ type: "text", text: "ok" }] },
      });
    }
    return new Response(null, { status: 202 });
  });
}

describe("MCP connector session cache", () => {
  it.each([
    ["user", "Here is a photo", true],
    ["follow_up", "👍", false],
    ["user", "Start the plan", false],
    ["follow_up", "Voice reply", false],
  ] as const)("preserves native JGym access after a private %s answer (%s)", async (trigger, prompt, attachment) => {
    const tenant = { spaceId: "w1", userId: "u1", botId: gymBot };
    const context = { ...tenant, runId: "run", operationId: "op", traceId: "trace", signal: new AbortController().signal };
    const source = { seq: 1, role: "user", threadId: "main", authorUserId: null, botId: null,
      blocks: [{ kind: "text", text: "Review my routine" }] };
    const run = { trigger, task: { prompt }, threadId: "main", routineId: null, sourceMessageId: "source",
      thread: { ...tenant, groupId: null, taskBotId: null, deleteAfter: null, memberUserId: null, externalConversationId: null },
      sourceMessage: source, steeringMessages: [] };
    const findFirst = vi.fn().mockResolvedValue(run);
    const history = vi.fn().mockResolvedValue([
      { id: "ask", role: "bot", botId: gymBot, threadId: "main", runId: "run", seq: 2,
        blocks: [{ kind: "ask", text: "Continue?", status: "answered", answer: prompt,
          ...(attachment ? { answerMessageId: "reply" } : {}) }] },
      ...(attachment ? [{ ...source, id: "reply", seq: 3, runId: "run",
        blocks: [{ kind: "text", text: prompt }, { kind: "file", name: "routine.jpg" }] }] : []),
    ]);
    const db = { run: { findFirst }, message: { findMany: history }, event: { findMany: async () => [] } } as never;
    bindGymRun(context, { trigger, prompt, leaseOwner: "worker", leaseFence: 7, threadId: "main", sourceMessageId: "source" });
    for (const tool of ["jarvis_jgym_read", "jarvis_jgym_mutate"]) {
      expect(await gymOrigin(db, context, tool)).toEqual(["owner", "run"]);
    }
    expect(history).not.toHaveBeenCalled();
    for (const changed of [{ task: { prompt: "different" } },
      { steeringMessages: [{ ...tenant, originTrigger: "webhook", message: source }] }]) {
      findFirst.mockResolvedValueOnce({ ...run, ...changed });
      await expect(gymOrigin(db, context, "jarvis_jgym_mutate")).rejects.toThrow();
    }
  });

  it.each([
    ["user", "renew"], ["webhook", "renew"], ["user", "foreign"], ["webhook", "owner"],
    ["webhook", "swap"], ["user", "permissions"], ["webhook", "replacement"],
  ] as const)("rechecks private JGym after cold OAuth refresh (%s, %s)", async (trigger, change) => {
    const tenant = { spaceId: "w1", userId: "u1", botId: gymBot };
    const context = { ...tenant, runId: "run", operationId: "op", traceId: "trace", signal: new AbortController().signal };
    const text = "Read my training";
    const script = trigger === "webhook";
    const prompt = script ? formatUntrustedDeliveryPayload("[Mico Script message]", { text }) : text;
    const turn = { trigger, prompt, threadId: "main", sourceMessageId: "message" };
    bindGymRun(context, { ...turn, leaseOwner: "worker", leaseFence: 7 });
    const run = { ...turn, task: { prompt }, thread: tenant, steeringMessages: [], routineId: null,
      sourceMessage: { seq: 1, role: "user", threadId: "main", authorUserId: null, botId: null,
        clientNonce: script ? "mico-script:receipt" : null, blocks: [{ kind: "text", text: prompt }] } };
    const delivery = { id: "receipt", keyDigest: "a".repeat(64),
      requestDigest: hash("sha256", JSON.stringify(["message", text, "main"])) };
    const read = "jarvis_jgym_read";
    const server = { ...SERVER, spaceId: "w1", userId: "u1", enabled: true, secretId: "old",
      networkId: null, allMicos: false, accountWide: false };
    const assignment = { ...ASSIGNMENT, ...tenant, id: "assignment", server, allowAllTools: false,
      allowedTools: [read, verifyDelivery] };
    const issuer = "https://auth.example.test";
    const stored = new Map([["old", JSON.stringify({ oauth: {
      tokens: { token_type: "Bearer", access_token: "expired-token", refresh_token: "old-refresh", expires_in: 60 },
      obtainedAt: 0, clientInformation: { client_id: "client" },
      discoveryState: { authorizationServerUrl: issuer, authorizationServerMetadata: {
        issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
        response_types_supported: ["code"],
      }, resourceMetadata: { resource: SERVER.endpoint, authorization_servers: [issuer] } },
    } })]]);
    const secrets = {
      load: async (ref: string) => stored.get(ref),
      put: async (value: string) => {
        stored.set("renewed", value);
        return { id: "renewed", ciphertext: "renewed" };
      },
    };
    const tables = {
      botMcpServer: { findMany: async () => [structuredClone(assignment)] },
      run: { findFirst: async () => run }, micoScriptDelivery: { findFirst: async () => delivery },
      message: { findMany: async () => [] }, event: { findMany: async () => [] },
      mcpServer: { findMany: async () => [], findFirst: async () => ({ ...server }), updateMany: async () => ({ count: 1 }) },
      secret: { findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === server.secretId ? { id: where.id, ciphertext: where.id } : null,
        create: async () => ({}), deleteMany: async () => ({ count: 1 }) },
    };
    const db = { ...tables, $transaction: async (commit: (tx: unknown) => Promise<unknown>) => {
      let next = server.secretId;
      const result = await commit({ ...tables, $executeRaw: async () => 1, $queryRaw: async () => [],
        mcpServer: { ...tables.mcpServer, update: async ({ data }: { data: { secretId: string } }) => {
          next = data.secretId;
        } } });
      // Commit before the real broker notifies its provider. Every caller holds a separate snapshot.
      server.secretId = change === "swap" ? "external" : next;
      if (change === "foreign") assignment.botId = "other";
      if (change === "owner") server.userId = "other";
      if (change === "permissions") assignment.allowedTools = [verifyDelivery];
      if (change === "replacement") assignment.id = "other";
      return result;
    } };
    const state = { failNext: false, initializations: 0, calls: [] as string[], proofs: [] as unknown[],
      tools: [read, verifyDelivery].map(name => ({ name, inputSchema: { type: "object" } })),
      receipts: [{ verified: false, pending: true },
        { verified: true, deliveryId: delivery.id, runId: "run", access: "read", canPropose: false }] };
    const refresh = vi.fn(async () => Response.json({ token_type: "Bearer", access_token: "new-access",
      refresh_token: "new-refresh", expires_in: 3600 }));
    const broker = new McpOAuthBroker(db as never, secrets as never, { ...TEST_NETWORK, fetch: refresh });
    const connector = new McpConnector(db as never, secrets as never, { network: TEST_NETWORK }, broker);
    const dir = mkdtempSync(join(tmpdir(), "gym-renew-"));
    try {
      const file = join(dir, "worker.json");
      vi.stubGlobal("fetch", mcpFetch(state));
      vi.stubEnv("MYCELLIOS_DIRECTION_SERVER_ID", "main-server");
      vi.stubEnv("MYCELLIOS_DIRECTION_CONFIG_FILE", file);
      writeFileSync(file, JSON.stringify({
        server: "main-server", endpoint: server.endpoint, user: "u1", connection: "cbb51ca4-58a3-49fc-bb82-2804a7f1fd18",
        gym: { server: server.id, connection: "da187ee8-8f59-449a-ade0-f0a8250346d5" },
        privateKey: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
      }), { mode: 0o600 });
      const [scope, tools] = await Promise.all([connector.prepareGym(context), connector.discoverTools(context)]);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(stored.has("renewed")).toBe(true);
      if (change !== "renew") {
        expect(scope).toBeUndefined();
        expect(tools).toEqual([]);
        expect(state.calls).toEqual([]);
        return;
      }
      expect(scope).toMatchObject({ allowed: [read], ...(script ? { delivery: { ...delivery, text } } : {}) });
      expect(tools).toHaveLength(1);
      const tool = tools[0];
      if (!tool?.route) throw new Error("Missing JGym read route");
      const events = [];
      for await (const event of connector.execute({ tool: tool.name, route: tool.route, args: {},
        executionId: "read" }, context)) events.push(event.type);
      expect(events).toEqual(["result"]);
      expect(state.calls).toEqual(script ? [verifyDelivery, verifyDelivery, read] : [read]);
      expect(state.proofs.at(-1)).toMatchObject({ turn: script
        ? ["script", delivery.id, "run", delivery.keyDigest, delivery.requestDigest] : ["owner", "run"] });
      expect(state.initializations).toBe(1);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
      await connector.close();
    }
  });

  it.each([false, true])("binds JGym to the active owner turn or an exact main-chat receipt, keeping routines read-only (private: %s)", async (dedicated) => {
    const dir = mkdtempSync(join(tmpdir(), "gym-proof-"));
    const file = join(dir, "worker.json");
    const state = { sessionNotFound: 0, failNext: false, initializations: 0, proofs: [] as unknown[], calls: [] as string[],
      receipts: [] as Record<string, unknown>[] };
    const tenant = { spaceId: "w1", userId: "u1", botId: gymBot };
    const main = {
      trigger: "user", task: { prompt: "hello" }, threadId: "main", routineId: null, sourceMessageId: "message", steeringMessages: [],
      thread: { ...tenant, groupId: null, taskBotId: null, deleteAfter: null, memberUserId: null, externalConversationId: null },
      sourceMessage: { seq: 1, role: "user", threadId: "main", authorUserId: null, botId: null, blocks: [{ kind: "text", text: "hello" }] },
    };
    const text = "Edit <test> & &lt; only";
    const prompt = formatUntrustedDeliveryPayload("[Mico Script message]", { text });
    const script = { ...main, trigger: "webhook", task: { prompt }, sourceMessage: { ...main.sourceMessage,
      clientNonce: "mico-script:receipt", blocks: [{ kind: "text", text: prompt }] } };
    const delivery = { id: "receipt", keyDigest: "a".repeat(64),
      requestDigest: hash("sha256", JSON.stringify(["message", text, "main"])) };
    const run = vi.fn().mockResolvedValue(main);
    const receipt = vi.fn().mockResolvedValue(delivery);
    const server = { ...SERVER, spaceId: "w1", userId: "u1", enabled: true, secretId: "test",
      networkId: null, allMicos: false, accountWide: false };
    const assignment = { ...ASSIGNMENT, ...tenant, server };
    const assignments = vi.fn().mockResolvedValue([assignment]);
    const mainId = dedicated ? "main-server" : SERVER.id;
    const connection = dedicated ? "da187ee8-8f59-449a-ade0-f0a8250346d5" : "test";
    const gym = { server: SERVER.id, connection };
    const material = { oauth: { redirectUri: "https://app.example.test/callback",
      tokens: { token_type: "Bearer", access_token: "test-only-token" }, obtainedAt: Date.now() } };
    const connector = new McpConnector({
      botMcpServer: { findFirst: async () => assignment, findMany: assignments },
      run: { findFirst: run }, micoScriptDelivery: { findFirst: receipt },
      message: { findMany: async () => [] }, event: { findMany: async () => [] },
      secret: { findFirst: async () => ({ id: "test", ciphertext: "ref" }) },
    } as never, { load: async () => JSON.stringify(material) } as never, { network: TEST_NETWORK },
    { providerFor: async () => new StoredMcpOAuthProvider(SERVER.id, material as OAuthMaterial, async () => undefined) } as never);
    try {
      vi.stubGlobal("fetch", mcpFetch(state));
      vi.stubEnv("MYCELLIOS_DIRECTION_SERVER_ID", mainId);
      vi.stubEnv("MYCELLIOS_DIRECTION_CONFIG_FILE", file);
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const configure = (mapping: unknown) => writeFileSync(file, JSON.stringify({
        server: mainId, endpoint: SERVER.endpoint, user: "u1", gym: mapping,
        connection: dedicated ? "cbb51ca4-58a3-49fc-bb82-2804a7f1fd18" : connection,
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
      }), { mode: 0o600 });
      configure(dedicated ? gym : undefined);
      const context = { ...tenant, runId: "run", operationId: "op", traceId: "trace", signal: new AbortController().signal };
      bindGymRun(context, { leaseOwner: "worker", leaseFence: 7, threadId: "main", sourceMessageId: "message",
        trigger: "user", prompt: "hello" });
      const invoke = async (toolName = "jarvis_jgym_mutate", actor = context, resourceId = SERVER.id, resourceRevision = 1) => {
        const events = [];
        const call = { tool: "mcp__demo__" + toolName, args: { revision: 3 },
          route: { connectorId: "mcp", resourceId, resourceRevision, toolName } };
        for await (const event of connector.execute(call as never, actor)) events.push(event.type);
        return events;
      };
      if (dedicated) {
        for (const mapping of [null, [], {}, { ...gym, server: mainId }, { ...gym, connection: "invalid" },
          { ...gym, connection: "CBB51CA4-58A3-49FC-BB82-2804A7F1FD18" },
          { ...gym, endpoint: SERVER.endpoint }, { ...gym, privateKey: "ignored" }]) {
          configure(mapping);
          expect(await connector.prepareGym(context)).toBeUndefined();
          expect(await invoke()).toEqual(["error"]);
          expect(await invoke(undefined, context, mainId)).toEqual(["error"]);
        }
        configure(gym);
        expect(await invoke(undefined, context, "unknown")).toEqual(["error"]);
        expect(await invoke(undefined, context, mainId)).toEqual(["error"]);
        expect(await invoke(undefined, context, SERVER.id, 2)).toEqual(["error"]);
        expect(await invoke(undefined, { ...context, botId: "other" })).toEqual(["error"]);
        expect(await invoke("jarvis_direction_read")).toEqual(["error"]);
        for (const rows of [[], [assignment, { ...assignment, botId: "other" }], [{ ...assignment, inherited: true }],
          [{ ...assignment, botId: "other" }], [{ ...assignment, allowAllTools: false, allowedTools: ["jarvis_jgym_read"] }],
          ...[{ enabled: false }, { accountWide: true }, { allMicos: true }, { networkId: "private" },
            { transport: "sse" }, { userId: "other" }, { spaceId: "other" }, { id: "spoof" },
            { endpoint: SERVER.endpoint + "/other" }].map(fields => [{ ...assignment, server: { ...server, ...fields } }])]) {
          assignments.mockResolvedValueOnce(rows);
          expect(await invoke()).toEqual(["error"]);
        }
        expect(state.initializations).toBe(0);
        material.oauth.tokens.access_token = "";
        expect(await connector.prepareGym(context)).toBeUndefined();
        expect(await invoke()).toEqual(["error"]);
        material.oauth.tokens.access_token = "test-only-token";
        expect(state.calls).toEqual([]);
        expect(await connector.prepareGym(context)).toMatchObject({ serverId: SERVER.id, revision: 1 });
        // The grant disappears between an expired session and its automatic retry.
        assignments.mockResolvedValueOnce([assignment]).mockResolvedValueOnce([assignment]).mockResolvedValueOnce([]);
        state.sessionNotFound = 1;
        expect(await invoke()).toEqual(["error"]);
        expect(state.sessionNotFound).toBe(0);
        expect(state.calls).toEqual([]);
        state.sessionNotFound = 1;
      }
      expect(await invoke()).toEqual(["result"]);
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
        ...tenant, id: "run", status: "running", requestedByUserId: null,
        leaseOwner: "worker", leaseFence: 7, leaseExpiresAt: { gt: expect.any(Date) },
      }) }));
      const proof = state.proofs[0] as { at: number; nonce: string; signature: string };
      expect(proof).toMatchObject({ mico: tenant.botId, turn: ["owner", "run"] });
      const payload = ["mycellios.jgym.v1", connection, SERVER.id, tenant.userId, tenant.botId,
        proof.at, proof.nonce, "jarvis_jgym_mutate", { revision: 3 }, ["owner", "run"]];
      expect(verify(null, Buffer.from(JSON.stringify(payload)), publicKey,
        Buffer.from(proof.signature, "base64url"))).toBe(true);
      const followUp = { ...main, trigger: "follow_up" };
      bindGymRun(context, { leaseOwner: "worker", leaseFence: 7, threadId: "main", sourceMessageId: "message",
        trigger: "follow_up", prompt: "hello" });
      run.mockResolvedValueOnce(followUp);
      expect(await invoke()).toEqual(["result"]);
      expect(state.proofs[1]).toMatchObject({ turn: ["owner", "run"] });
      const scheduled = { ...main, trigger: "routine", routineId: "daily" };
      run.mockResolvedValueOnce(scheduled);
      expect(await invoke("jarvis_jgym_read")).toEqual(["result"]);
      expect(state.proofs[2]).toMatchObject({ turn: ["routine", "daily"] });
      for (const denied of [null, scheduled, script,
        { ...main, trigger: "agent_task" }, { ...main, thread: { ...main.thread, groupId: "foreign" } },
        ...[{ authorUserId: "member" }, { botId: "bot" }, { clientNonce: "mico-script:receipt" },
          { blocks: [{ kind: "channel_message" }] }].map(fields => ({ ...followUp,
            sourceMessage: { ...main.sourceMessage, ...fields } }))]) {
        run.mockResolvedValueOnce(denied);
        expect(await invoke()).toEqual(["error"]);
      }
      expect(state.proofs).toHaveLength(3);
      run.mockResolvedValue(script);
      const candidate = (body = prompt) => {
        const actor = { ...context };
        bindGymRun(actor, { leaseOwner: "worker", leaseFence: 7, threadId: "main", sourceMessageId: "message",
          trigger: "webhook", prompt: body });
        return connector.prepareGym(actor);
      };
      expect(await connector.prepareGym({ ...context, botId: "other" })).toBeUndefined();
      expect(await candidate(prompt + " extra")).toBeUndefined();
      for (const fields of [{ requestDigest: "b".repeat(64) }, { keyDigest: "A".repeat(64) },
        { id: "another" }, { keyDigest: null }]) {
        receipt.mockResolvedValueOnce({ ...delivery, ...fields });
        expect(await candidate()).toBeUndefined();
      }
      run.mockResolvedValueOnce({ ...script, sourceMessage: { ...script.sourceMessage,
        blocks: [...script.sourceMessage.blocks, { kind: "file" }] } });
      expect(await candidate()).toBeUndefined();
      run.mockResolvedValueOnce({ ...script, steeringMessages: [{ ...tenant, messageId: "other", originTrigger: "webhook" }] });
      expect(await candidate()).toBeUndefined();
      expect(state.proofs).toHaveLength(3);
      const success = { verified: true, deliveryId: delivery.id, runId: "run", access: "manage", canPropose: true };
      state.receipts.push({ ...success, deliveryId: "another" }, { ...success, runId: "another" }, { verified: false });
      for (let i = 0; i < 3; i++) expect(await candidate()).toBeUndefined();
      state.receipts.push({ verified: false, pending: true }, success);
      bindGymRun(context, { leaseOwner: "worker", leaseFence: 7, threadId: "main", sourceMessageId: "message",
        trigger: "webhook", prompt });
      run.mockResolvedValue({ ...script, steeringMessages: [{ ...tenant, messageId: "message", originTrigger: "webhook" }] });
      expect(await connector.prepareGym(context)).toMatchObject({ delivery: { ...delivery, text } });
      expect(await invoke()).toEqual(["result"]);
      expect(await invoke(verifyDelivery)).toEqual(["error"]);
      expect(state.calls.slice(-3)).toEqual([verifyDelivery, verifyDelivery, "jarvis_jgym_mutate"]);
      expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({
        ...tenant, threadId: "main", sourceMessageId: "message", leaseOwner: "worker", leaseFence: 7,
      }) }));
      const turn = ["script", delivery.id, "run", delivery.keyDigest, delivery.requestDigest];
      const signed = state.proofs.slice(-3) as (typeof proof)[];
      expect(new Set(signed.map(item => item.nonce)).size).toBe(3);
      signed.forEach((item, i) => {
        expect(item).toMatchObject({ turn });
        const wire = ["mycellios.jgym.v1", connection, SERVER.id, tenant.userId, tenant.botId,
          item.at, item.nonce, state.calls.at(i - 3), i === 2 ? { revision: 3 } : {}, turn];
        expect(verify(null, Buffer.from(JSON.stringify(wire)), publicKey, Buffer.from(item.signature, "base64url"))).toBe(true);
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
      await connector.close();
    }
  });

  it("signs each assigned Mico separately over the same connection", async () => {
    const dir = mkdtempSync(join(tmpdir(), "direction-"));
    const file = join(dir, "worker.json");
    const state = { failNext: false, initializations: 0, proofs: [] as unknown[] };
    const connector = new McpConnector({
      mcpServer: { findMany: async () => [] },
      botMcpServer: { findFirst: async ({ where }: { where: { botId: string } }) =>
        ({ ...ASSIGNMENT, botId: where.botId }) },
    } as never, {} as never, { network: TEST_NETWORK });
    try {
      vi.stubGlobal("fetch", mcpFetch(state));
      vi.stubEnv("MYCELLIOS_DIRECTION_SERVER_ID", SERVER.id);
      vi.stubEnv("MYCELLIOS_DIRECTION_CONFIG_FILE", file);
      const { privateKey } = generateKeyPairSync("ed25519");
      writeFileSync(file, JSON.stringify({
        server: SERVER.id, endpoint: SERVER.endpoint, user: "u1", connection: "test", gym: { server: SERVER.id, invalid: true },
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
      }), { mode: 0o600 });
      const toolName = "jarvis_direction_read";
      const call = { tool: "mcp__demo__" + toolName, args: { mine: true },
        route: { connectorId: "mcp", resourceId: SERVER.id, toolName } } as never;
      for (const botId of ["mico-a", "mico-b"]) {
        const context = { spaceId: "w1", userId: "u1", botId, signal: new AbortController().signal };
        const events = [];
        for await (const event of connector.execute(call, context as never)) events.push(event);
        expect(events).toMatchObject([{ type: "result" }]);
      }
      expect(state.proofs).toMatchObject([{ mico: "mico-a" }, { mico: "mico-b" }]);
      expect(state.initializations).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
      await connector.close();
    }
  });

  it("keeps sessions across unchanged TTL reads and reconnects on observed rotation", async () => {
    vi.useFakeTimers();
    const fake = infisicalFake();
    const store = new InfisicalSecretStore({ ...fake.options, cacheTtlMs: 100 });
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    await store.start();
    const record = await store.put(
      JSON.stringify({ headers: { Authorization: "Bearer initial" } }),
      context,
    );
    const assignment = { ...ASSIGNMENT, server: { ...SERVER, secretId: record.id } };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: record.id, ciphertext: record.ref })) },
    };
    const state = { failNext: false, initializations: 0, headers: [] as Record<string, string>[] };
    vi.stubGlobal("fetch", mcpFetch(state));
    const connector = new McpConnector(prisma as never, store, { network: TEST_NETWORK });
    try {
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);
      const reads = fake.fetcher.mock.calls.length;
      await connector.discoverTools(context);
      expect(fake.fetcher).toHaveBeenCalledTimes(reads);
      expect(state.initializations).toBe(1);
      const changed = vi.fn();
      store.onChange(changed);
      await vi.advanceTimersByTimeAsync(100);
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);
      expect(changed).not.toHaveBeenCalled();
      fake.values.set(
        record.ref.split(":").at(-1)!,
        JSON.stringify({ headers: { Authorization: "Bearer rotated" } }),
      );
      await vi.advanceTimersByTimeAsync(100);
      await connector.discoverTools(context);
      expect(changed).toHaveBeenCalledExactlyOnceWith(record.ref);
      expect(state.initializations).toBe(2);
      expect(state.headers.some((headers) => headers.authorization === "Bearer rotated")).toBe(
        true,
      );
    } finally {
      await connector.close();
      await store.close();
      vi.useRealTimers();
    }
  });

  it("reuses a live session's tool list until it expires or the credential rotates", async () => {
    vi.useFakeTimers();
    const fake = infisicalFake();
    const store = new InfisicalSecretStore({ ...fake.options, cacheTtlMs: 100 });
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    await store.start();
    const record = await store.put(
      JSON.stringify({ headers: { Authorization: "Bearer initial" } }),
      context,
    );
    const assignment = { ...ASSIGNMENT, server: { ...SERVER, secretId: record.id } };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: record.id, ciphertext: record.ref })) },
    };
    const state = { failNext: false, initializations: 0 };
    const server = mcpFetch(state);
    let lists = 0;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.method === "POST" && (await request.clone().text()).includes('"tools/list"')) lists += 1;
      return server(request);
    });
    const connector = new McpConnector(prisma as never, store, {
      network: TEST_NETWORK,
      toolListTtlMs: 60_000,
    });
    try {
      const first = await connector.discoverTools(context);
      expect(lists).toBe(1);
      expect(await connector.discoverTools(context)).toEqual(first);
      expect(lists).toBe(1);
      // Past the window the run still gets the list it has, and the server is asked again
      // behind it.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await connector.discoverTools(context)).toEqual(first);
      await vi.waitFor(() => expect(lists).toBe(2));
      // A rotated credential replaces the session behind the run that noticed it, and the
      // new session lists its tools.
      fake.values.set(
        record.ref.split(":").at(-1)!,
        JSON.stringify({ headers: { Authorization: "Bearer rotated" } }),
      );
      await vi.advanceTimersByTimeAsync(100);
      await connector.discoverTools(context);
      await vi.waitFor(() => {
        expect(state.initializations).toBe(2);
        expect(lists).toBe(3);
      });
      // Twice the window without a run: the next one waits for the server again.
      await vi.advanceTimersByTimeAsync(120_000);
      await connector.discoverTools(context);
      expect(lists).toBe(4);
    } finally {
      await connector.close();
      await store.close();
      vi.useRealTimers();
    }
  });

  it("detects rotation after digest eviction and evicts deleted credentials", async () => {
    vi.useFakeTimers();
    const fake = infisicalFake();
    const store = new InfisicalSecretStore({
      ...fake.options,
      cacheTtlMs: 100,
      cacheMaxEntries: 1,
    });
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    await store.start();
    const record = await store.put(
      JSON.stringify({ headers: { Authorization: "Bearer initial" } }),
      context,
    );
    const assignment = { ...ASSIGNMENT, server: { ...SERVER, secretId: record.id } };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: record.id, ciphertext: record.ref })) },
    };
    const state = { failNext: false, initializations: 0, headers: [] as Record<string, string>[] };
    vi.stubGlobal("fetch", mcpFetch(state));
    const connector = new McpConnector(prisma as never, store, { network: TEST_NETWORK });
    try {
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);
      const changed = vi.fn();
      store.onChange(changed);
      await store.put("unrelated", context);
      fake.values.set(
        record.ref.split(":").at(-1)!,
        JSON.stringify({ headers: { Authorization: "Bearer rotated" } }),
      );
      await vi.advanceTimersByTimeAsync(100);
      await connector.discoverTools(context);
      expect(changed).not.toHaveBeenCalledWith(record.ref);
      expect(state.initializations).toBe(2);
      expect(state.headers.some((headers) => headers.authorization === "Bearer rotated")).toBe(
        true,
      );
      fake.values.delete(record.ref.split(":").at(-1)!);
      await vi.advanceTimersByTimeAsync(100);
      // Discovery suppresses per-server errors; no tools from the deleted credential survive.
      await expect(connector.discoverTools(context)).resolves.toEqual(unavailableOnly());
      expect((connector as unknown as { sessions: Map<string, unknown> }).sessions.size).toBe(0);
    } finally {
      await connector.close();
      await store.close();
      vi.useRealTimers();
    }
  });

  it("reconnects when another process stored a new credential record", async () => {
    const store = new EncryptedSecretStore("test-encryption-key-of-sufficient-length");
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    const first = await store.put(
      JSON.stringify({ headers: { Authorization: "Bearer initial" } }),
      context,
    );
    let current = { id: first.id, ciphertext: first.ciphertext };
    const assignment = () => ({ ...ASSIGNMENT, server: { ...SERVER, secretId: current.id } });
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment()]),
        findFirst: vi.fn(async () => assignment()),
      },
      secret: { findFirst: vi.fn(async () => current) },
    };
    const state = { failNext: false, initializations: 0, headers: [] as Record<string, string>[] };
    vi.stubGlobal("fetch", mcpFetch(state));
    const connector = new McpConnector(prisma as never, store, { network: TEST_NETWORK });
    try {
      await connector.discoverTools(context);
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);

      // A credential write from the worker leaves the old record readable here
      // and does not bump the server revision.
      const next = await store.put(
        JSON.stringify({ headers: { Authorization: "Bearer from-worker" } }),
        context,
      );
      current = { id: next.id, ciphertext: next.ciphertext };
      await connector.discoverTools(context);

      expect(state.initializations).toBe(2);
      expect(state.headers.at(-1)?.authorization).toBe("Bearer from-worker");
    } finally {
      await connector.close();
    }
  });

  it("keeps a live session working during a secret-store outage after TTL", async () => {
    vi.useFakeTimers();
    const sink = createTestSink();
    const previousLogger = getLogger();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    const fake = infisicalFake();
    const store = new InfisicalSecretStore({ ...fake.options, cacheTtlMs: 100 });
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    await store.start();
    const record = await store.put(
      JSON.stringify({ headers: { Authorization: "Bearer initial" } }),
      context,
    );
    const assignment = { ...ASSIGNMENT, server: { ...SERVER, secretId: record.id } };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: record.id, ciphertext: record.ref })) },
    };
    // Health writes succeed, so the only log lines are the ones this test is about.
    Object.assign(prisma, {
      mcpServer: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    });
    const state = { failNext: false, initializations: 0, headers: [] as Record<string, string>[] };
    vi.stubGlobal("fetch", mcpFetch(state));
    const connector = new McpConnector(prisma as never, store, { network: TEST_NETWORK });
    try {
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);
      const reads = fake.fetcher.mock.calls.length;
      fake.offline = true;
      await vi.advanceTimersByTimeAsync(100);
      const tools = await connector.discoverTools(context);
      expect(tools).toHaveLength(1);
      expect(fake.fetcher.mock.calls.length).toBeGreaterThan(reads);
      expect(state.initializations).toBe(1);
      expect(state.headers.at(-1)?.authorization).toBe("Bearer initial");
      const events = [];
      for (const tool of tools) {
        const call = { tool: tool.name, args: {}, executionId: "test", route: tool.route };
        for await (const event of connector.execute(call, context)) events.push(event);
      }
      expect(events).toMatchObject([{ type: "result" }]);
      expect(state.initializations).toBe(1);
      // Each discovery also logs its timing line; count only the other lines.
      expect(sink.events.filter((event) => event.message !== "mcp.tools_discovered")).toHaveLength(2);
      const log = JSON.stringify(sink.events);
      expect(log).toContain("MCP secret revalidation failed");
      expect(log).not.toContain("private response value");
      expect(log).not.toContain(record.ref);
      expect(log).not.toContain(record.id);
      expect(log).not.toContain("Bearer initial");
      // Recovery still revalidates and observes a rotation without a manual read.
      fake.offline = false;
      fake.values.set(
        record.ref.split(":").at(-1)!,
        JSON.stringify({ headers: { Authorization: "Bearer rotated" } }),
      );
      expect(await connector.discoverTools(context)).toHaveLength(1);
      expect(state.initializations).toBe(2);
      expect(state.headers.at(-1)?.authorization).toBe("Bearer rotated");
    } finally {
      await connector.close();
      await store.close();
      installLogger(previousLogger);
      vi.useRealTimers();
    }
  });

  it("reconnects a legacy session when migration publishes the old ref through realtime", async () => {
    const fake = infisicalFake();
    const fanout = new InMemoryRealtimeFanout();
    const source = new ComposedSecretStore(new EncryptedSecretStore("fake-key"), undefined, fanout);
    const target = new ComposedSecretStore(
      new EncryptedSecretStore("fake-key"),
      new InfisicalSecretStore(fake.options),
      fanout,
    );
    const worker = new ComposedSecretStore(
      new EncryptedSecretStore("fake-key"),
      new InfisicalSecretStore(fake.options),
      fanout,
    );
    await source.start();
    await target.start();
    await worker.start();
    const context = {
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    const record = await source.put(
      JSON.stringify({ headers: { Authorization: "Bearer fake" } }),
      context,
    );
    const row = { id: record.id, ciphertext: record.ref };
    const assignment = { ...ASSIGNMENT, server: { ...SERVER, secretId: record.id } };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => row) },
    };
    const state = { failNext: false, initializations: 0 };
    vi.stubGlobal("fetch", mcpFetch(state));
    const connector = new McpConnector(prisma as never, worker, { network: TEST_NETWORK });
    try {
      await connector.discoverTools(context);
      expect(state.initializations).toBe(1);
      const result = await migrateSecrets(
        {
          async *rows() {
            yield { id: row.id, recordId: row.id, ref: row.ciphertext, label: "secret" };
          },
          async replace(original, ref) {
            if (original.ref !== row.ciphertext) return false;
            row.ciphertext = ref;
            return true;
          },
          async referenced(ref) {
            return row.ciphertext === ref;
          },
        },
        source,
        target,
        context,
        { direction: "forward" },
      );
      expect(result.migrated).toBe(1);
      await connector.discoverTools(context);
      expect(state.initializations).toBe(2);
    } finally {
      await connector.close();
      await source.close();
      await target.close();
      await worker.close();
      await fanout.close();
    }
  });

  it("keeps large MCP schemas out of the initial runtime tool catalog", async () => {
    const state = {
      failNext: false,
      initializations: 0,
      tools: Array.from({ length: 30 }, (_, index) => ({
        name: `tool_${String(index).padStart(2, "0")}`,
        description: `Tool ${index}`,
        inputSchema: {
          type: "object",
          properties: { value: { type: "string", description: `schema-marker-${index}` } },
          required: ["value"],
        },
      })),
    };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;

    const tools = await connector.discoverTools(context);

    expect(tools).toHaveLength(3);
    expect(tools.map((tool) => tool.name)).toEqual([
      "connectors_search_tools",
      "connectors_load_tool",
      "connectors_execute_tool",
    ]);
    // Anthropic rejects Claude Code OAuth requests carrying any `mcp_`-prefixed tool name.
    expect(tools.every((tool) => !tool.name.startsWith("mcp_"))).toBe(true);
    expect(JSON.stringify(tools)).not.toContain("schema-marker");
    await connector.close();
  });

  it("exposes 20 MCP tools directly and switches at 21", async () => {
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    for (const count of [20, 21]) {
      const state = {
        failNext: false,
        initializations: 0,
        tools: Array.from({ length: count }, (_, index) => ({
          name: `tool_${index}`,
          inputSchema: { type: "object" },
        })),
      };
      vi.stubGlobal("fetch", mcpFetch(state));
      const connector = new McpConnector(
        {
          mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
          botMcpServer: {
            findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
            findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
          },
        } as never,
        {} as never,
        { network: TEST_NETWORK },
      );
      const tools = await connector.discoverTools(context);
      if (count === 20) {
        expect(tools).toHaveLength(20);
        expect(tools[0]?.name).toMatch(/^mcp__demo__/);
      } else {
        expect(tools.map((tool) => tool.name)).toEqual([
          "connectors_search_tools",
          "connectors_load_tool",
          "connectors_execute_tool",
        ]);
      }
      await connector.close();
    }
  });

  it("records a discovery failure as a failed tool completion", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: true, initializations: 0 }));
    const append = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
      run: { findUnique: vi.fn().mockResolvedValue({ threadId: "thread-1" }) },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
      events: { append },
    });

    await expect(
      connector.discoverTools({
        spaceId: "w1",
        userId: "u1",
        botId: "bot-1",
        runId: "run-1",
        signal: new AbortController().signal,
      } as never),
    ).resolves.toEqual(unavailableOnly());

    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0]?.[0]).toMatchObject({
      spaceId: "w1",
      threadId: "thread-1",
      botId: "bot-1",
      runId: "run-1",
      type: "agent.tool.completed",
      payload: {
        name: "mcp__demo__discovery",
        executionId: "mcp-discovery-demo-run-1-0",
        outcome: "error",
      },
    });
    expect(append.mock.calls[0]?.[0].payload.error).toEqual(expect.any(String));
    await connector.close();
  });

  it("redacts credentials of a connect that failed before the session was cached", async () => {
    const localAssignment = {
      ...ASSIGNMENT,
      server: { ...SERVER, endpoint: "http://localhost:8123/api/mcp", secretId: "secret-1" },
    };
    // The connect itself fails, so the session never reaches the cache. The upstream
    // body quotes back the header it was sent, the way a strict server rejects one.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rejected credential local-key", { status: 500 })),
    );
    const append = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([localAssignment]) },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "encrypted" }) },
      run: { findUnique: vi.fn().mockResolvedValue({ threadId: "thread-1" }) },
      deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
    };
    const connector = new McpConnector(
      prisma as never,
      {
        load: vi.fn().mockReturnValue(JSON.stringify({ headers: { "X-Api-Key": "local-key" } })),
      } as never,
      { network: TEST_NETWORK, events: { append }, allowPrivateEndpoint: true },
    );

    await expect(
      connector.discoverTools({
        spaceId: "w1",
        userId: "u1",
        botId: "bot-1",
        runId: "run-1",
        signal: new AbortController().signal,
      } as never),
    ).resolves.toEqual(unavailableOnly());

    expect(append).toHaveBeenCalledTimes(1);
    const reason = String(append.mock.calls[0]?.[0].payload.error);
    expect(reason).not.toContain("local-key");
    expect(reason).toContain("[redacted]");
    await connector.close();
  });

  it("redacts the same failed connect for every concurrent waiter", async () => {
    const localAssignment = {
      ...ASSIGNMENT,
      server: { ...SERVER, endpoint: "http://localhost:8123/api/mcp", secretId: "secret-1" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rejected credential local-key", { status: 500 })),
    );
    const append = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([localAssignment]),
        findFirst: vi.fn().mockResolvedValue(localAssignment),
      },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "encrypted" }) },
      run: { findUnique: vi.fn().mockResolvedValue({ threadId: "thread-1" }) },
      deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
    };
    const connector = new McpConnector(
      prisma as never,
      {
        load: vi.fn().mockReturnValue(JSON.stringify({ headers: { "X-Api-Key": "local-key" } })),
      } as never,
      { network: TEST_NETWORK, events: { append }, allowPrivateEndpoint: true },
    );
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      runId: "run-1",
      signal: new AbortController().signal,
    };

    // Both callers land on the same pending connect, so both receive the one
    // rejection it produces. Neither may see the credential it reflected.
    const [first, second] = await Promise.all([
      connector.discoverTools(context as never),
      connector.discoverTools(context as never),
    ]);

    expect(first).toEqual(unavailableOnly());
    expect(second).toEqual(unavailableOnly());
    // The reason the model reads is redacted the same way.
    expect(JSON.stringify([first, second])).not.toContain("local-key");
    expect(first[0]?.description).toContain("[redacted]");
    expect(append).toHaveBeenCalledTimes(2);
    for (const call of append.mock.calls) {
      const message = String(call[0].payload.error);
      expect(message).not.toContain("local-key");
      expect(message).toContain("[redacted]");
    }
    await connector.close();
  });

  it("gives every discovery failure of one run its own executionId", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: true, initializations: 0 }));
    const append = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
      run: { findUnique: vi.fn().mockResolvedValue({ threadId: "thread-1" }) },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
      events: { append },
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      runId: "run-1",
      signal: new AbortController().signal,
    };

    // Discovery is reached again on every lazy catalog access inside the same run; past
    // the failure backoff, the server is tried (and can fail) again.
    await connector.discoverTools(context as never);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    await connector.discoverTools(context as never);
    vi.mocked(Date.now).mockRestore();

    expect(append).toHaveBeenCalledTimes(2);
    const ids = append.mock.calls.map((call) => call[0].payload.executionId);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^mcp-discovery-demo-run-1-\d+$/);
    await connector.close();
  });

  describe("a server the user has to fix", () => {
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    const connectorWith = (server: typeof SERVER, network = TEST_NETWORK) =>
      new McpConnector(
        {
          botMcpServer: {
            findMany: vi.fn(async () => [{ ...ASSIGNMENT, server }]),
          },
          mcpServer: {
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
        } as never,
        {} as never,
        { network },
      );

    it("warns instead of reporting an error, and waits longer for a reconnect", async () => {
      const requests = vi.fn(async () => new Response("unauthorized", { status: 401 }));
      vi.stubGlobal("fetch", requests);
      const server = { ...SERVER };
      const connector = connectorWith(server);
      const error = vi.spyOn(getLogger(), "error");
      const warn = vi.spyOn(getLogger(), "warn");
      try {
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          "mcp discovery failed for server demo",
          expect.objectContaining({ reason: expect.any(String) }),
        );
        const tried = requests.mock.calls.length;

        // Well past the usual backoff cap, nothing is sent yet.
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 30 * 60_000);
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(requests).toHaveBeenCalledTimes(tried);

        // Reconnecting bumps the revision, which ends the wait.
        server.revision = 2;
        await connector.discoverTools(context);
        const retried = requests.mock.calls.length;
        expect(retried).toBeGreaterThan(tried);

        // A refresh that failed only briefly still gets another try after an hour.
        clock.mockReturnValue(now + 2 * 60 * 60_000);
        await connector.discoverTools(context);
        expect(requests.mock.calls.length).toBeGreaterThan(retried);
      } finally {
        vi.restoreAllMocks();
        await connector.close();
      }
    });

    it("warns when the host no longer resolves, and waits for a new address", async () => {
      vi.stubGlobal("fetch", mcpFetch({ failNext: false, initializations: 0 }));
      const resolveHostname = vi.fn(async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND mcp.example.test"), {
          code: "ENOTFOUND",
        });
      });
      const server = { ...SERVER };
      const connector = connectorWith(server, { ...TEST_NETWORK, resolveHostname });
      const error = vi.spyOn(getLogger(), "error");
      const warn = vi.spyOn(getLogger(), "warn");
      try {
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith("mcp discovery failed for server demo", {
          reason: expect.stringContaining("ENOTFOUND"),
        });
        const tried = resolveHostname.mock.calls.length;

        // A host name that is gone (an expired tunnel) will not come back on its own.
        const now = Date.now();
        vi.spyOn(Date, "now").mockReturnValue(now + 30 * 60_000);
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(resolveHostname).toHaveBeenCalledTimes(tried);

        // Editing the address bumps the revision, which ends the wait.
        server.revision = 2;
        await connector.discoverTools(context);
        expect(resolveHostname.mock.calls.length).toBeGreaterThan(tried);
      } finally {
        vi.restoreAllMocks();
        await connector.close();
      }
    });

    it("warns when the host times out, and retries it on the usual backoff", async () => {
      const requests = vi.fn(async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ETIMEDOUT 192.0.2.1:443"), {
            code: "ETIMEDOUT",
          }),
        });
      });
      vi.stubGlobal("fetch", requests);
      const connector = connectorWith(SERVER);
      const error = vi.spyOn(getLogger(), "error");
      const warn = vi.spyOn(getLogger(), "warn");
      try {
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith("mcp discovery failed for server demo", {
          reason: expect.stringContaining("ETIMEDOUT"),
        });
        const tried = requests.mock.calls.length;

        // A host that is only down is tried again once the short backoff passes.
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
        await connector.discoverTools(context);
        expect(requests.mock.calls.length).toBeGreaterThan(tried);
      } finally {
        vi.restoreAllMocks();
        await connector.close();
      }
    });

    it("warns when the server's OAuth endpoint fails, and retries it on the usual backoff", async () => {
      const requests = vi.fn(async () => {
        throw new ServerError("");
      });
      vi.stubGlobal("fetch", requests);
      const connector = connectorWith(SERVER);
      const error = vi.spyOn(getLogger(), "error");
      const warn = vi.spyOn(getLogger(), "warn");
      try {
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith("mcp discovery failed for server demo", {
          reason: expect.any(String),
        });
        const tried = requests.mock.calls.length;

        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
        await connector.discoverTools(context);
        expect(requests.mock.calls.length).toBeGreaterThan(tried);
      } finally {
        vi.restoreAllMocks();
        await connector.close();
      }
    });

    it("still reports an unexpected server failure as an error", async () => {
      vi.stubGlobal("fetch", mcpFetch({ failNext: true, initializations: 0 }));
      const connector = connectorWith(SERVER);
      const error = vi.spyOn(getLogger(), "error");
      try {
        expect(await connector.discoverTools(context)).toEqual(unavailableOnly());
        expect(error).toHaveBeenCalledWith("mcp.discovery.failed", expect.any(Error), {
          "connector.id": SERVER.id,
        });
      } finally {
        vi.restoreAllMocks();
        await connector.close();
      }
    });
  });

  it("leaves no discovery event when the failure happens outside a run", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: true, initializations: 0 }));
    const append = vi.fn().mockResolvedValue(undefined);
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
      } as never,
      {} as never,
      { network: TEST_NETWORK, events: { append } },
    );

    await expect(
      connector.discoverTools({
        spaceId: "w1",
        userId: "u1",
        botId: "bot-1",
        signal: new AbortController().signal,
      } as never),
    ).resolves.toEqual(unavailableOnly());

    expect(append).not.toHaveBeenCalled();
    await connector.close();
  });

  it("returns no tools when the MCP catalog is empty", async () => {
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      } as never,
      {} as never,
    );
    await expect(
      connector.discoverTools({
        spaceId: "w1",
        userId: "u1",
        botId: "bot-1",
        signal: new AbortController().signal,
      } as never),
    ).resolves.toEqual([]);
    await connector.close();
  });

  it("searches, loads, validates, authorizes, and executes one large-catalog tool", async () => {
    const state = {
      failNext: false,
      initializations: 0,
      calls: [] as string[],
      tools: Array.from({ length: 30 }, (_, index) => ({
        name: `tool_${String(index).padStart(2, "0")}`,
        description: index === 29 ? "Find the final report" : `Utility ${index}`,
        inputSchema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      })),
    };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    const [search, load, execute] = await connector.discoverTools(context);
    const collect = async (call: Parameters<McpConnector["execute"]>[0]) => {
      const events: unknown[] = [];
      for await (const event of connector.execute(call as never, context)) events.push(event);
      return events;
    };

    const searched = await collect({
      tool: search!.name,
      args: { query: "final report", limit: 2 },
      executionId: "search",
      route: search!.route,
    });
    expect(searched).toEqual([
      {
        type: "result",
        data: {
          tools: [
            {
              id: "server-1:tool_29",
              name: "mcp__demo__tool_29",
              description: "Find the final report",
              readOnly: false,
            },
          ],
        },
      },
    ]);
    expect(JSON.stringify(searched)).not.toContain("inputSchema");

    const indexed = await collect({
      tool: search!.name,
      args: {},
      executionId: "index",
      route: search!.route,
    });
    expect(indexed).toEqual([
      {
        type: "result",
        data: {
          index: [
            {
              group: "demo",
              names: Array.from(
                { length: 30 },
                (_, index) => `tool_${String(index).padStart(2, "0")}`,
              ),
            },
          ],
        },
      },
    ]);
    expect(JSON.stringify(indexed)).not.toContain("inputSchema");
    expect(search!.description).toContain("demo:");
    expect(search!.description).toContain("tool_00");

    const expanded = await collect({
      tool: search!.name,
      args: { group: "demo" },
      executionId: "group",
      route: search!.route,
    });
    expect(expanded).toEqual([
      {
        type: "result",
        data: {
          group: "demo",
          names: Array.from({ length: 30 }, (_, index) => `tool_${String(index).padStart(2, "0")}`),
        },
      },
    ]);

    const loaded = await collect({
      tool: load!.name,
      args: { id: "server-1:tool_29" },
      executionId: "load",
      route: load!.route,
    });
    expect(loaded).toEqual([
      expect.objectContaining({
        type: "result",
        data: expect.objectContaining({
          id: "server-1:tool_29",
          inputSchema: expect.objectContaining({ required: ["value"] }),
        }),
      }),
    ]);

    await expect(
      connector.resolveCall(
        {
          tool: execute!.name,
          args: { id: "mcp__demo__missing", arguments: { value: "x" } },
          executionId: "unknown",
          route: execute!.route,
        },
        context,
      ),
    ).rejects.toThrow("unknown or not authorized");
    await expect(
      connector.resolveCall(
        {
          tool: execute!.name,
          args: { id: "server-1:tool_29", arguments: {} },
          executionId: "invalid",
          route: execute!.route,
        },
        context,
      ),
    ).rejects.toThrow("arguments are invalid");

    const resolved = await connector.resolveCall(
      {
        tool: execute!.name,
        args: { id: "server-1:tool_29", arguments: { value: "ok" } },
        executionId: "execute",
        route: execute!.route,
      },
      context,
    );
    expect(resolved).toMatchObject({
      tool: { name: "mcp__demo__tool_29" },
      call: {
        tool: "mcp__demo__tool_29",
        args: { value: "ok" },
        route: { connectorId: "mcp", resourceId: "server-1", toolName: "tool_29" },
      },
    });
    expect(await collect(resolved!.call)).toMatchObject([{ type: "result" }]);
    expect(state.calls).toEqual(["tool_29"]);
    await connector.close();
  });

  it("executes authoritative MCP tools whose names match catalog controls", async () => {
    const state = {
      failNext: false,
      initializations: 0,
      calls: [] as string[],
      tools: ["__catalog_search", "__catalog_load", "__catalog_execute"].map((name) => ({
        name,
        inputSchema: { type: "object" },
      })),
    };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;

    for (const tool of await connector.discoverTools(context)) {
      const call = { tool: tool.name, args: {}, executionId: tool.name, route: tool.route };
      await expect(connector.resolveCall(call, context)).resolves.toBeUndefined();
      const events = [];
      for await (const event of connector.execute(call, context)) events.push(event);
      expect(events).toMatchObject([{ type: "result" }]);
    }
    expect(state.calls).toEqual(["__catalog_search", "__catalog_load", "__catalog_execute"]);
    await connector.close();
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])(
    "blocks OAuth rediscovery to HTTP %s after invalid_client from a public server",
    async (host) => {
      const requests: Array<{ method: string; url: string }> = [];
      const metadataUrl = `http://${host}:8123/private-probe`;
      const provider = new StoredMcpOAuthProvider(
        "server-1",
        {
          oauth: {
            redirectUri: "https://app.example.test/mcp/oauth/callback",
            tokens: {
              access_token: "fake-stale-access",
              refresh_token: "fake-refresh",
              token_type: "bearer",
            },
            clientInformation: { client_id: "fake-client" },
            discoveryState: {
              authorizationServerUrl: "https://auth.example.test",
              resourceMetadata: {
                resource: SERVER.endpoint,
                authorization_servers: ["https://auth.example.test"],
              },
              authorizationServerMetadata: {
                issuer: "https://auth.example.test",
                authorization_endpoint: "https://auth.example.test/authorize",
                token_endpoint: "https://auth.example.test/token",
                response_types_supported: ["code"],
              },
            },
          },
        },
        async () => undefined,
      );
      const invalidate = vi.spyOn(provider, "invalidateCredentials");
      const connector = new McpConnector(
        {
          mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
          botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
        } as never,
        {} as never,
        {
          network: {
            resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
            fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
              const request = new Request(input, init);
              const url = logicalHref(input, init);
              requests.push({ method: request.method, url });
              if (url === SERVER.endpoint) {
                return new Response(null, {
                  status: 401,
                  headers: { "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}"` },
                });
              }
              if (url === "https://auth.example.test/token") {
                return Response.json({ error: "invalid_client" }, { status: 400 });
              }
              return new Response(null, { status: 404 });
            }),
          },
        },
        { providerFor: vi.fn().mockResolvedValue(provider) } as unknown as McpOAuthBroker,
      );

      try {
        await expect(
          connector.discoverTools({
            spaceId: "w1",
            userId: "u1",
            botId: "bot-1",
            signal: new AbortController().signal,
          } as never),
        ).resolves.toEqual(unavailableOnly());

        expect(requests.slice(0, 2).map((request) => `${request.method} ${request.url}`)).toEqual([
          `POST ${SERVER.endpoint}`,
          "POST https://auth.example.test/token",
        ]);
        expect(invalidate).toHaveBeenCalledWith("all");
        expect(requests.some((request) => request.url === metadataUrl)).toBe(false);
        // The endpoint-origin compatibility retry remains allowed, through remote policy.
        expect(
          requests.some((request) => request.url === "https://mcp.example.test/private-probe"),
        ).toBe(true);
        expect(requests.every((request) => new URL(request.url).protocol === "https:")).toBe(true);
      } finally {
        await connector.close();
      }
    },
  );

  it("connects to an explicitly configured localhost HTTP server", async () => {
    const state = { failNext: false, initializations: 0 };
    const localAssignment = {
      ...ASSIGNMENT,
      server: { ...SERVER, endpoint: "http://localhost:8123/api/mcp" },
    };
    vi.stubGlobal("fetch", mcpFetch(state, "http://localhost:8123/api/mcp"));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([localAssignment]) },
      deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      allowPrivateEndpoint: true,
    });

    const tools = await connector.discoverTools({
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never);

    expect(tools.map((tool) => tool.name)).toEqual(["mcp__demo__echo"]);
    await connector.close();
  });

  it("sends stored credentials to an explicitly configured localhost HTTP server", async () => {
    const state = { failNext: false, initializations: 0, headers: [] as Record<string, string>[] };
    const localAssignment = {
      ...ASSIGNMENT,
      server: { ...SERVER, endpoint: "http://localhost:8123/api/mcp", secretId: "secret-1" },
    };
    vi.stubGlobal("fetch", mcpFetch(state, "http://localhost:8123/api/mcp"));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([localAssignment]) },
      secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "encrypted" }) },
      deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
    };
    const connector = new McpConnector(
      prisma as never,
      {
        load: vi
          .fn()
          .mockReturnValue(
            JSON.stringify({ secret: "local-token", headers: { "X-Api-Key": "local-key" } }),
          ),
      } as never,
      { allowPrivateEndpoint: true },
    );

    await connector.discoverTools({
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never);

    expect(state.headers[0]?.authorization).toBe("Bearer local-token");
    expect(state.headers[0]?.["x-api-key"]).toBe("local-key");
    await connector.close();
  });

  it("evicts a session after a failed call so the next call reconnects instead of reusing a dead session", async () => {
    const state = { failNext: false, initializations: 0 };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    const call = {
      tool: "mcp__demo__echo",
      args: {},
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "echo" },
    } as never;

    const tools = await connector.discoverTools(context);
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__demo__echo"]);
    expect(state.initializations).toBe(1);

    state.failNext = true;
    const failed: unknown[] = [];
    for await (const event of connector.execute(call, context)) failed.push(event);
    expect(failed).toMatchObject([{ type: "error" }]);

    state.failNext = false;
    const events: unknown[] = [];
    for await (const event of connector.execute(call, context)) events.push(event);
    expect(events).toMatchObject([{ type: "result" }]);
    expect(state.initializations).toBe(2);

    await connector.close();
  });

  it("retries a call once on a fresh session when the server expired the cached one", async () => {
    const state = {
      failNext: false,
      initializations: 0,
      calls: [] as string[],
      sessionNotFound: 0,
      rejectedRequests: [] as string[],
    };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    const call = {
      tool: "mcp__demo__echo",
      args: {},
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "echo" },
    } as never;

    await connector.discoverTools(context);
    state.sessionNotFound = 1;
    const events: unknown[] = [];
    for await (const event of connector.execute(call, context)) events.push(event);
    expect(events).toMatchObject([{ type: "result" }]);
    expect(state.initializations).toBe(2);
    expect(state.calls).toEqual(["echo"]);

    expect(state.rejectedRequests).toEqual(["tools/call"]);

    // A server that keeps forgetting the session gets one retry, not a loop.
    state.sessionNotFound = 2;
    const failed: unknown[] = [];
    for await (const event of connector.execute(call, context)) failed.push(event);
    expect(failed).toMatchObject([{ type: "error" }]);
    expect(state.initializations).toBe(3);
    expect(state.rejectedRequests).toEqual(["tools/call", "tools/call", "tools/call"]);
    expect(state.sessionNotFound).toBe(0);
    expect(state.calls).toEqual(["echo"]);

    await connector.close();
  });

  it("retries concurrent calls on an expired session without closing in-flight requests", async () => {
    const state = { failNext: false, initializations: 0, calls: [] as string[] };
    const fetch = mcpFetch(state);
    let startBoth!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      startBoth = resolve;
    });
    let reconnect!: () => void;
    const reconnected = new Promise<void>((resolve) => {
      reconnect = resolve;
    });
    let expiredCalls = 0;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === "POST") {
        const message = JSON.parse(await request.clone().text());
        if (message.method === "initialize" && state.initializations === 1) reconnect();
        if (message.method === "tools/call" && expiredCalls < 2) {
          expiredCalls += 1;
          if (expiredCalls === 1) await bothStarted;
          else {
            startBoth();
            await reconnected;
          }
          return new Response("Session not found", { status: 404 });
        }
      }
      return fetch(input, init);
    });
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: {
          findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
          findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
        },
      } as never,
      {} as never,
      { network: TEST_NETWORK },
    );
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    try {
      await connector.discoverTools(context);
      const execute = async (toolName: string) => {
        const events = [];
        for await (const event of connector.execute(
          {
            tool: `mcp__demo__${toolName}`,
            args: {},
            executionId: toolName,
            route: { connectorId: "mcp", resourceId: "server-1", toolName },
          },
          context,
        ))
          events.push(event);
        return events;
      };
      const results = await Promise.all([execute("first"), execute("second")]);
      expect(results).toMatchObject([[{ type: "result" }], [{ type: "result" }]]);
      expect(expiredCalls).toBe(2);
      expect(state.initializations).toBe(2);
      expect(state.calls.sort()).toEqual(["first", "second"]);
    } finally {
      await connector.close();
    }
  });

  it("lets a running call finish when another run's discovery times out on its session", async () => {
    const state = { failNext: false, initializations: 0, calls: [] as string[] };
    const fetch = mcpFetch(state);
    let lists = 0;
    let callStarted!: () => void;
    const callArrived = new Promise<void>((resolve) => {
      callStarted = resolve;
    });
    let releaseCall!: () => void;
    const callReleased = new Promise<void>((resolve) => {
      releaseCall = resolve;
    });
    let releaseList!: () => void;
    const listReleased = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === "POST") {
        const message = JSON.parse(await request.clone().text());
        if (message.method === "tools/call") {
          callStarted();
          await callReleased;
        }
        if (message.method === "tools/list" && ++lists === 2) {
          // The server stops answering tools/list.
          await listReleased;
          return new Response(null, { status: 202 });
        }
      }
      return fetch(input, init);
    });
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: {
          findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
          findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
        },
      } as never,
      {} as never,
      { network: TEST_NETWORK, discoveryTimeoutMs: 200 },
    );
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;
    try {
      await connector.discoverTools(context);
      const running = (async () => {
        const events = [];
        for await (const event of connector.execute(
          {
            tool: "mcp__demo__slow",
            args: {},
            executionId: "slow",
            route: { connectorId: "mcp", resourceId: "server-1", toolName: "slow" },
          },
          context,
        ))
          events.push(event);
        return events;
      })();
      await callArrived;

      expect(await connector.discoverTools(context)).toMatchObject([
        { name: "mcp__demo__unavailable" },
      ]);
      releaseCall();
      expect(await running).toMatchObject([{ type: "result" }]);
      expect(state.calls).toEqual(["slow"]);
      expect(state.initializations).toBe(1);
    } finally {
      releaseList();
      await connector.close();
    }
  });

  it("keeps a server's tools when discovery finds the cached session expired", async () => {
    const state = { failNext: false, initializations: 0, sessionNotFound: 0 };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;

    await connector.discoverTools(context);
    state.sessionNotFound = 1;
    const tools = await connector.discoverTools(context);
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__demo__echo"]);
    expect(state.initializations).toBe(2);

    await connector.close();
  });

  it.each([
    "Bad Request: Server not initialized",
    "Bad Request: No valid session ID",
    "Bad Request: No valid session ID provided",
    "Bad Request: No valid session ID or initialization request",
    "Bad Request: Mcp-Session-Id header is required",
    JSON.stringify({ error: { code: -32000, message: "Bad Request: Server not initialized" } }),
    "bad request: server not initialized",
  ])("retries a 400 that names the lost session, but not other bad requests (%s)", async (body) => {
    const state = {
      failNext: false,
      initializations: 0,
      sessionNotFound: 0,
      sessionNotFoundResponse: { status: 400, body },
    };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([ASSIGNMENT]) },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const context = {
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never;

    await connector.discoverTools(context);
    state.sessionNotFound = 1;
    expect((await connector.discoverTools(context)).map((tool) => tool.name)).toEqual([
      "mcp__demo__echo",
    ]);
    expect(state.initializations).toBe(2);

    state.sessionNotFound = 1;
    state.sessionNotFoundResponse = { status: 400, body: "Bad Request: Invalid session parameter" };
    // Not retried: the server's tools are replaced by the stand-in that carries the reason.
    expect((await connector.discoverTools(context)).map((tool) => tool.name)).toEqual([
      "mcp__demo__unavailable",
    ]);
    expect(state.initializations).toBe(2);

    await connector.close();
  });

  it("does not reuse one session across workspaces", async () => {
    const state = { failNext: false, initializations: 0 };
    vi.stubGlobal("fetch", mcpFetch(state));
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([ASSIGNMENT]),
        findFirst: vi.fn().mockResolvedValue(ASSIGNMENT),
      },
    };
    const connector = new McpConnector(prisma as never, {} as never, {
      network: TEST_NETWORK,
    });
    const contextFor = (spaceId: string, userId: string) =>
      ({ spaceId, userId, botId: "bot-1", signal: new AbortController().signal }) as never;

    await connector.discoverTools(contextFor("w1", "u1"));
    expect(state.initializations).toBe(1);

    await connector.discoverTools(contextFor("w1", "u2"));
    expect(state.initializations).toBe(2);

    await connector.discoverTools(contextFor("w2", "u1"));
    expect(state.initializations).toBe(3);

    await connector.discoverTools(contextFor("w1", "u1"));
    expect(state.initializations).toBe(3);

    await connector.close();
  });
});

describe("MCP connector shared with every Mico", () => {
  const context = {
    operationId: "test",
    traceId: "test",
    spaceId: "w1",
    userId: "u1",
    botId: "bot-9",
    signal: new AbortController().signal,
  } as never;
  const SHARED = { ...SERVER, allMicos: true, enabled: true };
  const tools = [
    { name: "read", inputSchema: { type: "object" } },
    { name: "write", inputSchema: { type: "object" } },
  ];
  const connectorFor = (prisma: object) =>
    new McpConnector(prisma as never, {} as never, { network: TEST_NETWORK });

  function accountFixture() {
    const account = { spaceId: "account", organizationId: "org", space: { isDefault: true } };
    const project = { spaceId: "w1", organizationId: "org", space: { isDefault: false } };
    const memberships = vi.fn().mockResolvedValue([account, project]);
    const bot = vi.fn().mockResolvedValue({ id: "bot-9" });
    const inherited = { ...SHARED, userId: "u1", spaceId: "account", accountWide: true };
    const state = { local: false, enabled: true };
    const findMany = vi.fn(async ({ where, select }) => {
      if (select?.slug) return state.local ? [{ slug: "demo" }] : [];
      if (where.spaceId !== "account" || !state.enabled || where.slug.notIn.includes("demo")) return [];
      return [inherited];
    });
    const connector = connectorFor({
      spaceMember: { findMany: memberships }, bot: { findFirst: bot }, mcpServer: { findMany },
      botMcpServer: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    });
    return { account, project, memberships, bot, state, connector, findMany };
  }

  it("rechecks account consent and project overrides even with a warm session", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: false, initializations: 0, tools }));
    const { connector, memberships, bot, state, findMany } = accountFixture();
    const [tool] = await connector.discoverTools(context);
    expect(tool?.name).toBe("mcp__demo__read");
    expect(memberships).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: "u1", role: "owner", space: { deletingAt: null } },
    }));
    expect(bot).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "bot-9", userId: "u1", spaceId: "w1", archivedAt: null },
    }));
    const invoke = async () => {
      const events = [];
      for await (const event of connector.execute(
        { tool: tool!.name, args: {}, executionId: "e1", route: tool!.route }, context,
      )) events.push(event);
      return events;
    };
    expect(await invoke()).toMatchObject([{ type: "result" }]);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        spaceId: "account", userId: "u1", id: SERVER.id, accountWide: true, enabled: true,
        allMicos: true, memoryConnection: null, networkId: null, transport: { in: ["streamable_http", "sse"] },
      }),
    }));
    state.local = true;
    expect(await invoke()).toMatchObject([{ type: "error" }]);
    state.local = false;
    state.enabled = false;
    expect(await invoke()).toMatchObject([{ type: "error" }]);
    await connector.close();
  });

  it("never inherits for members, another organization or an unowned Mico", async () => {
    const { connector, memberships, project, account, bot, findMany } = accountFixture();
    memberships.mockResolvedValueOnce([account]).mockResolvedValueOnce([project, { ...account, organizationId: "other" }]);
    bot.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) expect(await connector.discoverTools(context)).toEqual([]);
    expect(bot).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledTimes(3);
    await connector.close();
  });

  it("offers every tool of a shared connector to a Mico that has no assignment", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: false, initializations: 0, tools }));
    const findMany = vi.fn().mockResolvedValue([SHARED]);
    const connector = connectorFor({
      mcpServer: { findMany },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    });
    const offered = await connector.discoverTools(context);
    expect(offered.map((tool) => tool.name)).toEqual(["mcp__demo__read", "mcp__demo__write"]);
    // Only enabled, shared connectors of this owner, never a memory connection.
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          spaceId: "w1",
          userId: "u1",
          enabled: true,
          allMicos: true,
          networkId: null,
          memoryConnection: null,
        }),
      }),
    );
    await connector.close();
  });

  it("runs a tool of a shared connector without an assignment", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: false, initializations: 0, tools }));
    const connector = connectorFor({
      mcpServer: { findMany: vi.fn().mockResolvedValue([SHARED]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    });
    const [tool] = await connector.discoverTools(context);
    const events = [];
    for await (const event of connector.execute(
      { tool: tool!.name, args: {}, executionId: "e1", route: tool!.route },
      context,
    ))
      events.push(event);
    expect(events).toMatchObject([{ type: "result" }]);
    await connector.close();
  });

  it("lets a Mico's own assignment limit the tools of a shared connector", async () => {
    vi.stubGlobal("fetch", mcpFetch({ failNext: false, initializations: 0, tools }));
    const limited = {
      ...ASSIGNMENT,
      botId: "bot-9",
      server: SHARED,
      allowAllTools: false,
      allowedTools: ["read"],
    };
    const findMany = vi.fn().mockResolvedValue([]);
    const connector = connectorFor({
      mcpServer: { findMany },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([limited]),
        findFirst: vi.fn().mockResolvedValue(limited),
      },
    });
    const offered = await connector.discoverTools(context);
    expect(offered.map((tool) => tool.name)).toEqual(["mcp__demo__read"]);
    // The assigned connector is not looked up again as a shared one.
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { notIn: ["server-1"] } }) }),
    );
    await connector.close();
  });

  it("never contacts an excluded shared server, even with a previously known route", async () => {
    const transport = vi.fn(mcpFetch({ failNext: false, initializations: 0, tools }));
    vi.stubGlobal("fetch", transport);
    const blocked = { ...ASSIGNMENT, botId: "bot-9", server: SHARED, allowAllTools: false, allowedTools: [] };
    const findMany = vi.fn().mockResolvedValue([]);
    const connector = connectorFor({
      mcpServer: { findMany },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([blocked]),
        findFirst: vi.fn().mockResolvedValue(blocked),
      },
    });
    expect(await connector.discoverTools(context)).toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { notIn: ["server-1"] } }) }),
    );
    const events = [];
    for await (const event of connector.execute({
      tool: "mcp__demo__read", args: {}, executionId: "e-blocked",
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "read" },
    } as never, context)) events.push(event);
    expect(events).toMatchObject([{ type: "error", message: "MCP tool is not assigned to this bot" }]);
    expect(transport).not.toHaveBeenCalled();
    await connector.close();
  });

  it("offers nothing when no connector is shared or assigned", async () => {
    const connector = connectorFor({
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    });
    expect(await connector.discoverTools(context)).toEqual([]);
    const events = [];
    for await (const event of connector.execute(
      {
        tool: "mcp__demo__read",
        args: {},
        executionId: "e2",
        route: { connectorId: "mcp", resourceId: "server-1", toolName: "read" },
      } as never,
      context,
    ))
      events.push(event);
    expect(events).toMatchObject([
      { type: "error", message: "MCP tool is not assigned to this bot" },
    ]);
    await connector.close();
  });
});

describe("MCP connector stdio OAuth", () => {
  const STDIO_SERVER = {
    id: "server-1",
    slug: "mail",
    transport: "stdio",
    command: "mail-mcp",
    endpoint: null,
    secretId: "secret-1",
    args: [],
    revision: 1,
  };
  const context = {
    spaceId: "w1",
    userId: "u1",
    botId: "bot-1",
    runId: undefined,
    signal: new AbortController().signal,
  } as never;

  /** Stored as one fixed value, as in the database: a changing value reads as a credential write. */
  function stored(overrides: Partial<OAuthMaterial> = {}, mutate?: (value: OAuthMaterial) => void) {
    const value = material(overrides);
    mutate?.(value);
    const json = JSON.stringify(value);
    return () => JSON.parse(json) as OAuthMaterial;
  }

  function material(
    overrides: Partial<OAuthMaterial> = {},
    obtainedAt = Date.now(),
  ): OAuthMaterial {
    return {
      env: {
        MAIL_TOKEN: "Bearer {{oauth.access_token}}",
        MAIL_CLIENT_ID: "{{oauth.client_id}}",
        MAIL_REGION: "eu",
      },
      oauthClient: {
        client_id: "client-1",
        client_secret: "client-secret",
        authorization_server: "https://auth.example.test/",
      },
      oauth: {
        tokens: {
          access_token: "access-1",
          refresh_token: "refresh-1",
          token_type: "Bearer",
          expires_in: 3600,
        },
        obtainedAt,
      },
      ...overrides,
    };
  }

  function stdioConnector(
    load: () => OAuthMaterial,
    oauth: Pick<McpOAuthBroker, "providerFor"> | undefined,
  ) {
    const assignment = { ...ASSIGNMENT, server: STDIO_SERVER };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: "secret-1", ciphertext: "cipher" })) },
    };
    const secrets = { load: vi.fn(async () => JSON.stringify(load())) };
    const connector = new McpConnector(
      prisma as never,
      secrets as never,
      { stdioEnabled: true, allowedCommands: ["mail-mcp"] },
      oauth as McpOAuthBroker | undefined,
    );
    return connector;
  }

  /** A broker whose provider holds whatever the stored material says. */
  function brokerFor() {
    return {
      providerFor: vi.fn<McpOAuthBroker["providerFor"]>(async (_server, _context, loaded) =>
        loaded?.material.oauth
          ? new StoredMcpOAuthProvider("server-1", loaded.material, async () => undefined)
          : undefined,
      ),
    };
  }

  function stubSession() {
    const launches: Array<Record<string, string> | undefined> = [];
    vi.spyOn(McpSession.prototype, "connectStdio").mockImplementation(async (options) => {
      launches.push(options.env);
    });
    vi.spyOn(McpSession.prototype, "listTools").mockResolvedValue({ tools: [] });
    vi.spyOn(McpSession.prototype, "close").mockResolvedValue(undefined);
    return launches;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([false, true])(
    "refuses expired launch tokens (refresh token: %s)",
    async (refreshable) => {
      const launches = stubSession();
      const load = stored({}, (value) => {
        if (value.oauth) value.oauth.obtainedAt = Date.now() - 7200_000;
        if (!refreshable) delete value.oauth?.tokens?.refresh_token;
      });
      const connector = stdioConnector(load, brokerFor());
      await connector.discoverTools(context);
      expect(launches).toHaveLength(0);
      await connector.close();
    },
  );

  it("waits for active calls before replacing an expiring process", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const connector = stdioConnector(stored(), brokerFor());
    await connector.discoverTools(context);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    vi.spyOn(McpSession.prototype, "listTools").mockImplementationOnce(async () => {
      enter();
      await held;
      return { tools: [] };
    });
    const active = connector.discoverTools(context);
    await entered;
    vi.setSystemTime(Date.now() + 3550_000);
    await connector.discoverTools(context);
    expect(launches).toHaveLength(1);
    release();
    await active;
    await connector.discoverTools(context);
    expect(launches).toHaveLength(2);
    await connector.close();
  });

  it("launches the process with the OAuth references resolved", async () => {
    const launches = stubSession();
    const load = stored();
    const connector = stdioConnector(load, brokerFor());

    await connector.discoverTools(context);

    expect(launches).toEqual([
      { MAIL_TOKEN: "Bearer access-1", MAIL_CLIENT_ID: "client-1", MAIL_REGION: "eu" },
    ]);
    await connector.close();
  });

  it("resolves the client secret and refresh token too", async () => {
    const launches = stubSession();
    const load = stored({
      env: { ID: "{{oauth.client_id}}:{{oauth.client_secret}}", RT: "{{oauth.refresh_token}}" },
    });
    const connector = stdioConnector(load, brokerFor());

    await connector.discoverTools(context);

    expect(launches).toEqual([{ ID: "client-1:client-secret", RT: "refresh-1" }]);
    await connector.close();
  });

  it("does not involve OAuth for an env without references", async () => {
    const launches = stubSession();
    const load = stored({ env: { MAIL_REGION: "eu" }, oauth: undefined });
    const oauth = brokerFor();
    const connector = stdioConnector(load, oauth);

    await connector.discoverTools(context);

    expect(launches).toEqual([{ MAIL_REGION: "eu" }]);
    expect(oauth.providerFor).not.toHaveBeenCalled();
    await connector.close();
  });

  it.each([
    ["has not connected", stored({ oauth: undefined })],
    ["has no tokens", stored({ oauth: {} })],
  ])("asks the user to connect when the server %s", async (_name, load) => {
    const launches = stubSession();
    const connector = stdioConnector(load, brokerFor());
    const call = {
      tool: "mcp__mail__send",
      args: {},
      executionId: "call-1",
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "send" },
    };

    const events = [];
    for await (const event of connector.execute(call, context)) events.push(event);

    expect(events).toMatchObject([
      { type: "error", message: expect.stringContaining("Reconnect") },
    ]);
    expect(launches).toEqual([]);
    await connector.close();
  });

  it("asks the user to connect when no OAuth broker is configured", async () => {
    const launches = stubSession();
    const connector = stdioConnector(stored(), undefined);
    const call = {
      tool: "mcp__mail__send",
      args: {},
      executionId: "call-1",
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "send" },
    };

    const events = [];
    for await (const event of connector.execute(call, context)) events.push(event);

    expect(events).toMatchObject([
      { type: "error", message: expect.stringContaining("Reconnect") },
    ]);
    expect(launches).toEqual([]);
    await connector.close();
  });

  it("keeps the credential values out of the error when a reference cannot be resolved", async () => {
    const launches = stubSession();
    const load = stored(
      { env: { RT: "{{oauth.refresh_token}}", TOKEN: "{{oauth.access_token}}" } },
      (value) => delete value.oauth?.tokens?.refresh_token,
    );
    const connector = stdioConnector(load, brokerFor());
    const call = {
      tool: "mcp__mail__send",
      args: {},
      executionId: "call-1",
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "send" },
    };

    const events = [];
    for await (const event of connector.execute(call, context)) events.push(event);

    expect(events).toMatchObject([{ type: "error" }]);
    expect(JSON.stringify(events)).not.toContain("access-1");
    expect(launches).toEqual([]);
    await connector.close();
  });

  it("restarts the process before its access token expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const oauth = brokerFor();
    const connector = stdioConnector(stored(), oauth);

    await connector.discoverTools(context);
    vi.setSystemTime(Date.now() + 3600_000 - 120_000);
    await connector.discoverTools(context);
    expect(launches).toHaveLength(1);

    // The provider renews the grant when asked for tokens inside the last minute.
    oauth.providerFor.mockImplementationOnce(async (_server, _context, loaded) => {
      const provider = new StoredMcpOAuthProvider(
        "server-1",
        loaded?.material ?? {},
        async () => undefined,
      );
      vi.spyOn(provider, "tokens").mockImplementation(async () => {
        const renewed = {
          access_token: "access-2",
          refresh_token: "refresh-2",
          token_type: "Bearer",
          expires_in: 3600,
        };
        if (loaded?.material.oauth) {
          loaded.material.oauth.tokens = renewed;
          loaded.material.oauth.obtainedAt = Date.now();
        }
        return renewed;
      });
      return provider;
    });
    vi.setSystemTime(Date.now() + 90_000);
    await connector.discoverTools(context);
    await connector.discoverTools(context);

    expect(launches).toHaveLength(2);
    expect(launches[1]?.MAIL_TOKEN).toBe("Bearer access-2");
    await connector.close();
  });

  it("keeps a process whose env does not use the access token", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const connector = stdioConnector(
      stored({ env: { MAIL_CLIENT_ID: "{{oauth.client_id}}" } }),
      brokerFor(),
    );

    await connector.discoverTools(context);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await connector.discoverTools(context);

    expect(launches).toHaveLength(1);
    await connector.close();
  });

  it("keeps a process whose access token cannot be renewed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const load = stored({}, (value) => delete value.oauth?.tokens?.refresh_token);
    const connector = stdioConnector(load, brokerFor());

    await connector.discoverTools(context);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await connector.discoverTools(context);

    expect(launches).toHaveLength(1);
    await connector.close();
  });
});

describe("MCP connector stdio credential files", () => {
  const STDIO_SERVER = {
    id: "server-1",
    slug: "mail",
    transport: "stdio",
    command: "mail-mcp",
    endpoint: null,
    secretId: "secret-1",
    args: [],
    revision: 1,
  };
  const context = {
    spaceId: "w1",
    userId: "u1",
    botId: "bot-1",
    runId: undefined,
    signal: new AbortController().signal,
  } as never;
  const FILE_TEMPLATE =
    '{"token":"{{oauth.access_token}}","expiry":{{oauth.expires_at}},"scope":"{{oauth.scope}}","type":"{{oauth.token_type}}","id":"{{oauth.client_id}}"}';

  function material(
    overrides: Partial<OAuthMaterial> = {},
    obtainedAt = Date.now(),
  ): OAuthMaterial {
    return {
      env: { MAIL_REGION: "eu" },
      files: { MAIL_CREDENTIALS: FILE_TEMPLATE },
      oauthClient: {
        client_id: "client-1",
        client_secret: "client-secret",
        authorization_server: "https://auth.example.test/",
        scope: "mail.read",
      },
      oauth: {
        tokens: {
          access_token: "access-1",
          refresh_token: "refresh-1",
          token_type: "Bearer",
          expires_in: 3600,
        },
        obtainedAt,
      },
      ...overrides,
    };
  }

  /** Stored as one fixed value, as in the database. */
  function stored(overrides: Partial<OAuthMaterial> = {}, obtainedAt = Date.now()) {
    const json = JSON.stringify(material(overrides, obtainedAt));
    return () => JSON.parse(json) as OAuthMaterial;
  }

  function connectorFor(load: () => OAuthMaterial, withBroker = true, refresh = false) {
    const assignment = { ...ASSIGNMENT, server: STDIO_SERVER };
    const prisma = {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: {
        findMany: vi.fn(async () => [assignment]),
        findFirst: vi.fn(async () => assignment),
      },
      secret: { findFirst: vi.fn(async () => ({ id: "secret-1", ciphertext: "cipher" })) },
    };
    const secrets = { load: vi.fn(async () => JSON.stringify(load())) };
    const broker = {
      providerFor: vi.fn<McpOAuthBroker["providerFor"]>(async (_server, _context, loaded) =>
        loaded?.material.oauth
          ? new StoredMcpOAuthProvider("server-1", loaded.material, async () => undefined, {
              ...(refresh
                ? {
                    refresh: async () => ({
                      tokens: {
                        access_token: "renewed-access",
                        refresh_token: "renewed-refresh",
                        token_type: "Bearer",
                        expires_in: 3600,
                      },
                      obtainedAt: Date.now(),
                    }),
                  }
                : {}),
            })
          : undefined,
      ),
    };
    return new McpConnector(
      prisma as never,
      secrets as never,
      { stdioEnabled: true, allowedCommands: ["mail-mcp"], credentialTempRoot: credentialRoot },
      withBroker ? (broker as unknown as McpOAuthBroker) : undefined,
    );
  }

  const credentialRoot = mkdtempSync(join(tmpdir(), "mcp-credentials-test-"));
  afterAll(() => rmSync(credentialRoot, { recursive: true, force: true }));

  type Launch = {
    env: Record<string, string>;
    /** What the launched process could read at start-up, by env variable. */
    files: Record<string, { content: string; mode: number; dir: string; dirMode: number }>;
  };

  /** Records each launch and snapshots the credential files while they exist. */
  function stubSession(connect?: () => Promise<void>) {
    const launches: Launch[] = [];
    vi.spyOn(McpSession.prototype, "connectStdio").mockImplementation(async (options) => {
      const env = options.env ?? {};
      const files: Launch["files"] = {};
      for (const [key, value] of Object.entries(env)) {
        if (!value.startsWith(tmpdir()) || !existsSync(value)) continue;
        const dir = dirname(value);
        files[key] = {
          content: readFileSync(value, "utf8"),
          mode: statSync(value).mode & 0o777,
          dir,
          dirMode: statSync(dir).mode & 0o777,
        };
      }
      launches.push({ env, files });
      await connect?.();
    });
    vi.spyOn(McpSession.prototype, "listTools").mockResolvedValue({ tools: [] });
    vi.spyOn(McpSession.prototype, "close").mockResolvedValue(undefined);
    return launches;
  }

  const credentialDirs = () =>
    readdirSync(credentialRoot).filter((name) => name.startsWith("rakazo-mcp-"));

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("launches with the refreshed grant when the stored grant has expired", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored({}, Date.now() - 7200_000), true, true);
    await connector.discoverTools(context);
    expect(launches).toHaveLength(1);
    const content = JSON.parse(launches[0]?.files.MAIL_CREDENTIALS?.content ?? "{}");
    expect(content.token).toBe("renewed-access");
    expect(content.expiry).toBeGreaterThan(Date.now());
    await connector.close();
  });

  it("preserves ordinary config values in tool results", async () => {
    stubSession();
    const connector = connectorFor(stored({ env: { DEBUG: "1", NODE_ENV: "production" } }));
    const text = "1 production authorized_user";
    vi.spyOn(McpSession.prototype, "callTool").mockResolvedValue({
      content: [{ type: "text", text }],
    });
    const events = [];
    for await (const event of connector.execute(
      {
        tool: "mcp__mail__read",
        args: {},
        executionId: "test",
        route: { connectorId: "mcp", resourceId: "server-1", toolName: "read" },
      },
      context,
    ))
      events.push(event);
    expect(JSON.stringify(events)).toContain(text);
    await connector.close();
  });

  it("removes credentials when reconnect replaces a session", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored());
    vi.spyOn(McpSession.prototype, "listTools")
      .mockRejectedValueOnce(new StreamableHTTPError(404, "Session not found"))
      .mockResolvedValue({ tools: [] });
    await connector.discoverTools(context);
    expect(launches).toHaveLength(2);
    expect(existsSync(launches[0]?.files.MAIL_CREDENTIALS?.dir ?? "missing")).toBe(false);
    await connector.close();
  });

  it("redacts literal JSON secrets alongside OAuth substitutions on launch and discovery errors", async () => {
    const launches = stubSession();
    const load = stored({
      files: { CREDS: '{"client_secret":"literal-file-secret","token":"{{oauth.access_token}}"}' },
      env: { CUSTOM: "prefix-{{oauth.access_token}}" },
    });
    vi.spyOn(McpSession.prototype, "listTools").mockRejectedValue(
      new Error("literal-file-secret prefix-access-1 access-1"),
    );
    const connector = connectorFor(load);
    const log = vi.spyOn(getLogger(), "error");
    await connector.discoverTools(context);
    expect(JSON.stringify(log.mock.calls)).not.toContain("literal-file-secret");
    expect(JSON.stringify(log.mock.calls)).not.toContain("prefix-access-1");
    await connector.close();
    expect(existsSync(launches[0]?.files.CREDS?.dir ?? "missing")).toBe(false);
  });

  it("removes credentials when the child closes without eviction", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored());
    await connector.discoverTools(context);
    const session = vi.mocked(McpSession.prototype.connectStdio).mock.contexts[0] as McpSession;
    session?.client.onclose?.();
    await vi.waitFor(() =>
      expect(existsSync(launches[0]?.files.MAIL_CREDENTIALS?.dir ?? "missing")).toBe(false),
    );
    await connector.close();
  });

  it("redacts resolved file and environment values when connection fails", async () => {
    stubSession(async () => {
      throw new Error("literal-file-secret prefix-access-1 access-1");
    });
    const connector = connectorFor(
      stored({
        files: { CREDS: '{"secret":"literal-file-secret","token":"{{oauth.access_token}}"}' },
        env: { CUSTOM: "prefix-{{oauth.access_token}}" },
      }),
    );
    const log = vi.spyOn(getLogger(), "error");
    await connector.discoverTools(context);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /literal-file-secret|prefix-access-1|access-1/,
    );
    await connector.close();
  });

  it.each([false, true])("redacts resolved credentials from calls (throws: %s)", async (throws) => {
    stubSession();
    const connector = connectorFor(
      stored({
        files: { CREDS: '{"secret":"literal-file-secret","token":"{{oauth.access_token}}"}' },
        env: { CUSTOM: "prefix-{{oauth.access_token}}" },
      }),
    );
    const text = "literal-file-secret prefix-access-1 access-1";
    vi.spyOn(McpSession.prototype, "callTool").mockImplementation(async () => {
      if (throws) throw new Error(text);
      return { content: [{ type: "text", text }] };
    });
    const events = [];
    for await (const event of connector.execute(
      {
        tool: "mcp__mail__read",
        args: {},
        executionId: "test",
        route: { connectorId: "mcp", resourceId: "server-1", toolName: "read" },
      },
      context,
    ))
      events.push(event);
    expect(events).toMatchObject([{ type: throws ? "error" : "result" }]);
    expect(JSON.stringify(events)).not.toMatch(/literal-file-secret|prefix-access-1|access-1/);
    expect(JSON.stringify(events)).toContain("[redacted]");
    await connector.close();
  });

  it("writes the resolved template to a private file and passes its path in the env", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored());

    await connector.discoverTools(context);

    const [launch] = launches;
    const file = launch?.files.MAIL_CREDENTIALS;
    expect(launch?.env.MAIL_REGION).toBe("eu");
    expect(launch?.env.MAIL_CREDENTIALS?.replace(/\\/g, "/")).toMatch(/\/MAIL_CREDENTIALS$/);
    expect(file?.dir.replace(/\\/g, "/").startsWith(`${credentialRoot.replace(/\\/g, "/")}/rakazo-mcp-`)).toBe(true);
    // Windows reports DOS attributes through stat, not POSIX owner-only bits.
    if (process.platform !== "win32") {
      expect(file?.dirMode).toBe(0o700);
      expect(file?.mode).toBe(0o600);
    }
    expect(JSON.parse(file?.content ?? "")).toEqual({
      token: "access-1",
      expiry: expect.any(Number),
      scope: "mail.read",
      type: "Bearer",
      id: "client-1",
    });
    await connector.close();
  });

  it("uses the granted scope over the configured one and the stored expiry", async () => {
    const launches = stubSession();
    const obtainedAt = Date.now();
    const load = stored(
      {
        oauth: {
          tokens: {
            access_token: "access-1",
            refresh_token: "refresh-1",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "mail.read mail.send",
          },
          obtainedAt,
        },
      },
      obtainedAt,
    );
    const connector = connectorFor(load);

    await connector.discoverTools(context);

    const content = JSON.parse(launches[0]?.files.MAIL_CREDENTIALS?.content ?? "{}");
    expect(content.scope).toBe("mail.read mail.send");
    expect(content.expiry).toBe(obtainedAt + 3600_000);
    await connector.close();
  });

  it("writes a static file without involving OAuth", async () => {
    const launches = stubSession();
    const load = stored({ files: { MAIL_CREDENTIALS: '{"kind":"static"}' }, oauth: undefined });
    const connector = connectorFor(load, false);

    await connector.discoverTools(context);

    expect(launches[0]?.files.MAIL_CREDENTIALS?.content).toBe('{"kind":"static"}');
    await connector.close();
  });

  it("asks the user to connect, and leaves no directory, when a file needs a missing grant", async () => {
    const launches = stubSession();
    const before = credentialDirs();
    const connector = connectorFor(stored({ oauth: undefined }));
    const call = {
      tool: "mcp__mail__send",
      args: {},
      executionId: "call-1",
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "send" },
    };

    const events = [];
    for await (const event of connector.execute(call, context)) events.push(event);

    expect(events).toMatchObject([
      { type: "error", message: expect.stringContaining("Reconnect") },
    ]);
    expect(launches).toEqual([]);
    expect(credentialDirs()).toEqual(before);
    await connector.close();
  });

  it("removes the directory when the process fails to start", async () => {
    const launches = stubSession(async () => {
      throw new Error("spawn failed");
    });
    const connector = connectorFor(stored());

    await connector.discoverTools(context);

    const dir = launches[0]?.files.MAIL_CREDENTIALS?.dir ?? "";
    expect(dir).not.toBe("");
    expect(existsSync(dir)).toBe(false);
    await connector.close();
  });

  it("removes the directory when the connector closes", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored());
    await connector.discoverTools(context);
    const dir = launches[0]?.files.MAIL_CREDENTIALS?.dir ?? "";
    expect(existsSync(dir)).toBe(true);

    await connector.close();

    expect(existsSync(dir)).toBe(false);
  });

  it("replaces the directory when the process restarts before the token expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const connector = connectorFor(stored());

    await connector.discoverTools(context);
    const first = launches[0]?.files.MAIL_CREDENTIALS?.dir ?? "";
    vi.setSystemTime(Date.now() + 3600_000 - 30_000);
    await connector.discoverTools(context);

    const second = launches[1]?.files.MAIL_CREDENTIALS?.dir ?? "";
    expect(launches).toHaveLength(2);
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
    await connector.close();
    expect(existsSync(second)).toBe(false);
  });

  it("keeps a process whose file does not use the access token or expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const connector = connectorFor(
      stored({ files: { MAIL_CREDENTIALS: '{"id":"{{oauth.client_id}}"}' } }),
    );

    await connector.discoverTools(context);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await connector.discoverTools(context);

    expect(launches).toHaveLength(1);
    await connector.close();
  });

  it("restarts for a file that only references expires_at", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const launches = stubSession();
    const connector = connectorFor(
      stored({ files: { MAIL_CREDENTIALS: '{"expiry":{{oauth.expires_at}}}' } }),
    );

    await connector.discoverTools(context);
    vi.setSystemTime(Date.now() + 3600_000 - 30_000);
    await connector.discoverTools(context);

    expect(launches).toHaveLength(2);
    await connector.close();
  });

  it("lets the file path win over an env value with the same name", async () => {
    const launches = stubSession();
    const connector = connectorFor(stored({ env: { MAIL_CREDENTIALS: "plain" } }));

    await connector.discoverTools(context);

    const env = launches[0]?.env.MAIL_CREDENTIALS;
    expect(env).not.toBe("plain");
    expect(env).toBe(launches[0] && Object.keys(launches[0].files).length ? env : undefined);
    expect(launches[0]?.files.MAIL_CREDENTIALS).toBeDefined();
    await connector.close();
  });
});

describe("MCP connector private endpoints", () => {
  const privateAssignment = {
    ...ASSIGNMENT,
    server: { ...SERVER, endpoint: "http://10.0.0.8:3927/mcp" },
  };
  const lanDnsAssignment = {
    ...ASSIGNMENT,
    server: { ...SERVER, endpoint: "https://mcp.lan.test/mcp" },
  };

  it("does not connect a private IP for a non-owner when the instance escape is off", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: { findMany: vi.fn().mockResolvedValue([privateAssignment]) },
        deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "owner" })) },
      } as never,
      {} as never,
      { network: { fetch, resolveHostname: async () => [{ address: "10.0.0.8", family: 4 }] } },
    );
    const tools = await connector.discoverTools({
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never);
    expect(tools).toEqual(unavailableOnly());
    expect(fetch).not.toHaveBeenCalled();
    await connector.close();
  });

  it.each(["http://localhost:3100/api/auth/get-session", "https://127.0.0.1:3100/mcp"])(
    "does not connect loopback %s for a non-owner",
    async (endpoint) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const connector = new McpConnector(
        {
          mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
          botMcpServer: {
            findMany: vi
              .fn()
              .mockResolvedValue([{ ...ASSIGNMENT, server: { ...SERVER, endpoint } }]),
          },
          deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "owner" })) },
        } as never,
        {} as never,
        { network: { fetch, resolveHostname: async () => [{ address: "127.0.0.1", family: 4 }] } },
      );
      const tools = await connector.discoverTools({
        spaceId: "w1",
        userId: "u1",
        botId: "bot-1",
        signal: new AbortController().signal,
      } as never);
      expect(tools).toEqual(unavailableOnly());
      expect(fetch).not.toHaveBeenCalled();
      await connector.close();
    },
  );

  it("connects a private IP under explicit operator configuration", async () => {
    const state = { failNext: false, initializations: 0 };
    vi.stubGlobal("fetch", mcpFetch(state, "http://10.0.0.8:3927/mcp"));
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: { findMany: vi.fn().mockResolvedValue([privateAssignment]) },
        deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
      } as never,
      {} as never,
      {
        allowPrivateEndpoint: true,
        network: {
          fetch: (input, init) => globalThis.fetch(input, init),
          resolveHostname: async () => [{ address: "10.0.0.8", family: 4 }],
        },
      },
    );
    const tools = await connector.discoverTools({
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never);
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__demo__echo"]);
    await connector.close();
  });

  it("connects a private-resolving DNS name under explicit operator configuration", async () => {
    const state = { failNext: false, initializations: 0 };
    vi.stubGlobal("fetch", mcpFetch(state, "https://mcp.lan.test/mcp"));
    const connector = new McpConnector(
      {
        mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
        botMcpServer: { findMany: vi.fn().mockResolvedValue([lanDnsAssignment]) },
        deploymentSettings: { findUnique: vi.fn(async () => ({ ownerUserId: "u1" })) },
      } as never,
      {} as never,
      {
        allowPrivateEndpoint: true,
        network: {
          fetch: (input, init) => globalThis.fetch(input, init),
          resolveHostname: async () => [{ address: "10.0.0.8", family: 4 }],
        },
      },
    );
    const tools = await connector.discoverTools({
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    } as never);
    expect(tools.map((tool) => tool.name)).toEqual(["mcp__demo__echo"]);
    await connector.close();
  });
});

describe("allowlistDrift", () => {
  it("names the allowed tools the server no longer offers", () => {
    const offered = [{ name: "echo" }, { name: "upper" }];
    expect(allowlistDrift(["echo", "vanished_tool"], offered)).toEqual({
      missing: ["vanished_tool"],
      offered: 2,
      stringAllowedCount: 2,
    });
    expect(allowlistDrift(["echo"], offered).missing).toEqual([]);
    // allowedTools is a Json column, so it can hold anything: it must not throw.
    expect(allowlistDrift(null, offered)).toEqual({
      missing: [],
      offered: 2,
      stringAllowedCount: 0,
    });
    // Non-string JSON values are ignored for both missing and the warning ratio.
    expect(allowlistDrift([42, "vanished_tool"], offered)).toEqual({
      missing: ["vanished_tool"],
      offered: 2,
      stringAllowedCount: 1,
    });
  });
});

it("preserves explicit MCP read-only annotations for unattended consumers", async () => {
  const state = {
    failNext: false,
    initializations: 0,
    tools: [
      { name: "read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "write", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
      { name: "unknown", inputSchema: { type: "object" } },
    ],
  };
  vi.stubGlobal("fetch", mcpFetch(state));
  const connector = new McpConnector(
    {
      mcpServer: { findMany: vi.fn().mockResolvedValue([]) },
      botMcpServer: { findMany: vi.fn(async () => [ASSIGNMENT]) },
    } as never,
    new EncryptedSecretStore("fake-key"),
    { network: TEST_NETWORK },
  );
  try {
    const tools = await connector.discoverTools({
      operationId: "test",
      traceId: "test",
      spaceId: "w1",
      userId: "u1",
      botId: "bot-1",
      signal: new AbortController().signal,
    });
    expect(tools.map((tool) => tool.readOnly)).toEqual([true, false, undefined]);
  } finally {
    await connector.close();
  }
});
