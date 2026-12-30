import { beforeEach, expect, it, vi } from "vitest";
import type { RpcClient } from "./rpc";
vi.mock("./mcp-connect", () => ({ connectMcpOauth: vi.fn() }));
import { BUILTIN_ACCOUNT_LIMIT, connectBuiltinIntegration, removeBuiltinAccount, renameBuiltinAccount } from "./connect-builtin-integration";
import { BUILTIN_INTEGRATIONS } from "../pages/marketplace/builtin-integrations";
const servers = { list: vi.fn(), create: vi.fn(), update: vi.fn(), test: vi.fn(), remove: vi.fn() };
const client = { mcp: { servers } } as unknown as RpcClient;
const auth = vi.fn();
const created = { id: "owned", spaceId: "space", revision: 1 };
const checked = { ...created, revision: 2, health: { status: "ok" } };
beforeEach(() => {
  for (const mock of Object.values(servers)) mock.mockReset();
  servers.list.mockResolvedValue([]);
  servers.create.mockResolvedValue(created);
  servers.test.mockImplementation(async ({ id }: { id: string }) => ({ ...checked, id }));
  auth.mockReset().mockResolvedValue("connected");
});
it("uses the bound Space client for authorization and verifies before reporting success", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 expect(await connectBuiltinIntegration(app, client, undefined, auth)).toBe(true);
 expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ endpoint: app.endpoint, headers: {} }));
 expect(auth).toHaveBeenCalledExactlyOnceWith("owned", client, undefined); expect(servers.test).toHaveBeenCalledWith({ id: "owned" });
});
it.each([
  { id: "other", spaceId: "space", revision: 1 },
  { id: "owned", spaceId: "elsewhere", revision: 1 },
  { id: "owned", spaceId: "space", revision: 2 },
])(
  "rejects a stale key verification for $id in $spaceId at revision $revision",
  async (receipt) => {
    const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "composio-connect")!;
    servers.create.mockResolvedValueOnce({ id: "owned", spaceId: "space", revision: 1 });
    servers.test.mockResolvedValueOnce({ ...receipt, health: { status: "ok" } });
    await expect(connectBuiltinIntegration(app, client, "ck_fixture", auth)).rejects.toThrow();
    expect(servers.test).toHaveBeenCalledExactlyOnceWith({ id: "owned" });
  },
);

it.each(["ok", "error"])(
  "leaves a newly added account intact if another tab replaced it before the probe returned %s",
  async (status) => {
    const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "composio-connect")!;
    servers.test.mockResolvedValueOnce({ ...checked, revision: 3, health: { status } });
    await expect(
      connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true }),
    ).rejects.toThrow();
    expect(servers.test).toHaveBeenCalledExactlyOnceWith({ id: created.id });
    expect(servers.remove).not.toHaveBeenCalled();
  },
);

it("does not follow an update receipt to another account", async () => {
  const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "composio-connect")!;
  servers.list.mockResolvedValue([registered(app.slug, "first"), registered(app.slug, "second")]);
  servers.update.mockResolvedValueOnce({ ...checked, id: "second" });
  await expect(connectBuiltinIntegration(app, client, "ck_fixture", auth)).rejects.toThrow();
  expect(servers.update).toHaveBeenCalledWith(expect.objectContaining({ id: "first" }));
  expect(servers.test).not.toHaveBeenCalled();
  expect(servers.remove).not.toHaveBeenCalled();
});

it("does not approve or report a cancelled or failed connection as connected", async () => {
  const app = BUILTIN_INTEGRATIONS.find((app) => app.slug === "linear")!;
  auth.mockResolvedValue("cancelled");
  expect(await connectBuiltinIntegration(app, client, undefined, auth)).toBe(false);
  expect(servers.test).not.toHaveBeenCalled();
  auth.mockResolvedValue("connected");
  servers.test.mockResolvedValue({
    ...checked,
    health: { status: "error", message: "Connection failed" },
  });
  await expect(connectBuiltinIntegration(app, client, undefined, auth)).rejects.toThrow(
    "Connection failed",
  );
});
it("does not register an account after the person leaves while the list is loading", async () => {
  const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "linear")!;
  const controller = new AbortController();
  const result = connectBuiltinIntegration(app, client, undefined, auth, {
    signal: controller.signal,
  });
  controller.abort();
  expect(await result).toBe(false);
  expect(servers.create).not.toHaveBeenCalled();
  expect(servers.update).not.toHaveBeenCalled();
  expect(auth).not.toHaveBeenCalled();
});

