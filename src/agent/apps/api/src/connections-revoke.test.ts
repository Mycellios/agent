import { RPCHandler } from "@orpc/server/fetch";
import { expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";

const actor = {
  userId: "me",
  spaceId: "space",
  email: "me@example.test",
  isDeploymentOwner: false,
};
const app = { connectorId: "composio", provider: "gmail" };
const home = {
  ...app,
  id: "home",
  displayName: "Gmail",
  status: "connected",
  providerRef: "remote-home",
  createdAt: new Date(0),
  updatedAt: new Date(1000),
};
const work = { ...home, id: "work", providerRef: "remote-work" };

function setup(visible: (typeof home)[], locked = visible) {
  let rows = visible;
  const revoke = vi.fn();
  const cancelAuthorizationRequest = vi.fn();
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const tx = {
    // The read before the advisory lock still sees the original authorization.
    $executeRaw: vi.fn(async () => {
      rows = locked;
    }),
    $queryRaw: vi.fn(async () => rows),
    connection: {
      findMany: vi.fn(async () => rows),
      create: vi.fn(async () => rows[0]),
      updateManyAndReturn: vi.fn(async () => rows),
      findFirst: vi.fn(async () => rows[0]),
      count: vi.fn(async () => rows.length - 1),
      updateMany,
    },
  };
  const handler = new RPCHandler(
    createRouter({
      prisma: { ...tx, $transaction: (run: (client: typeof tx) => unknown) => run(tx) },
      connectors: {
        managed: () => ({
          revoke,
          cancelAuthorizationRequest,
          begin: async () => ({
            authorizationUrl: "https://auth.example.test/",
            state: home.providerRef,
          }),
        }),
      },
      env: { webOrigin: "https://app.example.test" },
    } as unknown as RouterDeps),
  );
  async function call(path: string, json: unknown) {
    const { response } = await handler.handle(
      new Request(`https://app.example.test/rpc/connections/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    return { status: response!.status, data: (await response!.json()).json };
  }
  async function confirm() {
    const accounts = await call("accounts", app);
    expect(accounts.status).toBe(200);
    expect(JSON.stringify(accounts.data)).not.toContain("remote-");
    const expectedRevisions = accounts.data.map(
      (row: { revokeRevision: string }) => row.revokeRevision,
    );
    return call("revoke", { connectionId: home.id, expectedRevisions });
  }
  return { confirm, call, updateMany, revoke, cancelAuthorizationRequest };
}

it("returns the saved pending grant for immediate cancellation without exposing provider state", async () => {
  const test = setup([{ ...home, status: "pending" }]);
  const started = await test.call("begin", { ...app, displayName: home.displayName });
  const accounts = await test.call("accounts", app);
  expect(started.status).toBe(200);
  expect(started.data.pending).toMatchObject({
    id: home.id,
    status: "pending",
    revokeRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(started.data.pending.revokeRevision).toBe(accounts.data[0].revokeRevision);
  expect(JSON.stringify(started.data)).not.toContain(home.providerRef);
  expect((await test.confirm()).status).toBe(200);
  expect(test.cancelAuthorizationRequest).toHaveBeenCalledExactlyOnceWith(
    home.providerRef,
    expect.anything(),
  );
  expect(test.revoke).not.toHaveBeenCalled();
});

it.each([
  ["same id and label, different grant", [home], [{ ...home, providerRef: "replacement" }]],
  ["same reference after reconnect", [home], [{ ...home, updatedAt: new Date(2000) }]],
  ["another account replaced", [home, work], [home, { ...work, providerRef: "replacement" }]],
  ["sign-in completed before cancel", [{ ...home, status: "pending" }], [home]],
] as const)("declines a stale decision under the provider lock: %s", async (_, visible, locked) => {
  const test = setup([...visible], [...locked]);
  expect((await test.confirm()).status).toBe(409);
  expect(test.updateMany).not.toHaveBeenCalled();
  expect(test.revoke).not.toHaveBeenCalled();
  expect(test.cancelAuthorizationRequest).not.toHaveBeenCalled();
});

it("revokes only the unchanged, confirmed grant and keeps older callers working", async () => {
  const test = setup([home, work]);
  expect((await test.confirm()).status).toBe(200);
  expect(test.revoke).toHaveBeenCalledExactlyOnceWith(home.providerRef, expect.anything());
  const legacy = setup([home]);
  expect((await legacy.call("revoke", { connectionId: home.id })).status).toBe(200);
  expect(legacy.revoke).toHaveBeenCalledExactlyOnceWith(home.providerRef, expect.anything());
});
