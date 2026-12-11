import { RetiredSharedComposioProvider, SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE } from "@mycellios/adapters";
import type { PrismaClient } from "@mycellios/db";
import { RPCHandler } from "@orpc/server/fetch";
import { describe, expect, it, vi } from "vitest";
import { SHARED_X_RETIRED_MESSAGE } from "../../../../contracts/browser-x.js";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "a@example.test", isDeploymentOwner: false };

function setup(retired: boolean, rows: Array<Record<string, unknown>> = []) {
  const begin = vi.fn().mockResolvedValue({ state: "state", authorizationUrl: null });
  const inner = {
    begin,
    describe: () => ({ id: "composio" }),
    catalog: vi.fn(async () => []),
    revoke: vi.fn(),
  };
  const provider = retired ? new RetiredSharedComposioProvider(inner as never) : inner;
  const findFirst = vi.fn().mockResolvedValue({ id: "old" });
  const findMany = vi.fn().mockResolvedValue(rows);
  const transaction = vi.fn(async (run: (tx: unknown) => Promise<unknown>) =>
    run({
      $executeRaw: vi.fn(),
      connection: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: "c1", connectorId: "composio", provider: "gmail", displayName: "Gmail", status: "pending", createdAt: new Date("2026-01-01T00:00:00Z") }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    }),
  );
  const prisma = { connection: { findFirst, findMany, updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, $transaction: transaction } as unknown as PrismaClient;
  const handler = new RPCHandler(
    createRouter({
      prisma,
      sharedComposioEnabled: !retired,
      integrationSettings: { resolve: async () => provider },
      connectors: { managed: () => provider, managedProviders: () => [provider] },
      env: { webOrigin: "https://app.example.test" },
    } as unknown as RouterDeps),
  );
  const call = async (path: string, json: unknown) => {
    const { response } = await handler.handle(
      new Request(`https://app.example.test/rpc/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json }) }),
      { prefix: "/rpc", context: { actor } },
    );
    return { status: response!.status, body: await response!.json() };
  };
  return { begin, call, transaction };
}

describe("retiring the shared Composio account (specs/composio-x-extension-parity, phase 3)", () => {
  it("refuses a new connection with the way forward and starts nothing", async () => {
    const t = setup(true);
    const result = await t.call("connections/begin", { connectorId: "composio", provider: "gmail", displayName: "Gmail" });
    expect(result.status).toBe(400);
    expect(result.body.json.message).toBe(SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE);
    expect(result.body.json.data).toEqual({ code: "shared_composio_retired" });
    expect(t.begin).not.toHaveBeenCalled();
    expect(t.transaction).not.toHaveBeenCalled();
  });

  it("points X to the extension, even for someone who had it connected", async () => {
    const t = setup(true);
    const result = await t.call("connections/begin", { connectorId: "composio", provider: "twitter", displayName: "X" });
    expect(result.status).toBe(400);
    expect(result.body.json.message).toBe(SHARED_X_RETIRED_MESSAGE);
    expect(t.begin).not.toHaveBeenCalled();
  });

  it("keeps connecting when the shared account is enabled", async () => {
    const t = setup(false);
    const ok = await t.call("connections/begin", { connectorId: "composio", provider: "gmail", displayName: "Gmail" });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(t.begin).toHaveBeenCalledTimes(1);
  });

  it("marks existing shared connections for reconnecting without touching them", async () => {
    const row = (id: string, connectorId: string, status: string) => ({ id, connectorId, provider: "gmail", displayName: "Gmail", status, createdAt: new Date("2026-01-01T00:00:00Z") });
    const rows = [row("a", "composio", "connected"), row("b", "composio", "revoked"), row("c", "mcp", "connected")];
    const retired = await setup(true, rows).call("connections/list", {});
    expect(retired.body.json.map((entry: { id: string; sharedRetired?: boolean }) => [entry.id, entry.sharedRetired ?? false])).toEqual([["a", true], ["b", false], ["c", false]]);
    const enabled = await setup(false, rows).call("connections/list", {});
    expect(enabled.body.json.some((entry: { sharedRetired?: boolean }) => entry.sharedRetired)).toBe(false);
  });
});
