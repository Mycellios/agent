// @vitest-environment jsdom
import type { McpServer } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  connections: {
    catalog: vi.fn(),
    list: vi.fn(),
    accounts: vi.fn(),
    tools: vi.fn(),
    begin: vi.fn(),
    complete: vi.fn(),
    revoke: vi.fn(),
  },
  capabilities: { list: vi.fn(), catalogSearch: vi.fn() },
  mcp: {
    servers: { list: vi.fn(), create: vi.fn(), update: vi.fn(), test: vi.fn(), remove: vi.fn() },
    assignments: { all: vi.fn(), list: vi.fn(), approve: vi.fn(), setAccess: vi.fn() },
  },
  bots: { list: vi.fn() },
  onboarding: { appConnected: vi.fn() },
}));
vi.mock("../lib/rpc", () => ({ rpc: api, rpcForSpace: () => api, createSpaceRpc: () => api, selectedSpaceId: () => null }));
const connectMcpOauth = vi.hoisted(() => vi.fn());
vi.mock("../lib/mcp-connect", () => ({ MCP_OAUTH_CHANNEL: "test", mcpOAuthRedirectUri: () => "", connectMcpOauth }));
vi.mock("@lingui/react/macro", () => ({
  Plural: ({ value }: { value: number }) => <>{value}</>,
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((out, part, index) => out + part + (values[index] ?? ""), ""),
  }),
}));
vi.mock("./XReplies", () => ({ XReplies: () => <section data-testid="x-replies" /> }));
vi.mock("./TailscaleConnections", () => ({ TailscaleConnections: () => null }));
import { spaceQueries } from "../lib/query";
import { SpaceRpcProvider } from "../lib/space-rpc";
import { BUILTIN_INTEGRATIONS } from "./marketplace/builtin-integrations";
import { PluginsOverlay } from "./PluginsOverlay";

const composio = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
const connectedComposio = { id: "srv-composio", spaceId: "space-1", revision: 1, slug: "app-composio-connect", name: "Composio", createdAt: "2026-01-01T00:00:00Z", description: "", endpoint: composio.endpoint, enabled: true, oauthStatus: "connected", hasSecret: false, health: { status: "ok" }, headerKeys: [] } as unknown as McpServer;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  api.connections.catalog.mockReset().mockResolvedValue([]);
  api.connections.list.mockReset().mockResolvedValue([]);
  api.capabilities.list.mockReset().mockResolvedValue([]);
  api.capabilities.catalogSearch.mockReset().mockResolvedValue({ enabled: false, results: [] });
  api.mcp.servers.list.mockReset().mockResolvedValue([]);
  api.mcp.servers.remove.mockReset().mockResolvedValue(undefined);
  api.mcp.servers.create.mockReset().mockResolvedValue({ id: "srv-new", spaceId: "space-1", revision: 1, slug: "app-composio-connect-2", name: "Composio 2" });
  api.mcp.servers.update.mockReset().mockImplementation(async (input: { id: string }) => ({ id: input.id, spaceId: "space-1", revision: 2 }));
  api.mcp.servers.test.mockReset().mockImplementation(async ({ id }: { id: string }) => ({
    id,
    spaceId: "space-1",
    revision: 2,
    health: { status: "ok" },
  }));
  api.mcp.assignments.all.mockReset().mockResolvedValue([]);
  api.mcp.assignments.list.mockReset().mockResolvedValue([]);
  api.mcp.assignments.approve.mockReset().mockImplementation(async (input: { botId: string; serverId: string }) => ({ id: "a", ...input, allowAllTools: true, allowedTools: [] }));
  api.mcp.assignments.setAccess.mockReset().mockResolvedValue([]);
  api.bots.list.mockReset().mockResolvedValue([{ id: "bot-1", name: "Ada", archivedAt: null }, { id: "bot-2", name: "Bruno", archivedAt: null }]);
  connectMcpOauth.mockReset().mockResolvedValue("connected");
});
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; host?.remove(); });

async function mount(props: Partial<Parameters<typeof PluginsOverlay>[0]> = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(
    <QueryClientProvider client={client}>
      <SpaceRpcProvider spaceId="space-1" client={api as never}>
        <PluginsOverlay onClose={() => {}} {...props} />
      </SpaceRpcProvider>
    </QueryClientProvider>,
  ));
  // A link to one app's page opens it instead of the list.
  if (props.initialIntegration) return client;
  await vi.waitFor(() => expect(host.querySelector('[data-testid="connection-tile-composio-connect"], [data-testid="marketplace-apps"] .rk-market-rows')).toBeTruthy());
  return client;
}
const tile = (slug: string) => [...host.querySelectorAll(".rk-market-rows > div")].find(node => node.textContent?.includes(slug)) as HTMLElement;
const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
async function openComposioPage() {
  const open = [...tile("Composio").querySelectorAll("button")].find(button => button.textContent?.includes("Composio"))!;
  await act(async () => open.click());
  await vi.waitFor(() => expect(byId("builtin-detail")).toBeTruthy());
}

