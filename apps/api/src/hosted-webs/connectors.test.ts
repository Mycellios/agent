import { ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({
  current: {
    access: { role: "interact", identified: true },
    bundle: {
      capabilities: ["connectors"],
      connectors: [
        { server: "mcp:notes", tools: ["add", "search"] },
        { server: "composio:github", tools: ["GITHUB_LIST_ISSUES"] },
      ],
    },
  } as unknown,
  minimum: [] as string[],
  error: null as Error | null,
}));
vi.mock("./data.js", () => ({
  requireAppCapability: async (_db: unknown, _actor: unknown, _target: unknown, name: string, minimum: string) => {
    access.minimum.push(`${name}:${minimum}`);
    if (access.error) throw access.error;
    return access.current;
  },
}));
const home = vi.hoisted(() => ({
  value: { userId: "viewer", spaceId: "viewer-home", organizationId: "viewer-org" } as unknown,
}));
vi.mock("./viewer-home.js", async (original) => ({
  ...(await original<typeof import("./viewer-home.js")>()),
  hostedWebViewerHome: async () => home.value,
}));

const { hostedWebConnectorsService } = await import("./connectors.js");

const viewer = { userId: "viewer", spaceId: "owner-space" } as never;
const target = { id: "00000000-0000-4000-8000-000000000001", preview: false };
const server = { id: "srv", slug: "notes", name: "Notes", userId: "viewer", spaceId: "viewer-home" };

function setup(over: Partial<Parameters<typeof hostedWebConnectorsService>[1]> = {}) {
  const db = {
    mcpServer: { findFirst: vi.fn(async () => server) },
    connection: {
      findFirst: vi.fn(async () => ({
        id: "conn",
        provider: "github",
        displayName: "GitHub",
        providerRef: "ref",
      })),
    },
  };
  const mcp = {
    callServerTool: vi.fn(async () => ({ content: [{ type: "text", text: "found" }] })),
    listServerTools: vi.fn(async () => [
      { name: "search", readOnly: true },
      { name: "add", readOnly: false },
      { name: "delete_everything", readOnly: false },
    ]),
  };
  const execute = vi.fn(async function* () {
    yield { type: "result" as const, data: { data: [{ title: "Bug" }] } };
  });
  const deps = {
    available: true,
    mcp,
    managed: vi.fn(() => ({ execute }) as never),
    ...over,
  };
  return { service: hostedWebConnectorsService(db as never, deps), db, mcp, execute, deps };
}

