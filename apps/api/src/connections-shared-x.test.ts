import { RPCHandler } from "@orpc/server/fetch";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { SHARED_X_RETIRED_MESSAGE } from "../../../../contracts/browser-x.js";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "a@example.test", isDeploymentOwner: false };
const item = (slug: string, connected: boolean) => ({ connectorId: "composio", slug, name: slug, logo: null, connected, noAuth: false });

function setup(existing: Array<{ id: string }> | null) {
  const begin = vi.fn().mockResolvedValue({ state: "state", authorizationUrl: null });
  const findFirst = vi.fn().mockResolvedValue(existing?.[0] ?? null);
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const tx = {
    $executeRaw: vi.fn(),
    connection: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "c1", connectorId: "composio", provider: "twitter", displayName: "X", status: "pending", createdAt: new Date("2026-01-01T00:00:00Z") }),
      updateMany,
    },
  };
  const prisma = {
    connection: { findFirst, updateMany },
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(tx)),
  } as unknown as PrismaClient;
  const provider = {
    begin,
    describe: () => ({ id: "composio" }),
    catalog: vi.fn(async () => [item("gmail", false), item("twitter", false), item("slack", true)]),
    listReconnectRefs: vi.fn(async () => []),
  };
  const handler = new RPCHandler(
    createRouter({ prisma, connectors: { managed: () => provider, managedProviders: () => [provider] }, env: { webOrigin: "https://app.example.test" } } as unknown as RouterDeps),
  );
  const call = async (path: string, json: unknown) => {
    const { response } = await handler.handle(
      new Request(`https://app.example.test/rpc/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json }) }),
      { prefix: "/rpc", context: { actor } },
    );
    return { status: response!.status, body: await response!.json() };
  };
  return { begin, findFirst, call };
}

describe("the shared account's X (specs/composio-x-extension-parity, phase 3)", () => {
  it("is refused for a new connection, with the way forward, and nothing starts", async () => {
    const t = setup(null);
    const result = await t.call("connections/begin", { connectorId: "composio", provider: "twitter", displayName: "X" });
    expect(result.status).toBe(400);
    expect(result.body.json.message).toBe(SHARED_X_RETIRED_MESSAGE);
    expect(SHARED_X_RETIRED_MESSAGE).toMatch(/extension/);
    expect(SHARED_X_RETIRED_MESSAGE).toMatch(/own Composio/);
    expect(t.begin).not.toHaveBeenCalled();
    expect(t.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "user-1", spaceId: "space-1", provider: "twitter" }) }));
  });

  it("still lets someone with an existing X connection reconnect it", async () => {
    const t = setup([{ id: "old" }]);
    expect((await t.call("connections/begin", { connectorId: "composio", provider: "Twitter", displayName: "X" })).status).toBe(200);
    expect(t.begin).toHaveBeenCalledTimes(1);
  });

  it("does not touch other apps", async () => {
    const t = setup(null);
    expect((await t.call("connections/begin", { connectorId: "composio", provider: "gmail", displayName: "Gmail" })).status).toBe(200);
    expect(t.findFirst).not.toHaveBeenCalled();
  });

  it("drops X from the catalog unless it is already connected", async () => {
    const t = setup(null);
    const listed = await t.call("connections/catalog", { connectorId: "composio" });
    expect(listed.body.json.map((entry: { slug: string }) => entry.slug)).toEqual(["gmail", "slack"]);
  });
});