it("opens the page of an app that is not connected, with its guide and a Connect action", async () => {
  await mount({ onStartChat: vi.fn() });
  expect(byId("builtin-detail")).toBeNull();
  await openComposioPage();
  expect(byId("builtin-status")!.textContent).toBe("Not connected");
  expect(byId("integration-guide")).toBeTruthy();
  expect(host.querySelectorAll('[data-testid="integration-prompts"] button')).toHaveLength(3);
  expect(host.querySelector("h1")?.textContent).toBe("Composio");
  // The list header and search give way to the page.
  expect(host.querySelector(".rk-market-search")).toBeNull();
  await act(async () => (host.querySelector('button[aria-label="Back"]') as HTMLButtonElement).click());
  expect(byId("builtin-detail")).toBeNull();
  expect(host.querySelector(".rk-market-search")).toBeTruthy();
});

it("opens the same page for a connected app and disconnects it after a confirmation", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  await mount({ onStartChat: vi.fn() });
  await vi.waitFor(() => expect(tile("Composio").textContent).toContain("Added"));
  await openComposioPage();
  expect(byId("builtin-status")!.textContent).toBe("Connected");
  expect(byId("integration-guide")).toBeTruthy();
  expect(host.querySelectorAll('[data-testid="integration-prompts"] button')).toHaveLength(3);
  expect(byId("builtin-reconnect-srv-composio")!.textContent).toBe("Sign in again");
  await act(async () => byId("builtin-disconnect-srv-composio")!.click());
  expect(api.mcp.servers.remove).not.toHaveBeenCalled();
  api.mcp.servers.list.mockResolvedValue([]);
  await act(async () => byId("builtin-disconnect-confirm-srv-composio")!.click());
  expect(api.mcp.servers.remove).toHaveBeenCalledWith({ id: "srv-composio", revision: 1 });
  await vi.waitFor(() => expect(byId("builtin-status")!.textContent).toBe("Not connected"));
  expect(byId("builtin-accounts")).toBeNull();
});

it("keeps the connect dialog short when the page already shows the guide", async () => {
  await mount({ onStartChat: vi.fn() });
  await openComposioPage();
  await act(async () => byId("builtin-detail-connect")!.click());
  const dialog = document.body.querySelector('[data-testid="builtin-connect-body"]')!;
  expect(dialog).toBeTruthy();
  expect(dialog.querySelector('[data-testid="builtin-sign-in"]')).toBeTruthy();
  expect(dialog.querySelector('[data-testid="integration-guide"]')).toBeNull();
  expect(dialog.querySelector('[data-testid="integration-prompts"]')).toBeNull();
});

it("still shows the guide in the connect dialog opened from the list", async () => {
  await mount();
  const connect = [...tile("Composio").querySelectorAll("button")].find(button => button.textContent?.includes("Connect"))!;
  await act(async () => connect.click());
  const dialog = document.body.querySelector('[data-testid="builtin-connect-body"]')!;
  expect(dialog.querySelector('[data-testid="integration-guide"]')).toBeTruthy();
});

const secondComposio = { ...connectedComposio, id: "srv-two", slug: "app-composio-connect-2", name: "Work", createdAt: "2026-02-01T00:00:00Z" } as McpServer;
const setValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};

it("adds a second account at the same address without touching the first", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  await mount();
  await vi.waitFor(() => expect(tile("Composio").textContent).toContain("Added"));
  await openComposioPage();
  await act(async () => byId("builtin-add-account")!.click());
  // Composio takes a sign-in or a key, so the dialog offers both before anything is registered.
  expect(api.mcp.servers.create).not.toHaveBeenCalled();
  await act(async () => (document.body.querySelector('[data-testid="builtin-sign-in"]') as HTMLButtonElement).click());
  expect(api.mcp.servers.create).toHaveBeenCalledWith(expect.objectContaining({ slug: "app-composio-connect-2", name: "Composio 2", endpoint: composio.endpoint }));
  expect(api.mcp.servers.update).not.toHaveBeenCalled();
  expect(connectMcpOauth).toHaveBeenCalledWith("srv-new", expect.anything(), expect.any(AbortSignal));
  expect(api.mcp.servers.remove).not.toHaveBeenCalled();
});

it("removes the account it just added when the sign-in is cancelled", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  connectMcpOauth.mockResolvedValue("cancelled");
  await mount();
  await openComposioPage();
  await act(async () => byId("builtin-add-account")!.click());
  await act(async () => (document.body.querySelector('[data-testid="builtin-sign-in"]') as HTMLButtonElement).click());
  expect(api.mcp.servers.remove).toHaveBeenCalledWith({ id: "srv-new", revision: 1 });
});