it.each(["list", "create", "update", "authorize", "test", "remove"] as const)(
  "releases the dialog on abort even if %s has not answered",
  async (step) => {
    const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "linear")!;
    const controller = new AbortController();
    if (step === "update")
      servers.list.mockResolvedValue([registered("linear", "first", { enabled: false })]);
    if (step === "remove") auth.mockResolvedValue("cancelled");
    const delayed = step === "authorize" ? auth : servers[step];
    const replies = {
      list: [],
      create: created,
      update: { ...checked, id: "first" },
      authorize: "connected",
      test: checked,
      remove: undefined,
    };
    let finish!: () => void;
    const started = new Promise<void>((start) => {
      delayed.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(replies[step]);
            start();
          }),
      );
    });
    const request = connectBuiltinIntegration(app, client, undefined, auth, {
      signal: controller.signal,
      addAccount: step !== "update",
    });
    await started;
    controller.abort();
    // Only wait for queued continuations, never for the delayed server response.
    const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const result = await Promise.race([request, nextTurn()]);
    if (step === "test" || step === "authorize") {
      expect(servers.remove).toHaveBeenCalledExactlyOnceWith({
        id: "owned",
        revision: step === "test" ? 2 : 1,
      });
    }
    finish();
    await nextTurn();
    expect(result).toBe(false);
    expect(servers.list).toHaveBeenCalledExactlyOnceWith(undefined, { signal: controller.signal });
    if (step === "test") {
      expect(servers.test).toHaveBeenCalledExactlyOnceWith(
        { id: "owned" },
        { signal: controller.signal },
      );
    } else {
      expect(servers.test).not.toHaveBeenCalled();
    }
    if (step === "list" || step === "create" || step === "update")
      expect(auth).not.toHaveBeenCalled();
    if (step === "list" || step === "update") {
      expect(servers.create).not.toHaveBeenCalled();
      expect(servers.remove).not.toHaveBeenCalled();
    } else {
      expect(servers.create).toHaveBeenCalledOnce();
      expect(servers.remove).toHaveBeenCalledExactlyOnceWith({
        id: "owned",
        revision: step === "test" ? 2 : 1,
      });
    }
  },
);

it("stops before testing if the person cancels while the sign-in result is pending", async () => {
  const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === "linear")!;
  const controller = new AbortController();
  auth.mockImplementationOnce(async () => {
    controller.abort();
    return "connected";
  });
  const result = await connectBuiltinIntegration(app, client, undefined, auth, {
    signal: controller.signal,
    addAccount: true,
  });
  expect(result).toBe(false);
  expect(servers.test).not.toHaveBeenCalled();
  expect(servers.remove).toHaveBeenCalledExactlyOnceWith({ id: "owned", revision: 1 });
});

it("reuses the existing app and sends keys only through the encrypted server configuration", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "github")!;
 await expect(connectBuiltinIntegration(app, client, undefined, auth)).rejects.toThrow("API key"); expect(servers.create).not.toHaveBeenCalled();
 servers.list.mockResolvedValue([registered("github", "existing", { slug: "personal-github" })]);
 servers.update.mockResolvedValue({ ...checked, id: "existing" });
 expect(await connectBuiltinIntegration(app, client, "test-only-key", auth)).toBe(true);
 expect(servers.create).not.toHaveBeenCalled(); expect(auth).not.toHaveBeenCalled();
 expect(servers.update).toHaveBeenCalledWith({ id: "existing", config: expect.objectContaining({ endpoint: app.endpoint, headers: { Authorization: "Bearer test-only-key" } }) });
});
it("signs in to an either-way app without a key and stores its own header when a key is typed", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 expect(await connectBuiltinIntegration(app, client, undefined, auth)).toBe(true);
 expect(auth).toHaveBeenCalledExactlyOnceWith("owned", client, undefined);
 expect(servers.create).toHaveBeenLastCalledWith(expect.objectContaining({ headers: {} }));
 auth.mockClear(); servers.create.mockClear();
 servers.test.mockResolvedValueOnce({ ...created, health: { status: "ok" } });
 expect(await connectBuiltinIntegration(app, client, " ck_test-only ", auth)).toBe(true);
 expect(auth).not.toHaveBeenCalled();
 expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "https://connect.composio.dev/mcp", headers: { "x-consumer-api-key": "ck_test-only" } }));
});
it("ignores a key for an OAuth-only app", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 expect(await connectBuiltinIntegration(app, client, "stray", auth)).toBe(true);
 expect(auth).toHaveBeenCalledOnce(); expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ headers: {} }));
});

