import type { AdapterContext, ManagedConnectorProvider } from "@mycellios/adapter-kit";
import type { ConnectionCatalogItem, MessageBlock } from "@mycellios/contracts";
import type * as db from "@mycellios/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectApp } from "./connect-app.js";

const stored = vi.hoisted(() => [] as { blocks: MessageBlock[]; clientNonce: string }[]);
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<typeof db>()),
  createThreadMessageInTransaction: vi.fn(async (_tx, input) => {
    stored.push(input);
    return { id: "card" };
  }),
  appendEventInTransaction: vi.fn(async () => ({ seq: 1, firstResponse: true })),
}));
const entry: ConnectionCatalogItem = {
  connectorId: "fake",
  slug: "gmail",
  name: "Gmail",
  logo: null,
  connected: false,
  noAuth: false,
};
function fixture(items = [entry], servers: unknown[] = []) {
  const tx = {
    $executeRaw: vi.fn(),
    message: {
      findMany: vi.fn(async () => stored),
      findFirst: vi.fn(
        async ({ where }: { where: { clientNonce: string } }) =>
          stored.find((message) => message.clientNonce === where.clientNonce) ?? null,
      ),
    },
  };
  const deps = {
    prisma: {
      $transaction: vi.fn(async (fn) => fn(tx)),
      mcpServer: { findMany: vi.fn(async () => servers) },
    },
    events: { notify: vi.fn() },
  } as unknown as Parameters<typeof connectApp>[0];
  const catalog = vi.fn(async () => items);
  const providers = [
    { describe: () => ({ id: "fake" }), catalog },
  ] as unknown as ManagedConnectorProvider[];
  const context = {
    spaceId: "space",
    userId: "user",
    botId: "bot",
    operationId: "test",
    traceId: "test",
    signal: new AbortController().signal,
  } as AdapterContext;
  const target = { id: "run", spaceId: "space", botId: "bot", threadId: "chat" };
  return {
    deps,
    providers,
    context,
    target,
    catalog,
    call: (app: unknown = "Gmail", effect = "effect") =>
      connectApp(deps, providers, context, target, app, effect),
  };
}
beforeEach(() => {
  stored.length = 0;
  vi.clearAllMocks();
});
describe("connect_app execution", () => {
  it("uses only catalog fields and actor context", async () => {
    const f = fixture();
    await f.call("GMAIL");
    expect(stored).toEqual([
      {
        threadId: "chat",
        botId: "bot",
        runId: "run",
        role: "bot",
        blocks: [
          {
            kind: "app_connect",
            connectorId: "fake",
            provider: "gmail",
            name: "Gmail",
            description: "Search, read, draft, and send email.",
            logo: null,
            status: "pending",
          },
        ],
        clientNonce: "connect-app:effect",
      },
    ]);
    expect(f.catalog).toHaveBeenCalledWith(f.context, "GMAIL");
    expect(f.deps.events.notify).toHaveBeenCalledWith("chat", 1, "run");
  });
  it("does not accept model card objects or an empty name", async () => {
    const f = fixture();
    await f.call({ app: "Gmail", name: "untrusted", logo: "untrusted" });
    expect(await f.call("")).toHaveProperty("error");
    expect(stored).toHaveLength(0);
  });
  it("returns connected state without posting", async () => {
    const f = fixture([{ ...entry, connected: true }]);
    expect(await f.call()).toMatchObject({ status: "connected" });
    expect(stored).toHaveLength(0);
  });
  it("dedupes replay even after the original card connects", async () => {
    const f = fixture();
    await f.call();
    stored[0]!.blocks = stored[0]!.blocks.map(
      (block) => ({ ...block, status: "connected" }) as MessageBlock,
    );
    await f.call();
    expect(stored).toHaveLength(1);
  });
  it("reuses a pending card from a different effect", async () => {
    const f = fixture();
    await f.call();
    await f.call("gmail", "another-effect");
    expect(stored).toHaveLength(1);
  });
});