it("signs in again to one account and renames it, leaving the other alone", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio, secondComposio]);
  await mount();
  await openComposioPage();
  await act(async () => byId("builtin-reconnect-srv-two")!.click());
  expect(connectMcpOauth).toHaveBeenCalledWith("srv-two", expect.anything(), expect.any(AbortSignal));
  expect(api.mcp.servers.create).not.toHaveBeenCalled();
  await act(async () => byId("builtin-rename-srv-two")!.click());
  setValue(host.querySelector("input") as HTMLInputElement, "Personal");
  await act(async () => byId("builtin-rename-save-srv-two")!.click());
  expect(api.mcp.servers.update).toHaveBeenCalledWith({ id: "srv-two", config: expect.objectContaining({ slug: "app-composio-connect-2", name: "Personal", endpoint: composio.endpoint }) });
});

it("disconnects one of two accounts, and every account from the confirmation section", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio, secondComposio]);
  await mount();
  await openComposioPage();
  await act(async () => byId("builtin-disconnect-srv-two")!.click());
  await act(async () => byId("builtin-disconnect-confirm-srv-two")!.click());
  expect(api.mcp.servers.remove).toHaveBeenCalledTimes(1);
  expect(api.mcp.servers.remove).toHaveBeenCalledWith({ id: "srv-two", revision: 1 });
  api.mcp.servers.remove.mockClear();
  await act(async () => byId("builtin-disconnect-all")!.click());
  await act(async () => byId("builtin-disconnect-all-confirm")!.click());
  expect(api.mcp.servers.remove.mock.calls.map(call => call[0].id).sort()).toEqual(["srv-composio", "srv-two"]);
});

it("lists the Micos on the app's page and changes their access through the existing assignments", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  api.mcp.assignments.all.mockResolvedValue([{ id: "a", botId: "bot-1", serverId: "srv-composio", allowAllTools: true, allowedTools: [] }]);
  await mount({ activeBotId: "bot-2" });
  await openComposioPage();
  await vi.waitFor(() => expect(byId("mico-access-switch-bot-1-srv-composio")!.getAttribute("aria-checked")).toBe("true"));
  // The active Mico comes first, and nothing was granted just by connecting.
  expect([...host.querySelectorAll('[data-testid^="mico-access-bot"]')].map(row => row.textContent)).toEqual(["Bruno", "Ada"]);
  expect(byId("mico-access-switch-bot-2-srv-composio")!.getAttribute("aria-checked")).toBe("false");
  await act(async () => byId("mico-access-switch-bot-2-srv-composio")!.click());
  expect(api.mcp.assignments.approve).toHaveBeenCalledWith({ botId: "bot-2", serverId: "srv-composio" });
  // Revocation targets only this connector.
  api.mcp.assignments.list.mockResolvedValue([
    { id: "a", botId: "bot-1", serverId: "srv-composio", allowAllTools: true, allowedTools: [] },
    { id: "b", botId: "bot-1", serverId: "srv-other", allowAllTools: false, allowedTools: ["one"] },
  ]);
  await act(async () => byId("mico-access-switch-bot-1-srv-composio")!.click());
  expect(api.mcp.assignments.list).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(api.mcp.assignments.setAccess).toHaveBeenCalledWith({ botId: "bot-1", serverId: "srv-composio", shared: false, allow: false, expected: expect.any(Object) });
});

it("restores only the excluded account and leaves partial tools and other Micos alone", async () => {
  api.mcp.servers.list.mockResolvedValue([{ ...connectedComposio, allMicos: true }, { ...secondComposio, allMicos: true }]);
  const excluded = { botId: "bot-1", serverId: "srv-composio", allowAllTools: false, allowedTools: [] };
  const limited = { botId: "bot-1", serverId: "srv-two", allowAllTools: false, allowedTools: ["read"] };
  api.mcp.assignments.all.mockResolvedValue([excluded, limited]);
  api.mcp.assignments.list.mockResolvedValue([excluded, limited]);
  api.mcp.assignments.setAccess.mockResolvedValue([limited]);
  await mount();
  await openComposioPage();
  const personal = () => byId("mico-access-switch-bot-1-srv-composio")!;
  await vi.waitFor(() => expect(personal()?.getAttribute("aria-checked")).toBe("false"));
  expect(byId("mico-access-switch-bot-2-srv-composio")!.getAttribute("aria-checked")).toBe("true");
  expect(byId("mico-access-switch-bot-1-srv-two")!.getAttribute("aria-label")).toContain("Selected tools only");
  await act(async () => personal().click());
  expect(api.mcp.assignments.list).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(api.mcp.assignments.setAccess).toHaveBeenCalledTimes(1);
  expect(api.mcp.assignments.setAccess).toHaveBeenCalledWith({
    botId: "bot-1", serverId: "srv-composio", shared: true, allow: true, expected: expect.any(Object),
  });
  expect(api.mcp.assignments.approve).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(personal().getAttribute("aria-checked")).toBe("true"));
  expect(byId("mico-access-all-srv-composio")!.getAttribute("aria-checked")).toBe("true");
  expect(byId("mico-access-switch-bot-1-srv-two")!.getAttribute("aria-label")).toContain("Selected tools only");
});