const registered = (slug: string, id: string, extra: Record<string, unknown> = {}) => ({
  ...created,
  id,
  slug: id === "first" ? `app-${slug}` : `app-${slug}-${id}`,
  name: BUILTIN_INTEGRATIONS.find((app) => app.slug === slug)!.name,
  description: "",
  endpoint: BUILTIN_INTEGRATIONS.find((app) => app.slug === slug)!.endpoint,
  headerKeys: [],
  enabled: true,
  ...extra,
});
it("signs in again to the chosen account instead of the first one", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 servers.list.mockResolvedValue([registered("linear", "first"), registered("linear", "second", { name: "Work" })]);
 expect(await connectBuiltinIntegration(app, client, undefined, auth, { serverId: "second" })).toBe(true);
 expect(auth).toHaveBeenCalledExactlyOnceWith("second", client, undefined);
 expect(servers.create).not.toHaveBeenCalled(); expect(servers.update).not.toHaveBeenCalled(); expect(servers.remove).not.toHaveBeenCalled();
 await expect(connectBuiltinIntegration(app, client, undefined, auth, { serverId: "gone" })).rejects.toThrow("no longer connected");
});
it("keeps an account's label when its key is replaced", async () => {
  const app = BUILTIN_INTEGRATIONS.find((app) => app.slug === "github")!;
  servers.list.mockResolvedValue([
    registered("github", "first", { name: "Personal", headerKeys: ["Authorization"] }),
  ]);
  servers.update.mockResolvedValue({ ...checked, id: "first" });
  await connectBuiltinIntegration(app, client, "test-only-key", auth);
  expect(servers.update).toHaveBeenCalledWith({
    id: "first",
    config: expect.objectContaining({
      slug: "app-github",
      name: "Personal",
      headers: { Authorization: "Bearer test-only-key" },
    }),
  });
});
it("adds another account under a new slug and a numbered name, leaving the others untouched", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 servers.list.mockResolvedValue([registered("linear", "first"), registered("linear", "x", { slug: "app-linear-2" })]);
 expect(await connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true })).toBe(true);
 expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ slug: "app-linear-3", name: "Linear 3", endpoint: app.endpoint }));
 expect(servers.update).not.toHaveBeenCalled();
 expect(auth).toHaveBeenCalledExactlyOnceWith("owned", client, undefined);
 servers.create.mockClear();
 await connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true, label: "  Client work  " });
 expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Client work" }));
});
it("registers a typed key as a new account without reusing the first one's key", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 servers.list.mockResolvedValue([registered("composio-connect", "first", { headerKeys: ["x-consumer-api-key"] })]);
 servers.test.mockResolvedValueOnce({ ...created, health: { status: "ok" } });
 expect(await connectBuiltinIntegration(app, client, "ck_second", auth, { addAccount: true })).toBe(true);
 expect(servers.create).toHaveBeenCalledWith(expect.objectContaining({ slug: "app-composio-connect-2", headers: { "x-consumer-api-key": "ck_second" } }));
 expect(auth).not.toHaveBeenCalled();
});
it("removes the account it added when the sign-in is cancelled or the check fails", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 servers.list.mockResolvedValue([registered("linear", "first")]);
 auth.mockResolvedValue("cancelled");
 expect(await connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true })).toBe(false);
 expect(servers.remove).toHaveBeenCalledExactlyOnceWith({ id: "owned", revision: 1 });
 servers.remove.mockClear(); auth.mockResolvedValue("connected"); servers.test.mockResolvedValue({ ...checked, health: { status: "error", message: "Connection failed" } });
 await expect(connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true })).rejects.toThrow("Connection failed");
 expect(servers.remove).toHaveBeenCalledExactlyOnceWith({ id: "owned", revision: 2 });
 // Re-signing in to an existing account never removes it.
 servers.remove.mockClear(); auth.mockResolvedValue("cancelled");
 await connectBuiltinIntegration(app, client, undefined, auth, { serverId: "first" });
 expect(servers.remove).not.toHaveBeenCalled();
});
it("stops at the account limit", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 servers.list.mockResolvedValue(Array.from({ length: BUILTIN_ACCOUNT_LIMIT }, (_, index) => registered("linear", String(index))));
 await expect(connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true })).rejects.toThrow(`At most ${BUILTIN_ACCOUNT_LIMIT}`);
 expect(servers.create).not.toHaveBeenCalled();
});
it("renames one account keeping its stored key and rejects an empty name", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "github")!;
 const server = registered("github", "first", { headerKeys: ["Authorization"] }) as never;
 servers.update.mockResolvedValue({ id: "first" });
 await renameBuiltinAccount(app, client, server, "  Work  ");
 expect(servers.update).toHaveBeenCalledWith({ id: "first", config: expect.objectContaining({ slug: "app-github", name: "Work", headers: { Authorization: "" } }) });
 await expect(renameBuiltinAccount(app, client, server, "   ")).rejects.toThrow("name is required");
});
it("keeps a switched-off account off when it is renamed", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "github")!;
 servers.update.mockResolvedValue({ id: "off" });
 await renameBuiltinAccount(app, client, registered("github", "off", { enabled: false }) as never, "Old");
 expect(servers.update).toHaveBeenCalledWith({ id: "off", config: expect.objectContaining({ name: "Old", enabled: false }) });
});
it("removes exactly one account", async () => {
  await removeBuiltinAccount(client, { id: "second", revision: 4 } as never);
  expect(servers.remove).toHaveBeenCalledExactlyOnceWith({ id: "second", revision: 4 });
});
it("hands the abort signal to the sign-in so the person can give up and use a key", async () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 const controller = new AbortController();
 auth.mockResolvedValue("cancelled");
 expect(await connectBuiltinIntegration(app, client, undefined, auth, { addAccount: true, signal: controller.signal })).toBe(false);
 expect(auth).toHaveBeenCalledExactlyOnceWith("owned", client, controller.signal);
 expect(servers.remove).toHaveBeenCalledWith({ id: "owned", revision: 1 });
});