it("falls back to the catalog when search does not recognize a featured alias", async () => {
  const f = fixture();
  f.catalog.mockImplementation(async (_context?: unknown, query?: string) =>
    query ? [] : [{ ...entry, slug: "googlecalendar", name: "Google Calendar" }],
  );
  await f.call("gcal");
  expect(stored[0]?.blocks[0]).toMatchObject({
    provider: "googlecalendar",
    name: "Google Calendar",
  });
});

it("treats an app connected through a later provider as connected", async () => {
  const f = fixture();
  const providers = [
    { describe: () => ({ id: "fake" }), catalog: async () => [entry] },
    {
      describe: () => ({ id: "other" }),
      catalog: async () => [{ ...entry, connectorId: "other", connected: true }],
    },
  ] as unknown as ManagedConnectorProvider[];
  const result = await connectApp(f.deps, providers, f.context, f.target, "Gmail", "effect");
  expect(result).toMatchObject({ status: "connected" });
  expect(stored).toHaveLength(0);
});

describe("apps no provider lists go through Composio", () => {
  const composio = {
    id: "mcp",
    name: "Composio",
    transport: "streamable_http",
    endpoint: "https://connect.composio.dev/mcp",
    allMicos: false,
    assignments: [] as unknown[],
  };
  it("shows the Composio card, naming the app, when Composio is not connected", async () => {
    const f = fixture([]);
    const result = await f.call("discord");
    expect(stored[0]?.blocks).toEqual([
      expect.objectContaining({
        kind: "app_connect",
        connectorId: "composio-connect",
        provider: "composio-connect",
        name: "Composio",
        status: "pending",
        forApp: { name: "Discord", logo: "https://logos.composio.dev/api/discord" },
      }),
    ]);
    expect(result).toMatchObject({ status: "pending" });
    expect(JSON.stringify(result)).toContain("two steps");
    expect(f.deps.prisma.mcpServer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endpoint: "https://connect.composio.dev/mcp",
          spaceId: "space",
          userId: "user",
        }),
      }),
    );
  });
  it("uses the real Composio slug for a nickname", async () => {
    const f = fixture([]);
    await f.call("gsheet");
    expect(stored[0]?.blocks[0]).toMatchObject({
      forApp: { name: "Gsheet", logo: "https://logos.composio.dev/api/googlesheets" },
    });
  });
  it("shows the Composio card once, even for another app", async () => {
    const f = fixture([]);
    await f.call("discord");
    const second = await f.call("slackbot-lite", "another");
    expect(stored).toHaveLength(1);
    expect(second).toMatchObject({ status: "pending" });
  });
  it("asks for the Mico's access when Composio exists but this Mico cannot use it", async () => {
    const f = fixture([], [composio]);
    await f.call("discord");
    expect(stored[0]?.blocks).toEqual([
      {
        kind: "mcp_approval",
        name: "Composio",
        serverId: "mcp",
        transport: "streamable_http",
        endpoint: "https://connect.composio.dev/mcp",
        needsOAuth: false,
        status: "pending",
      },
    ]);
  });
  it("does not offer an excluded shared Composio connection or an approval card", async () => {
    const denied = fixture([], [{ ...composio, allMicos: true, assignments: [{ allowAllTools: false, allowedTools: [] }] }]);
    expect(await denied.call("discord")).toMatchObject({ status: "access_disabled" });
    expect(stored).toHaveLength(0);
  });
  it("posts nothing when this Mico already has Composio", async () => {
    const assigned = fixture([], [{ ...composio, assignments: [{ allowAllTools: true, allowedTools: [] }] }]);
    expect(await assigned.call("discord")).toMatchObject({ status: "composio_connected" });
    const shared = fixture([], [{ ...composio, allMicos: true }]);
    expect(await shared.call("discord")).toMatchObject({ status: "composio_connected" });
    expect(stored).toHaveLength(0);
  });
  it("keeps a provider's own entry ahead of Composio", async () => {
    const f = fixture();
    await f.call("Gmail");
    expect(stored[0]?.blocks[0]).toMatchObject({ connectorId: "fake", provider: "gmail" });
    expect(f.deps.prisma.mcpServer.findMany).not.toHaveBeenCalled();
  });
});
