import { createRouterClient } from "@orpc/server";
import { serializeModelSecret } from "@mycellios/adapters";
import { describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";
import { isAgentKey } from "./routes/mycellios-api-keys.js";

const AGENT_SECRET = `myc_live_agentkey01_${"s".repeat(43)}`;
const keyRow = (id: string, prefix: string, name: string) => ({
  id, name, prefix, created_at: "2026-11-01T10:00:00.000Z", last_used_at: null, revoked_at: null as string | null,
});

function fixture({ sso = true, agentKey = true, enabled = true, spaceId = "space" } = {}) {
  const grants = {
    bot: { findMany: vi.fn(async () => []) },
    accountMicoGrant: {
      create: vi.fn(async (_args: { data: { keyId: string; expiresAt: Date } }) => ({})),
      findMany: vi.fn(async (): Promise<{ keyId: string; expiresAt: Date }[]> => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    $queryRaw: vi.fn(async (sql: TemplateStringsArray): Promise<{ id: string; botId?: string; name?: string }[]> =>
      sql.join("").includes("FROM mico_api_keys") ? [] : [{ id: "bot-a", name: "First" }, { id: "bot-b", name: "Second" }]),
    routine: { groupBy: vi.fn(async (): Promise<unknown[]> => []), updateManyAndReturn: vi.fn(async () => [{ id: "routine-1", createdByTokenId: "grant" }]) },
    micoRoutineAudit: { createMany: vi.fn(async () => ({ count: 1 })) },
    micoApiKey: {
      deleteMany: vi.fn(async () => ({ count: 1 })),
      groupBy: vi.fn(async (): Promise<unknown[]> => []),
      createMany: vi.fn(async (_input: { data: { id: string; digest: string; spaceId: string; expiresAt: Date }[] }) => ({ count: 2 })),
      findMany: vi.fn(async (): Promise<{ id: string; spaceId: string; expiresAt: Date }[]> => []),
    },
    micoScriptSettings: { createMany: vi.fn(async () => ({ count: 2 })) },
  };
  const token = vi.fn(async () => "fixture-oidc-session");
  const rows = [
    keyRow("key_agent", "myc_live_agentkey01", "Mycellios Agent"),
    keyRow("key_app", "myc_live_appkey0001", "My application"),
  ];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const method = init?.method ?? "GET";
    if (String(url) === "https://www.mycellios.com/v1/account" && method === "GET")
      return Response.json({ object: "account", user_id: "remote-owner" });
    if (String(url) === "https://www.mycellios.com/v1/api-keys" && method === "GET") return Response.json({ data: rows });
    if (String(url) === "https://www.mycellios.com/v1/api-keys" && method === "POST")
      return Response.json({ ...keyRow("key_new", "myc_live_newkey0001", "CLI"), secret: `myc_live_newkey0001_${"n".repeat(43)}` }, { status: 201 });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response("unexpected", { status: 500 });
  });
  const credential = { id: "credential", provider: "openai-compatible", secretId: "secret", userPreferences: [] };
  const cancel = vi.fn(async () => undefined);
  const deps = {
    jobs: { cancel },
    auth: { oidcAccessToken: token },
    modelConnectionFetch: transport,
    env: { mycelliosSso: sso, sandboxProvider: "fake", micoScriptsEnabled: enabled, micoRoutineApiEnabled: enabled },
    prisma: {
      $transaction: (task: (tx: typeof grants) => Promise<unknown>) => task(grants),
      accountMicoGrant: grants.accountMicoGrant,
      micoApiKey: grants.micoApiKey,
      routine: grants.routine,
      userModelCredential: { findMany: vi.fn(async () => (agentKey ? [credential] : [])) },
      secret: { findFirst: vi.fn(async () => ({ ciphertext: "encrypted" })) },
    },
    secrets: {
      load: vi.fn(async () => serializeModelSecret({
        kind: "openai_compatible", baseUrl: "https://www.mycellios.com/v1", apiKey: AGENT_SECRET,
      })),
    },
  } as unknown as RouterDeps;
  const client = createRouterClient(createRouter(deps), { context: {
    actor: { userId: "owner", spaceId, email: "owner@example.test" },
    requestHeaders: new Headers(),
  } as never });
  return { client, transport, token, grants, rows, cancel };
}

describe("Mycellios API keys in the Agent account", () => {
  it("lists keys with the owner's server-side session and marks Agent's own key", async () => {
    const f = fixture();
    const result = await f.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
    expect(f.token).toHaveBeenCalledWith(expect.any(Headers), "owner");
    const [url, init] = f.transport.mock.calls[0]!;
    expect(url).toBe("https://www.mycellios.com/v1/api-keys");
    expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-oidc-session");
    expect(result.apiBaseUrl).toBe("https://www.mycellios.com/v1");
    expect(result.keys.map((key) => [key.id, key.usedByAgent])).toEqual([["key_agent", true], ["key_app", false]]);
    expect(JSON.stringify(result)).not.toContain("fixture-oidc-session");
    expect(JSON.stringify(result)).not.toContain(AGENT_SECRET);
  });

  it("returns a new secret once to the caller", async () => {
    const f = fixture();
    const created = await f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "  CLI  " });
    expect(created.micos).toBeUndefined();
    expect(created.secret).toMatch(/^myc_live_newkey0001_/);
    expect(created.key).toMatchObject({ id: "key_new", prefix: "myc_live_newkey0001", usedByAgent: false });
    expect(JSON.parse(String(f.transport.mock.calls[0]![1]?.body))).toEqual({ name: "CLI" });
  });

  it("creates one account key only on explicit opt-in, with separate grants and a single list entry", async () => {
    const f = fixture();
    const result = await f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "CLI", allMicos: true });
    expect(result.key.allMicos).toBe(true);
    expect(f.grants.accountMicoGrant.create).not.toHaveBeenCalled();
    expect(result.micos).toEqual([{ id: "bot-a", name: "First" }, { id: "bot-b", name: "Second" }]);
    expect(f.transport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(f.transport.mock.calls[0]![1]?.body))).toEqual({ name: "CLI" });
    const rows = f.grants.micoApiKey.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.digest)).size).toBe(2);
    expect(JSON.stringify(rows)).not.toContain(result.secret);
    f.grants.micoApiKey.findMany.mockResolvedValueOnce(rows);
    f.rows.push(keyRow(result.key.id, result.key.prefix, "CLI"));
    const list = await f.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
    expect(list.keys.filter((key) => key.allMicos).map((key) => key.id)).toEqual([result.key.id]);
  });

  it("reconciles only explicitly revoked grants on an authenticated account refresh", async () => {
    const f = fixture();
    const result = await f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "CLI", allMicos: true });
    const rows = f.grants.micoApiKey.createMany.mock.calls[0]![0].data;
    const revoked = { ...keyRow(result.key.id, result.key.prefix, "CLI"), revoked_at: "2026-12-24T09:00:00Z" };
    f.rows.push(revoked);
    f.grants.micoApiKey.findMany.mockResolvedValue(rows);
    f.grants.$queryRaw.mockResolvedValueOnce(rows);
    const list = await f.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
    expect(list.keys.some((key) => key.allMicos)).toBe(false);
    expect(f.grants.micoApiKey.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: "space", userId: "owner", id: { in: rows.map((row) => row.id) } },
    });
    expect(f.grants.routine.updateManyAndReturn).toHaveBeenCalledTimes(1);
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.transport.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("counts, pauses and revokes only the original grants when the owner changes Spaces", async () => {
    const f = fixture();
    const created = await f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "CLI", allMicos: true });
    const grants = f.grants.micoApiKey.createMany.mock.calls[0]![0].data;
    const other = fixture({ spaceId: "other" });
    other.rows.push(keyRow(created.key.id, created.key.prefix, "CLI"));
    other.grants.micoApiKey.findMany.mockResolvedValue(grants);
    other.grants.routine.groupBy.mockResolvedValue([{ createdByTokenId: grants[0]!.id, _count: { _all: 3 } }]);
    const key = { expectedUserId: "owner", keyId: created.key.id };
    const list = await other.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
    expect(list.keys.at(-1)).toMatchObject({ allMicos: true, routines: 3 });
    other.grants.$queryRaw.mockResolvedValue(grants);
    expect(await other.client.mycelliosApiKeys.pauseRoutines(key)).toEqual({ paused: 1 });
    expect(other.grants.micoApiKey.deleteMany).not.toHaveBeenCalled();
    expect(other.transport.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    await other.client.mycelliosApiKeys.revoke(key);
    expect(other.grants.micoApiKey.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: "space", userId: "owner", id: { in: grants.map((row) => row.id) } },
    });
    expect(other.cancel).toHaveBeenCalledTimes(2);
    await expect(other.client.mycelliosApiKeys.pauseRoutines({ ...key, keyId: "unknown" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps ordinary keys unchanged and checks the feature switches before issuance", async () => {
    const f = fixture({ enabled: false });
    const input = { expectedUserId: "owner", name: "CLI" };
    await expect(f.client.mycelliosApiKeys.create({ ...input, allMicos: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(f.transport).not.toHaveBeenCalled();
    await f.client.mycelliosApiKeys.create(input);
    expect(f.grants.$queryRaw).not.toHaveBeenCalled();
  });

  it("revokes a new upstream key if one Mico is at capacity", async () => {
    const f = fixture();
    f.grants.micoApiKey.groupBy.mockResolvedValueOnce([{ botId: "bot-b" }]);
    await expect(f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "CLI", allMicos: true }))
      .rejects.toMatchObject({ code: "CONFLICT", data: { micoId: "bot-b", micoName: "Second" } });
    expect(f.grants.micoApiKey.createMany).not.toHaveBeenCalled();
    expect(f.transport).toHaveBeenLastCalledWith("https://www.mycellios.com/v1/api-keys/key_new", expect.objectContaining({ method: "DELETE" }));
  });

  it("revokes an ordinary key and refuses Agent's own key before any change", async () => {
    const f = fixture();
    expect(await f.client.mycelliosApiKeys.revoke({ expectedUserId: "owner", keyId: "key_app" })).toEqual({ revoked: true });
    expect(f.transport).toHaveBeenLastCalledWith("https://www.mycellios.com/v1/api-keys/key_app", expect.objectContaining({ method: "DELETE" }));
    f.transport.mockClear();
    await expect(f.client.mycelliosApiKeys.revoke({ expectedUserId: "owner", keyId: "key_agent" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.transport.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("rejects another account and signed-out SSO before reading a token", async () => {
    const f = fixture();
    await expect(f.client.mycelliosApiKeys.list({ expectedUserId: "someone-else" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const g = fixture({ sso: false });
    await expect(g.client.mycelliosApiKeys.list({ expectedUserId: "owner" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(f.token).not.toHaveBeenCalled();
    expect(g.transport).not.toHaveBeenCalled();
  });

  it("maps upstream failures without exposing their body", async () => {
    const f = fixture();
    f.transport.mockResolvedValueOnce(new Response("private upstream diagnostic", { status: 409 }));
    const error = await f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "Extra" }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect(String((error as Error).message)).not.toContain("private upstream diagnostic");
  });

  it("matches Agent's key only by its full public prefix", () => {
    expect(isAgentKey("myc_live_agentkey01", AGENT_SECRET)).toBe(true);
    expect(isAgentKey("myc_live_agentkey0", AGENT_SECRET)).toBe(false);
    expect(isAgentKey("myc_live_agentkey01", undefined)).toBe(false);
  });
});

it("binds a global grant to the verified remote owner before any Micos exist", async () => {
  const f = fixture();
  const input = { expectedUserId: "owner", name: "CLI", accountWide: true as const };
  await expect(f.client.mycelliosApiKeys.create({ ...input, allMicos: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(f.transport).not.toHaveBeenCalled();
  const result = await f.client.mycelliosApiKeys.create(input);
  expect(result.micos).toEqual([]);
  expect(result.key.accountWide).toBe(true);
  expect(f.grants.micoApiKey.createMany).not.toHaveBeenCalled();
  const { data } = f.grants.accountMicoGrant.create.mock.calls[0]![0];
  expect(data).toMatchObject({ userId: "owner", remoteUserId: "remote-owner", keyId: result.key.id });
  expect(JSON.stringify(data)).not.toContain(result.secret);
  f.grants.accountMicoGrant.findMany.mockResolvedValue([data]);
  f.rows.push(keyRow(result.key.id, result.key.prefix, "CLI"));
  const list = await f.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
  expect(list.keys.at(-1)).toMatchObject({ accountWide: true, allMicos: false, routines: 0 });
  f.rows.at(-1)!.revoked_at = "2026-12-24T10:00:00Z";
  await f.client.mycelliosApiKeys.list({ expectedUserId: "owner" });
  expect(f.grants.accountMicoGrant.deleteMany).toHaveBeenCalledWith({ where: { userId: "owner", keyId: result.key.id } });
});

it("removes the new network key when account-wide authorization cannot be saved", async () => {
  const f = fixture();
  f.grants.accountMicoGrant.create.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(f.client.mycelliosApiKeys.create({ expectedUserId: "owner", name: "CLI", accountWide: true }))
    .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(f.transport).toHaveBeenLastCalledWith("https://www.mycellios.com/v1/api-keys/key_new", expect.objectContaining({ method: "DELETE" }));
});