it("does not fall back to cached assignments if the fresh read fails", async () => {
  api.mcp.servers.list.mockResolvedValue([{ ...connectedComposio, allMicos: true }]);
  api.mcp.assignments.list.mockRejectedValue(new Error("offline"));
  await mount();
  await openComposioPage();
  const personal = () => byId("mico-access-switch-bot-1-srv-composio")!;
  await vi.waitFor(() => expect(personal()?.getAttribute("aria-checked")).toBe("true"));
  await act(async () => personal().click());
  await vi.waitFor(() => expect(byId("builtin-mico-access")!.querySelector('[role="alert"]')).toBeTruthy());
  expect(personal().getAttribute("aria-checked")).toBe("true");
  expect(api.mcp.assignments.setAccess).not.toHaveBeenCalled();
  expect(api.mcp.assignments.approve).not.toHaveBeenCalled();
});

it("shows an access error and leaves the switch as it was when saving fails", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  api.mcp.assignments.approve.mockRejectedValue(new Error("Could not update agent access"));
  await mount();
  await openComposioPage();
  await vi.waitFor(() => expect(byId("mico-access-switch-bot-1-srv-composio")).toBeTruthy());
  await act(async () => byId("mico-access-switch-bot-1-srv-composio")!.click());
  await vi.waitFor(() => expect(byId("builtin-mico-access")!.querySelector('[role="alert"]')).toBeTruthy());
  expect(byId("mico-access-switch-bot-1-srv-composio")!.getAttribute("aria-checked")).toBe("false");
});

const gmail = { connectorId: "composio", slug: "gmail", name: "Gmail", logo: null, connected: false, noAuth: false };
it("starts one managed authorization and ignores an answer after leaving Integrations", async () => {
  api.connections.catalog.mockResolvedValue([gmail]);
  api.connections.accounts.mockReset().mockResolvedValue([]);
  api.connections.tools.mockReset().mockResolvedValue([]);
  let finish!: (result: { connectionId: string; authorizationUrl: string | null }) => void;
  api.connections.begin.mockReset().mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  api.connections.complete.mockReset();
  await mount({ initialIntegration: gmail.slug });
  await vi.waitFor(() => expect(byId("connection-detail-connect")).toBeTruthy());
  const connect = byId("connection-detail-connect")!;
  act(() => {
    connect.click();
    connect.click();
  });
  expect(api.connections.begin).toHaveBeenCalledTimes(1);
  expect(connect.disabled).toBe(true);
  const signal = api.connections.begin.mock.calls[0]?.[1].signal as AbortSignal;
  expect(signal.aborted).toBe(false);
  act(() => root!.unmount());
  root = undefined;
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ connectionId: "offline", authorizationUrl: null }));
  expect(api.connections.complete).not.toHaveBeenCalled();
});

const managedAccount = (id: string, status: "connected" | "pending" = "connected") => ({
  id,
  status,
  provider: gmail.slug,
  connectorId: gmail.connectorId,
  displayName: id,
  identity: { label: id },
  capabilities: [],
  createdAt: "2026-01-01T00:00:00Z",
});

async function showAccounts(rows: ReturnType<typeof managedAccount>[]) {
  api.connections.catalog.mockResolvedValue([gmail]);
  api.connections.accounts.mockReset().mockResolvedValue(rows);
  api.connections.tools.mockReset().mockResolvedValue([]);
  api.connections.revoke.mockReset().mockResolvedValue({ ok: true });
  const client = await mount({ initialIntegration: gmail.slug });
  await vi.waitFor(() => expect(byId("connection-status")?.textContent).toBe("Connected"));
  return client;
}

const action = (text: string) =>
  [...host.querySelectorAll("button")].find((button) => button.textContent === text)!;