describe("hosted web connectors (phase 6)", () => {
  beforeEach(() => {
    access.error = null;
    access.minimum = [];
    home.value = { userId: "viewer", spaceId: "viewer-home", organizationId: "viewer-org" };
    (access.current as { access: unknown }).access = { role: "interact", identified: true };
  });

  it("is unavailable while the deployment flag is off and never calls a connector", async () => {
    const { service, mcp } = setup({ available: false });
    expect(await service.status(viewer, target)).toEqual({ available: false });
    expect(await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} })).toMatchObject({
      ok: false,
      error: "unavailable",
    });
    expect(mcp.callServerTool).not.toHaveBeenCalled();
  });

  it("needs interact, a known viewer and, in draft previews, the owner", async () => {
    const { service } = setup();
    expect(await service.status(viewer, target)).toEqual({ available: true });
    expect(access.minimum).toContain("connectors:interact");
    access.error = new ORPCError("FORBIDDEN");
    expect(await service.status(viewer, target)).toEqual({ available: false });
    access.error = null;
    (access.current as { access: unknown }).access = { role: "view", identified: false };
    expect(await service.status(viewer, target)).toEqual({ available: false });
    (access.current as { access: unknown }).access = { role: "edit", identified: true };
    expect(await service.status(viewer, { ...target, preview: true })).toEqual({ available: false });
    (access.current as { access: unknown }).access = { role: "owner", identified: true };
    expect(await service.status(viewer, { ...target, preview: true })).toEqual({ available: true });
  });

  it("calls only allowlisted tools, with the viewer's own MCP server", async () => {
    const { service, mcp, db } = setup();
    expect(
      await service.call(viewer, { ...target, server: "mcp:notes", tool: "delete_everything", input: {} }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
    expect(
      await service.call(viewer, { ...target, server: "mcp:other", tool: "search", input: {} }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
    expect(mcp.callServerTool).not.toHaveBeenCalled();
    const result = await service.call(viewer, {
      ...target,
      server: "mcp:notes",
      tool: "search",
      input: { q: "x" },
    });
    expect(result).toEqual({ ok: true, result: { content: [{ type: "text", text: "found" }] } });
    // The viewer's row in their own Space, never the app owner's.
    expect(db.mcpServer.findFirst).toHaveBeenCalledWith({
      where: { spaceId: "viewer-home", userId: "viewer", slug: "notes", enabled: true },
    });
    const [usedServer, context, tool, args] = mcp.callServerTool.mock.calls[0] as unknown as [
      unknown,
      { userId: string; spaceId: string },
      string,
      unknown,
    ];
    expect(usedServer).toBe(server);
    expect(context).toMatchObject({ userId: "viewer", spaceId: "viewer-home" });
    expect([tool, args]).toEqual(["search", { q: "x" }]);
  });

  it("answers not_connected when the viewer has no such connection", async () => {
    const { service, db, mcp } = setup();
    db.mcpServer.findFirst.mockResolvedValueOnce(null as never);
    expect(
      await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} }),
    ).toMatchObject({ ok: false, error: "not_connected" });
    home.value = null;
    expect(
      await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} }),
    ).toMatchObject({ ok: false, error: "not_connected" });
    expect(mcp.callServerTool).not.toHaveBeenCalled();
  });

  it("runs a Composio tool on the viewer's own connected account", async () => {
    const { service, execute, db } = setup();
    const result = await service.call(viewer, {
      ...target,
      server: "composio:github",
      tool: "GITHUB_LIST_ISSUES",
      input: { repo: "a/b" },
    });
    expect(result).toEqual({ ok: true, result: { data: [{ title: "Bug" }] } });
    expect(db.connection.findFirst).toHaveBeenCalledWith({
      where: {
        spaceId: "viewer-home",
        userId: "viewer",
        connectorId: "composio",
        provider: "github",
        status: "connected",
      },
    });
    const [call, context] = execute.mock.calls[0] as unknown as [
      { tool: string; connectionId: string },
      { userId: string; connectedConnections: Array<{ id: string }> },
    ];
    expect(call).toMatchObject({ tool: "GITHUB_LIST_ISSUES", connectionId: "conn" });
    expect(context.userId).toBe("viewer");
    expect(context.connectedConnections.map((connection) => connection.id)).toEqual(["conn"]);
  });

  it("bounds input and output, maps failures to codes and never forwards upstream errors", async () => {
    const { service, mcp } = setup();
    expect(
      await service.call(viewer, {
        ...target,
        server: "mcp:notes",
        tool: "search",
        input: { q: "x".repeat(70 * 1024) },
      }),
    ).toMatchObject({ ok: false, error: "too_large" });
    mcp.callServerTool.mockResolvedValueOnce({ content: "y".repeat(300 * 1024) } as never);
    expect(
      await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} }),
    ).toMatchObject({ ok: false, error: "too_large" });
    mcp.callServerTool.mockRejectedValueOnce(new Error("token sk-secret leaked") as never);
    const failed = await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} });
    expect(failed).toMatchObject({ ok: false, error: "failed" });
    expect(JSON.stringify(failed)).not.toContain("sk-secret");
    mcp.callServerTool.mockResolvedValueOnce({ isError: true, content: [] } as never);
    expect(
      await service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} }),
    ).toMatchObject({ ok: false, error: "failed" });
  });

  it("rate limits each viewer per app", async () => {
    let now = 0;
    const { service } = setup({ now: () => now });
    const call = () => service.call(viewer, { ...target, server: "mcp:notes", tool: "search", input: {} });
    for (let i = 0; i < 30; i++) expect((await call()).ok).toBe(true);
    expect(await call()).toMatchObject({ ok: false, error: "rate_limited" });
    now = 61_000;
    expect((await call()).ok).toBe(true);
  });

  it("describes a server for consent with read-only hints from the viewer's own server", async () => {
    const { service } = setup();
    expect(await service.describe(viewer, { ...target, server: "mcp:notes" })).toEqual({
      server: "mcp:notes",
      name: "Notes",
      connected: true,
      tools: [
        { name: "add", readOnly: false },
        { name: "search", readOnly: true },
      ],
    });
    expect(await service.describe(viewer, { ...target, server: "composio:github" })).toMatchObject({
      connected: true,
      tools: [{ name: "GITHUB_LIST_ISSUES", readOnly: null }],
    });
    await expect(service.describe(viewer, { ...target, server: "mcp:other" })).rejects.toThrow();
  });
});