it("does not revoke every managed account on a repeated activation before confirmation", async () => {
  await showAccounts([managedAccount("Home"), managedAccount("Work")]);
  const all = action("Disconnect all");
  await act(async () => {
    all.click();
    all.click();
  });
  expect(document.activeElement).toBe(action("Cancel"));
  await act(async () => {
    action("Cancel").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(action("Confirm disconnect")).toBeUndefined();
  expect(document.activeElement).toBe(all);
  await act(async () => all.click());
  await act(async () => action("Cancel").click());
  expect(document.activeElement).toBe(all);
  expect(api.connections.revoke).not.toHaveBeenCalled();
});

it("guards a managed account against two rapid disconnect clicks", async () => {
  await showAccounts([managedAccount("Home"), managedAccount("Work")]);
  const one = action("Disconnect");
  await act(async () => {
    one.click();
    one.click();
  });
  expect(byId("connection-disconnect-confirmation")?.textContent).toContain("Home");
  expect(document.activeElement).toBe(action("Cancel"));
  await act(async () => action("Cancel").click());
  expect(document.activeElement).toBe(one);
  expect(api.connections.revoke).not.toHaveBeenCalled();
});

it("requests only the reviewed accounts once, including an outstanding connection", async () => {
  await showAccounts([managedAccount("Home"), managedAccount("Pending", "pending")]);
  const group = byId("connection-disconnect-all")!;
  expect(group.textContent).toContain("Connected accounts (1)");
  await act(async () => action("Disconnect all").click());
  const confirm = action("Confirm disconnect");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  expect(api.connections.revoke.mock.calls).toEqual([
    [{ connectionId: "Home" }],
    [{ connectionId: "Pending" }],
  ]);
  await vi.waitFor(() => expect(byId("connection-detail")).toBeNull());
});

it("requires a new decision after changing accounts, leaving the detail or refreshing an identity", async () => {
  const home = managedAccount("Home");
  const work = managedAccount("Work");
  const client = await showAccounts([home, work]);
  const key = spaceQueries(null, "space-1").connections.accounts.queryKey({
    input: { connectorId: gmail.connectorId, provider: gmail.slug },
  });
  const confirmation = () => byId("connection-disconnect-confirmation");
  await act(async () => action("Disconnect all").click());
  expect(confirmation()).toBeTruthy();
  await act(async () => {
    client.setQueryData(key, [home, managedAccount("Work", "pending")]);
  });
  await vi.waitFor(() => expect(confirmation()).toBeNull());
  await act(async () => {
    client.setQueryData(key, [home, work]);
  });
  await vi.waitFor(() => expect(byId("pending-connections")).toBeNull());
  expect(confirmation()).toBeNull();
  await act(async () => action("Disconnect").click());
  const stale = action("Confirm disconnect");
  await act(async () => {
    client.setQueryData(key, [{ ...home, identity: { label: "Different" } }, work]);
    stale.click();
  });
  await vi.waitFor(() => expect(confirmation()).toBeNull());
  await act(async () => action("Disconnect all").click());
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click(),
  );
  await act(async () => tile("Gmail").querySelector("button")!.click());
  await vi.waitFor(() => expect(byId("connection-accounts")).toBeTruthy());
  expect(confirmation()).toBeNull();
  expect(api.connections.revoke).not.toHaveBeenCalled();
});

it("pins every reviewed grant and removes only successful ones from the next precondition", async () => {
  const home = { ...managedAccount("Home"), revokeRevision: "a".repeat(64) };
  const work = { ...managedAccount("Work"), revokeRevision: "b".repeat(64) };
  const client = await showAccounts([home, work]);
  await act(async () => action("Disconnect all").click());
  const stale = action("Confirm disconnect");
  const replacement = { ...work, revokeRevision: "c".repeat(64) };
  await act(async () => {
    client.setQueryData(spaceQueries(null, "space-1").connections.accounts.queryKey({
      input: { connectorId: gmail.connectorId, provider: gmail.slug },
    }), [home, replacement]);
    stale.click();
  });
  expect(api.connections.revoke).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(byId("connection-disconnect-confirmation")).toBeNull());
  await act(async () => action("Disconnect all").click());
  await act(async () => action("Confirm disconnect").click());
  expect(api.connections.revoke.mock.calls).toEqual([
    [{ connectionId: home.id, expectedRevisions: [home.revokeRevision, replacement.revokeRevision] }],
    [{ connectionId: work.id, expectedRevisions: [replacement.revokeRevision] }],
  ]);
});

it("shows only the remaining account after a partial disconnection and allows a retry", async () => {
  const work = managedAccount("Work");
  await showAccounts([managedAccount("Home"), work]);
  await act(async () => action("Disconnect all").click());
  let release!: () => void;
  api.connections.accounts.mockReturnValueOnce(new Promise((resolve) => {
    release = () => resolve([work]);
  }));
  api.connections.revoke
    .mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce(new Error("Try again"));
  await act(async () => action("Confirm disconnect").click());
  await vi.waitFor(() => expect(api.connections.accounts).toHaveBeenCalledTimes(2));
  expect(action("Disconnect").disabled).toBe(true);
  expect(byId("connection-disconnect-all")!.querySelector("button")!.disabled).toBe(true);
  await act(async () => release());
  await vi.waitFor(() => expect(byId("connection-disconnect-all")).toBeNull());
  expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(byId("connection-accounts")!.textContent).toContain("Work");
  expect(byId("connection-accounts")!.textContent).not.toContain("Home");
  await act(async () => action("Disconnect").click());
  api.connections.accounts.mockResolvedValue([]);
  await act(async () => action("Confirm disconnect").click());
  expect(api.connections.revoke.mock.calls.map(([data]) => data.connectionId)).toEqual([
    "Home",
    "Work",
    "Work",
  ]);
  await vi.waitFor(() => expect(byId("connection-detail-connect")).toBeTruthy());
});

it("cancels a pending authorization once without a second prompt", async () => {
  await showAccounts([managedAccount("Home"), managedAccount("Waiting", "pending")]);
  const disclosure = byId("pending-connections")!;
  await act(async () => disclosure.querySelector("button")!.click());
  api.connections.accounts.mockResolvedValue([managedAccount("Home")]);
  const cancel = action("Cancel");
  await act(async () => {
    cancel.click();
    cancel.click();
  });
  expect(api.connections.revoke).toHaveBeenCalledExactlyOnceWith({ connectionId: "Waiting" });
  expect(byId("connection-disconnect-confirmation")).toBeNull();
  await vi.waitFor(() => expect(byId("pending-connections")).toBeNull());
});

it("cancels the active browser sign-in once and ignores a late completion", async () => {
  const home = { ...managedAccount("Home"), revokeRevision: "a".repeat(64) };
  const waiting = { ...managedAccount("Work", "pending"), revokeRevision: "b".repeat(64) };
  await showAccounts([home]);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    let finish!: () => void;
    let removed!: () => void;
    api.connections.revoke.mockReturnValueOnce(new Promise((resolve) => {
      removed = () => resolve({ ok: true });
    }));
    api.connections.begin.mockReset().mockResolvedValue({
      connectionId: waiting.id, authorizationUrl: "https://auth.example.test/", pending: waiting,
    });
    api.connections.complete.mockReset().mockReturnValue(new Promise((resolve) => {
      finish = () => resolve({ ...waiting, status: "connected" });
    }));
    await act(async () => action("Add another").click());
    await vi.waitFor(() => expect(byId("pending-connections")).toBeTruthy());
    const signal = api.connections.complete.mock.calls[0]![1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(action("Disconnect").disabled).toBe(true);
    await act(async () => byId("pending-connections")!.querySelector("button")!.click());
    const cancel = action("Cancel");
    expect(cancel.disabled).toBe(false);
    api.connections.accounts.mockResolvedValue([home]);
    await act(async () => {
      cancel.click();
      cancel.click();
    });
    expect(signal.aborted).toBe(true);
    expect(api.connections.revoke).toHaveBeenCalledExactlyOnceWith({
      connectionId: waiting.id, expectedRevisions: [home.revokeRevision, waiting.revokeRevision],
    });
    await act(async () => finish());
    expect(action("Add another").disabled).toBe(true);
    await act(async () => removed());
    await vi.waitFor(() => expect(action("Add another").disabled).toBe(false));
    expect(byId("connection-disconnect-confirmation")).toBeNull();
    expect(byId("pending-connections")).toBeNull();
    expect(byId("connection-accounts")!.textContent).not.toContain(waiting.id);
    expect(api.connections.complete).toHaveBeenCalledOnce();
  } finally {
    open.mockRestore();
  }
});

it("keeps a verified account during a stale refresh and adds another only by explicit choice", async () => {
  const input = { connectorId: gmail.connectorId, provider: gmail.slug };
  const first = {
    ...input,
    id: "primary",
    displayName: gmail.name,
    status: "connected",
    capabilities: [],
    createdAt: "2026-01-01T00:00:00Z",
  };
  const second = { ...first, id: "work", displayName: "Gmail 2" };
  const identified = { ...first, identity: { label: "Personal" } };
  const key = spaceQueries(null, "space-1").connections.accounts.queryKey({ input });
  let release!: () => void;
  api.connections.catalog.mockResolvedValue([gmail]);
  api.connections.tools.mockReset().mockResolvedValue([]);
  api.connections.accounts
    .mockReset()
    .mockResolvedValueOnce([])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    )
    .mockResolvedValueOnce([identified, { ...second, status: "pending" }])
    .mockResolvedValue([identified]);
  api.connections.begin
    .mockReset()
    .mockResolvedValueOnce({ connectionId: first.id, authorizationUrl: null })
    .mockResolvedValueOnce({ connectionId: second.id, authorizationUrl: null });
  api.connections.complete.mockReset().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const client = await mount({ initialIntegration: gmail.slug });
  await vi.waitFor(() => expect(byId("connection-detail-connect")).toBeTruthy());

  await act(async () => byId("connection-detail-connect")!.click());
  expect(api.connections.accounts).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(key)).toEqual([first]);
  expect(byId("connection-detail-connect")).toBeNull();
  await act(async () => release());
  await vi.waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
  expect(client.getQueryData(key)).toEqual([first]);
  expect(byId("connection-status")!.textContent).toBe("Connected");
  expect(api.connections.begin).toHaveBeenCalledOnce();
  expect(
    client.getQueryData(spaceQueries(null, "space-2").connections.accounts.queryKey({ input })),
  ).toBeUndefined();
  expect(
    client.getQueryData(spaceQueries("other", "space-1").connections.accounts.queryKey({ input })),
  ).toBeUndefined();

  api.connections.list.mockResolvedValue([first]);
  const add = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Add another",
  )!;
  await act(async () => add.click());
  expect(api.connections.begin).toHaveBeenNthCalledWith(
    2,
    { ...input, displayName: "Gmail 2" },
    expect.anything(),
  );
  await vi.waitFor(() => expect(client.getQueryData(key)).toEqual([identified, second]));
  await vi.waitFor(() =>
    expect(byId("connection-accounts")!.querySelectorAll("fieldset")).toHaveLength(2),
  );
  expect(byId("pending-connections")).toBeNull();

  api.connections.revoke.mockReset().mockResolvedValue({ ok: true });
  const disconnect = [...byId("connection-accounts")!.querySelectorAll("button")].filter(
    (button) => button.textContent === "Disconnect",
  )[1]!;
  await act(async () => disconnect.click());
  expect(api.connections.revoke).not.toHaveBeenCalled();
  const confirm = action("Confirm disconnect");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  expect(api.connections.revoke).toHaveBeenCalledExactlyOnceWith({ connectionId: second.id });
  await vi.waitFor(() => expect(client.getQueryData(key)).toEqual([identified]));
});

it("opens a page for a managed app that is not connected yet, with a Connect action and its information", async () => {
  api.connections.catalog.mockResolvedValue([gmail]);
  api.connections.accounts.mockReset().mockResolvedValue([]);
  api.connections.tools.mockReset().mockResolvedValue([]);
  await mount();
  await vi.waitFor(() => expect(tile("Gmail")).toBeTruthy());
  const open = [...tile("Gmail").querySelectorAll("button")].find(button => button.textContent?.includes("Gmail"))!;
  await act(async () => open.click());
  await vi.waitFor(() => expect(byId("connection-detail")).toBeTruthy());
  expect(host.querySelector("h1")!.textContent).toBe("Gmail");
  expect(byId("connection-status")!.textContent).toBe("Not connected");
  expect(byId("connection-information")!.textContent).toContain("Category");
  expect(host.textContent).toContain("No connected accounts");
  expect(host.textContent).not.toContain("Disconnect all");
  expect(host.textContent).not.toContain("Add another");
  expect(byId("connection-detail-connect")).toBeTruthy();
});

it("opens the app named by a link from the public guides once, and ignores an unknown one", async () => {
  const opened = vi.fn();
  await mount({ initialIntegration: "postiz", onInitialIntegrationOpened: opened });
  await vi.waitFor(() => expect(byId("builtin-detail")).toBeTruthy());
  expect(host.querySelector("h1")!.textContent).toBe("Postiz");
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => (host.querySelector('button[aria-label="Back"]') as HTMLButtonElement).click());
  expect(byId("builtin-detail")).toBeNull();
  expect(opened).toHaveBeenCalledTimes(1);
  act(() => root!.unmount()); host.remove();
  const unknown = vi.fn();
  await mount({ initialIntegration: "not-an-app", onInitialIntegrationOpened: unknown });
  await vi.waitFor(() => expect(unknown).toHaveBeenCalledTimes(1));
  expect(byId("builtin-detail")).toBeNull();
  expect(byId("connection-detail")).toBeNull();
});

async function search(text: string) {
  const input = host.querySelector(".rk-market-search input") as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setValue.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("keeps the connector initial while offline and hides it when the logo loads", async () => {
  await mount();
  const row = tile("Linear");
  const image = row.querySelector("img")!;
  const icon = image.parentElement!;
  expect(icon.getAttribute("aria-hidden")).toBe("true");
  expect(icon.textContent).toBe("L");
  await act(async () => {
    image.dispatchEvent(new Event("error"));
  });
  expect(icon.textContent).toBe("L");
  await act(async () => {
    image.dispatchEvent(new Event("load"));
  });
  expect(icon.textContent).toBe("");
  await act(async () => {
    image.dispatchEvent(new Event("error"));
  });
  expect(icon.textContent).toBe("L");
});

it("keeps X mounted after unrelated matches and first for direct X searches", async () => {
  await mount();
  const x = byId("x-replies")!;
  const before = (first: Element, next: Element) =>
    Boolean(first.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(before(x, tile("Linear"))).toBe(true);
  for (const query of ["linear", "issue tracking", "postiz", "box"]) {
    await search(query);
    expect(byId("x-replies")).toBe(x);
    const results = host.querySelector(".rk-market-rows, .rk-market-empty")!;
    expect(before(results, x)).toBe(true);
  }
  for (const query of ["X", "twitter", " x.com ", "@mycellios", ""]) {
    await search(query);
    expect(byId("x-replies")).toBe(x);
    expect(host.textContent).not.toContain("No apps match your search.");
    const results = host.querySelector(".rk-market-rows, .rk-market-empty");
    if (results) expect(before(x, results)).toBe(true);
  }
});

it("finds one Composio hint when searching an app it reaches and opens the sign-in dialog", async () => {
  await mount();
  await search("gmail");
  expect(host.textContent).not.toContain("No apps match your search.");
  expect(tile("Composio")).toBeUndefined();
  expect(byId("composio-search-hint")!.textContent).toContain("To use Gmail, connect your Composio account");
  expect(byId("composio-apps")).toBeNull();
  await act(async () => byId("composio-search-connect")!.click());
  const dialog = document.body.querySelector('[data-testid="builtin-connect-body"]')!;
  expect(dialog.querySelector('[data-testid="builtin-sign-in"]')).toBeTruthy();
});

it("shows no Composio hint for an unrelated search, and lists the matching app to ask a Mico once Composio is connected", async () => {
  await mount();
  await search("zzzz");
  expect(byId("composio-search-hint")).toBeNull();
  await vi.waitFor(() => expect(host.textContent).toContain("No apps match your search."));
  await act(async () => root!.unmount()); root = undefined; host.remove();
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  const onStartChat = vi.fn();
  await mount({ onStartChat });
  await vi.waitFor(() => expect(tile("Composio").textContent).toContain("Added"));
  await search("gmail");
  expect(byId("composio-search-connect")).toBeNull();
  await vi.waitFor(() => expect(host.querySelector('[data-testid="composio-app-row"]')).toBeTruthy());
  const row = host.querySelector('[data-testid="composio-app-row"]')!;
  expect(row.textContent).toContain("Gmail");
  await act(async () => (row.querySelector("button") as HTMLButtonElement).click());
  expect(onStartChat).toHaveBeenCalledWith("Connect Gmail through my Composio account.");
});

it("lists the apps that work through Composio, asking a Mico once it is connected and opening the connect dialog before", async () => {
  await mount({ onStartChat: vi.fn() });
  const section = byId("composio-apps")!;
  expect(section.textContent).toContain("Google Sheets");
  expect(section.textContent).toContain("Connect Composio first");
  await act(async () => ([...section.querySelectorAll("button")].find(b => b.textContent === "Google Sheets") as HTMLButtonElement).click());
  const dialog = document.body.querySelector('[data-testid="builtin-connect-body"]')!;
  expect(dialog.querySelector('[data-testid="builtin-sign-in"]')).toBeTruthy();
  expect(dialog.querySelector('[data-testid="builtin-key-disclosure"]')).toBeTruthy();
});

it("asks a Mico to connect the picked app when Composio is already connected", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  const onStartChat = vi.fn();
  await mount({ onStartChat });
  await vi.waitFor(() => expect(tile("Composio").textContent).toContain("Added"));
  const section = byId("composio-apps")!;
  expect(section.textContent).toContain("Click one and a Mico will send you a link");
  await act(async () => ([...section.querySelectorAll("button")].find(b => b.textContent === "Google Sheets") as HTMLButtonElement).click());
  expect(onStartChat).toHaveBeenCalledWith("Connect Google Sheets through my Composio account.");
});

it("browses every Composio app and finds Google Sheets even by 'gsheet', asking a Mico once Composio is connected", async () => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  const onStartChat = vi.fn();
  await mount({ onStartChat });
  await vi.waitFor(() => expect(byId("composio-browse-all")).toBeTruthy());
  expect(byId("composio-browse-all")!.textContent).toMatch(/See all \d{4} apps/);
  await act(async () => byId("composio-browse-all")!.click());
  expect(host.querySelectorAll('[data-testid="composio-app-row"]').length).toBe(40);
  await act(async () => byId("composio-show-more")!.click());
  expect(host.querySelectorAll('[data-testid="composio-app-row"]').length).toBe(80);
  await search("gsheet");
  const rows = [...host.querySelectorAll('[data-testid="composio-app-row"]')];
  expect(rows[0]!.textContent).toContain("Google Sheets");
  await act(async () => (rows[0]!.querySelector("button") as HTMLButtonElement).click());
  expect(onStartChat).toHaveBeenCalledWith("Connect Google Sheets through my Composio account.");
});

it.each([
  ["discover-mail", "Gmail"],
  ["discover-calendar", "Google Calendar"],
])("opens %s without starting a connection", async (initialIntegration, first) => {
  api.mcp.servers.list.mockResolvedValue([connectedComposio]);
  const onStartChat = vi.fn(),
    onInitialIntegrationOpened = vi.fn();
  await mount({ initialIntegration, onInitialIntegrationOpened, onStartChat });
  await vi.waitFor(() => expect(byId("composio-app-row")?.textContent).toContain(first));
  expect(onInitialIntegrationOpened).toHaveBeenCalledOnce();
  expect(onStartChat).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("No apps match your search.");
  expect(byId("connection-tile-composio-connect")).toBeNull();
  expect(host.textContent).not.toContain("Procore");
  const outlook = [...host.querySelectorAll('[data-testid="composio-app-row"]')].find((row) =>
    row.textContent?.includes("Outlook"),
  );
  await act(async () => outlook!.querySelector("button")!.click());
  expect(onStartChat).toHaveBeenCalledWith("Connect Outlook through my Composio account.");
});
