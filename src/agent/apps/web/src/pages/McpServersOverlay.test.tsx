// @vitest-environment jsdom
import type { McpServer } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { SpaceRpcProvider } from "../lib/space-rpc";
import { McpServersOverlay } from "./McpServersOverlay";

const mocks = vi.hoisted(() => ({ list: vi.fn(), test: vi.fn(), update: vi.fn(), share: vi.fn() }));
const access = vi.hoisted(() => ({
  all: vi.fn(),
  list: vi.fn(),
  setAccess: vi.fn(),
  approve: vi.fn(),
  bots: vi.fn(),
}));
const boundTest = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  mcp: {
    servers: mocks,
    assignments: { all: access.all, list: access.list, setAccess: access.setAccess, approve: access.approve },
  },
  bots: { list: access.bots },
}));
vi.mock("../lib/rpc", () => ({
  rpc: api,
  rpcForSpace: (spaceId: string) => spaceId === "edited-space"
    ? { ...api, mcp: { ...api.mcp, servers: { ...mocks, test: boundTest } } }
    : api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../lib/mcp-connect", () => ({
  MCP_OAUTH_CHANNEL: "test",
  mcpOAuthRedirectUri: () => "",
  connectMcpOauth: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => ({
  Plural: () => null,
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, i) => text + (i ? String(values[i - 1]) : "") + part, ""),
  }),
}));
vi.mock("@mycellios/ui-web", async () => {
  const { createElement } = await import("react");
  const container = ({ children }: { children: ReactNode }) => createElement("div", null, children);
  return Object.fromEntries([
    ...[
      "Badge",
      "Card",
      "CardContent",
      "CardHeader",
      "CardTitle",
      "Dialog",
      "DialogClose",
      "DialogContent",
      "DialogHeader",
      "DialogTitle",
      "Field",
      "FieldError",
      "FieldGroup",
      "FieldLabel",
      "FieldTitle",
      "Tabs",
      "TabsList",
      "TabsTrigger",
      "Toggle",
    ].map((name) => [name, container]),
    [
      "Button",
      ({
        children,
        onClick,
        disabled,
        "aria-pressed": pressed,
      }: {
        children: ReactNode;
        onClick: () => void;
        disabled: boolean;
        "aria-pressed"?: boolean;
      }) => createElement("button", { onClick, disabled, "aria-pressed": pressed }, children),
    ],
    [
      "Switch",
      ({
        checked,
        onCheckedChange,
        disabled,
        "aria-label": label,
      }: {
        checked: boolean;
        onCheckedChange: (next: boolean) => void;
        disabled?: boolean;
        "aria-label"?: string;
      }) =>
        createElement("button", {
          role: "switch",
          "aria-checked": checked,
          "aria-label": label,
          disabled,
          onClick: () => onCheckedChange(!checked),
        }),
    ],
    ["Input", () => null],
    ["Textarea", () => null],
    ["toast", { success: vi.fn(), error: vi.fn() }],
  ]);
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  access.all.mockReset().mockResolvedValue([]);
  access.list.mockReset().mockResolvedValue([]);
  access.setAccess.mockReset().mockResolvedValue([]);
  access.approve.mockReset().mockImplementation(async (input: { botId: string; serverId: string }) =>
    ({ ...input, allowAllTools: true, allowedTools: [] }));
  mocks.share.mockReset();
  access.bots.mockReset().mockResolvedValue([]);
});

function overlay(editServerId?: string) {
  return (
    <QueryClientProvider client={client}>
      <McpServersOverlay editServerId={editServerId} onClose={() => {}} />
    </QueryClientProvider>
  );
}

function server(id: string, status = "unknown") {
  return {
    id,
    name: id,
    transport: "stdio",
    oauthStatus: "none",
    health: { status },
    enabled: true,
  } as McpServer;
}

it("runs embedded MCP actions in the edited space", async () => {
  const endpoint = server("edited-space-server");
  mocks.list.mockResolvedValue([endpoint]);
  mocks.test.mockClear();
  boundTest.mockResolvedValue(endpoint);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId="edited-space">
          <McpServersOverlay embedded onClose={() => {}} />
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ));
    await vi.waitFor(() => expect(host.textContent).toContain("Test connection"));
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.includes("Test connection"),
    );
    await act(async () => button?.click());
    expect(boundTest).toHaveBeenCalledWith({ id: endpoint.id });
    expect(mocks.test).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps each concurrent connection test busy until its own request finishes", async () => {
  const servers = ["one", "two"].map(
    (id) =>
      ({
        id,
        name: id,
        transport: "stdio",
        oauthStatus: "none",
        health: { status: "unknown" },
        enabled: true,
      }) as McpServer,
  );
  mocks.list.mockResolvedValue(servers);
  const finish = new Map<string, (server: McpServer) => void>();
  mocks.test.mockImplementation(
    ({ id }: { id: string }) => new Promise((resolve) => finish.set(id, resolve)),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Test connection"));
    const buttons = Array.from(host.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes("Test connection"),
    );
    expect(buttons).toHaveLength(2);
    await act(async () => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(buttons.every((button) => button.disabled)).toBe(true);
    await act(async () => finish.get("two")?.(servers[1] as McpServer));
    expect(buttons[0]?.disabled).toBe(true);
    expect(buttons[1]?.disabled).toBe(false);
    await act(async () => finish.get("one")?.(servers[0] as McpServer));
    expect(buttons.every((button) => !button.disabled)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  [403, 2],
  [404, 2],
  [503, 5],
])("after a %i install poll, list requests total %i", async (status, requests) => {
  vi.useFakeTimers();
  const installing = {
    id: "one",
    name: "one",
    transport: "stdio",
    oauthStatus: "none",
    health: { status: "installing" },
    enabled: true,
  } as McpServer;
  mocks.list
    .mockReset()
    .mockResolvedValueOnce([installing])
    .mockRejectedValueOnce(Object.assign(new Error("Refused"), { status }))
    .mockResolvedValue([installing]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.list).toHaveBeenCalledTimes(requests);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("opens a server's form and saves it in place, sending blank values to keep what is stored", async () => {
  const server = {
    id: "srv_1",
    slug: "docs",
    name: "docs",
    description: "",
    transport: "streamable_http",
    endpoint: "https://mcp.example.test/mcp",
    command: null,
    args: [],
    envKeys: [],
    fileKeys: [],
    headerKeys: ["Authorization", "X-Team"],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_1")));
    const save = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Save",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledWith({
      id: "srv_1",
      config: expect.objectContaining({
        slug: "docs",
        transport: "streamable_http",
        endpoint: "https://mcp.example.test/mcp",
        headers: { Authorization: "", "X-Team": "" },
      }),
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a stdio server's arguments intact when they were not edited", async () => {
  const server = {
    id: "srv_2",
    slug: "files",
    name: "files",
    description: "",
    transport: "stdio",
    endpoint: null,
    command: "npx",
    args: ["-y", "files-server", "/Users/me/My Documents"],
    envKeys: [],
    fileKeys: [],
    headerKeys: [],
    oauthStatus: "none",
    oauthClientId: null,
    hasSecret: false,
    health: { status: "unknown" },
    enabled: true,
  } as unknown as McpServer;
  mocks.list.mockReset().mockResolvedValue([server]);
  mocks.update.mockReset().mockResolvedValue(server);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay("srv_2")));
    const save = await vi.waitFor(() => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (item) => item.textContent === "Save",
      );
      expect(button).toBeDefined();
      return button;
    });
    await act(async () => save?.click());
    expect(mocks.update).toHaveBeenCalledWith({
      id: "srv_2",
      config: expect.objectContaining({ args: ["-y", "files-server", "/Users/me/My Documents"] }),
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("reopens with cached servers and refreshes them in the background", async () => {
  mocks.list.mockReset().mockResolvedValue([server("cached")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await vi.waitFor(() => expect(host.textContent).toContain("cached"));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  let finish: (servers: McpServer[]) => void = () => undefined;
  mocks.list.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    // Painted from the cache while the refresh is still out.
    expect(host.textContent).toContain("cached");
    expect(mocks.list).toHaveBeenCalledTimes(2);
    await act(async () => finish([server("cached"), server("added")]));
    await vi.waitFor(() => expect(host.textContent).toContain("added"));
  } finally {
    await act(async () => second.unmount());
  }
});

it("keeps a test result when an older list read lands after it", async () => {
  mocks.list.mockReset().mockResolvedValue([server("one")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  let finishRead: (servers: McpServer[]) => void = () => undefined;
  mocks.list.mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)));
  mocks.test.mockReset().mockResolvedValue(server("one", "ok"));
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    const testButton = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Test connection"),
    );
    await act(async () => testButton?.click());
    // The read started before the test and must not bring back its older health.
    await act(async () => finishRead([server("one")]));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const cached = client
      .getQueryCache()
      .findAll({ predicate: (query) => JSON.stringify(query.queryKey).includes('"servers"') })
      .map((query) => query.state.data as McpServer[] | undefined);
    expect(cached[0]?.[0]?.health.status).toBe("ok");
  } finally {
    await act(async () => second.unmount());
  }
});

it.each([
  ["still loading", () => new Promise(() => undefined)],
  ["failed", () => Promise.reject(new Error("offline"))],
])("keeps agent access unchangeable while assignments are %s", async (state, read) => {
  mocks.list.mockReset().mockResolvedValue([server("docs")]);
  access.bots.mockResolvedValue([{ id: "bot_1", name: "Ada" }]);
  access.all.mockImplementation(read);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const agentButtons = () =>
      Array.from(host.querySelectorAll("button")).filter((button) => button.textContent === "Ada");
    // Only the server's card: the add form shares with every Mico until the person limits it.
    await vi.waitFor(() => expect(agentButtons()).toHaveLength(1));
    for (const button of agentButtons()) {
      expect(button.disabled).toBe(true);
      await act(async () => button.click());
    }
    expect(access.setAccess).not.toHaveBeenCalled();
    expect(access.approve).not.toHaveBeenCalled();
    if (state === "failed") {
      await vi.waitFor(() => expect(host.textContent).toContain("Could not load MCP servers"));
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it("grants a private server without rewriting the Mico's other assignments", async () => {
  mocks.list.mockReset().mockResolvedValue([server("docs")]);
  access.bots.mockResolvedValue([{ id: "bot_1", name: "Ada" }]);
  access.all.mockResolvedValue([
    { botId: "bot_1", serverId: "other", allowAllTools: true, allowedTools: [] },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const cardButton = () =>
      Array.from(host.querySelectorAll("button")).filter(
        (button) => button.textContent === "Ada",
      )[0];
    await vi.waitFor(() => expect(cardButton()?.disabled).toBe(false));
    await act(async () => cardButton()!.click());
    expect(access.list).toHaveBeenCalledWith({ botId: "bot_1" });
    expect(access.approve).toHaveBeenCalledWith({ botId: "bot_1", serverId: "docs" });
    expect(access.setAccess).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("says when reopening could not refresh, while still showing the cached servers", async () => {
  mocks.list.mockReset().mockResolvedValue([server("cached")]);
  const host = document.createElement("div");
  const first = createRoot(host);
  await act(async () => first.render(overlay()));
  await vi.waitFor(() => expect(host.textContent).toContain("cached"));
  await act(async () => first.unmount());
  await client.invalidateQueries();

  mocks.list.mockRejectedValue(new Error("offline"));
  const second = createRoot(host);
  try {
    await act(async () => second.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Could not load MCP servers"));
    expect(host.textContent).toContain("cached");
  } finally {
    await act(async () => second.unmount());
  }
});

const sharedServer = (allMicos: boolean) =>
  ({ ...server("srv_shared"), name: "Posts", allMicos }) as McpServer;

const micoButton = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(button => button.textContent?.startsWith(name));

it("excludes and restores one Mico on a shared server while preserving fresh grants and restrictions", async () => {
  mocks.list.mockReset().mockResolvedValue([sharedServer(true)]);
  access.bots.mockResolvedValue([{ id: "a", name: "Agenda" }, { id: "b", name: "Notes" }]);
  const other = { serverId: "other", allowAllTools: false, allowedTools: ["read"] };
  const denied = { serverId: "srv_shared", allowAllTools: false, allowedTools: [] };
  // The second connector was granted after the page opened.
  access.list.mockResolvedValueOnce([{ ...other, botId: "a" }])
    .mockResolvedValueOnce([{ ...other, botId: "a" }, { ...denied, botId: "a" }]);
  access.setAccess.mockResolvedValueOnce([{ ...other, botId: "a" }, { ...denied, botId: "a" }])
    .mockResolvedValueOnce([{ ...other, botId: "a" }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const agenda = () => micoButton(host, "Agenda")!;
    const notes = () => micoButton(host, "Notes")!;
    const shared = () => host.querySelector('[aria-label="All Micos by default · Posts"]')!;
    await vi.waitFor(() => expect(agenda()?.disabled).toBe(false));
    expect(agenda().getAttribute("aria-pressed")).toBe("true");
    expect(notes().getAttribute("aria-pressed")).toBe("true");
    await act(async () => { agenda().click(); notes().click(); });
    expect(access.list).toHaveBeenCalledTimes(1);
    expect(access.list).toHaveBeenCalledWith({ botId: "a" });
    expect(access.setAccess).toHaveBeenCalledTimes(1);
    expect(access.setAccess).toHaveBeenCalledWith({ botId: "a", serverId: "srv_shared", shared: true, allow: false, expected: null });
    await vi.waitFor(() => expect(agenda().getAttribute("aria-pressed")).toBe("false"));
    expect(notes().getAttribute("aria-pressed")).toBe("true");
    expect(shared().getAttribute("aria-checked")).toBe("true");
    await vi.waitFor(() => expect(agenda().disabled).toBe(false));
    await act(async () => agenda().click());
    expect(access.setAccess).toHaveBeenLastCalledWith({ botId: "a", serverId: "srv_shared", shared: true, allow: true, expected: expect.any(Object) });
    await vi.waitFor(() => expect(agenda().getAttribute("aria-pressed")).toBe("true"));
    expect(notes().getAttribute("aria-pressed")).toBe("true");
    expect(mocks.share).not.toHaveBeenCalled();
    expect(access.approve).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a tool allowlist that changed after the person saw an exclusion", async () => {
  mocks.list.mockReset().mockResolvedValue([sharedServer(true)]);
  access.bots.mockResolvedValue([{ id: "a", name: "Agenda" }]);
  const target = { botId: "a", serverId: "srv_shared", allowAllTools: false };
  access.all.mockResolvedValue([{ ...target, allowedTools: [] }]);
  access.list.mockResolvedValue([{ ...target, allowedTools: ["read"] }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const agenda = () => micoButton(host, "Agenda")!;
    await vi.waitFor(() => expect(agenda()?.disabled).toBe(false));
    expect(agenda().getAttribute("aria-pressed")).toBe("false");
    await act(async () => agenda().click());
    await vi.waitFor(() => expect(agenda().textContent).toContain("Selected tools only"));
    expect(agenda().getAttribute("aria-pressed")).toBe("true");
    expect(agenda().disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(access.setAccess).not.toHaveBeenCalled();
    expect(access.approve).not.toHaveBeenCalled();
    expect(mocks.share).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("refuses to reinterpret an exception as a private grant when sharing changed elsewhere", async () => {
  mocks.list.mockReset().mockResolvedValueOnce([sharedServer(true)]).mockResolvedValue([sharedServer(false)]);
  access.bots.mockResolvedValue([{ id: "a", name: "Agenda" }]);
  access.all.mockResolvedValue([{ botId: "a", serverId: "srv_shared", allowAllTools: false, allowedTools: [] }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const agenda = () => micoButton(host, "Agenda")!;
    await vi.waitFor(() => expect(agenda()?.disabled).toBe(false));
    await act(async () => agenda().click());
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeTruthy());
    expect(agenda().getAttribute("aria-pressed")).toBe("false");
    expect(access.setAccess).not.toHaveBeenCalled();
    expect(access.approve).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("shares only the reviewed account connection with projects and identifies local overrides", async () => {
  const remote: McpServer = { ...sharedServer(true), slug: "posts", transport: "streamable_http", revision: 4 };
  mocks.list.mockReset().mockResolvedValue([remote]);
  mocks.share.mockResolvedValue({ ...remote, accountWide: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (account: boolean) => act(async () => root.render(
    <QueryClientProvider client={client}>
      <McpServersOverlay account={account} onClose={() => {}} onManageAccount={account ? undefined : vi.fn()}
        inherited={account ? [] : [{ ...remote, id: "account-server", accountWide: true }]} />
    </QueryClientProvider>,
  ));
  try {
    await render(true);
    const toggle = () => host.querySelector<HTMLButtonElement>('[aria-label="Include all my projects"]');
    await vi.waitFor(() => expect(toggle()?.disabled).toBe(false));
    await act(async () => toggle()!.click());
    expect(mocks.share).toHaveBeenCalledWith({ id: remote.id, allMicos: true, accountWide: true, revision: 4 });
    await render(false);
    expect(toggle()).toBeNull();
    expect(host.textContent).toContain("The project connection takes priority.");
  } finally {
    await act(async () => root.unmount());
  }
});

it("shares a server with every Mico from its switch", async () => {
  mocks.list.mockReset().mockResolvedValue([sharedServer(false)]);
  mocks.share.mockResolvedValue(sharedServer(true));
  access.bots.mockResolvedValue([{ id: "bot-a", name: "Nereo" }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(host.textContent).toContain("Nereo"));
    const toggle = await vi.waitFor(() => {
      const found = [...host.querySelectorAll('[role="switch"]')].at(-1) as HTMLButtonElement | undefined;
      expect(found?.disabled).toBe(false);
      return found;
    });
    await act(async () => toggle?.click());
    expect(mocks.share).toHaveBeenCalledWith({ id: "srv_shared", allMicos: true });
    expect(access.approve).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps every Mico's access when sharing is turned off", async () => {
  mocks.list.mockReset().mockResolvedValue([sharedServer(true)]);
  access.bots.mockResolvedValue([
    { id: "bot-a", name: "Nereo" },
    { id: "bot-b", name: "Mico" },
    { id: "bot-c", name: "Agenda" },
  ]);
  const limited = { botId: "bot-a", serverId: "srv_shared", allowAllTools: false, allowedTools: ["read"] };
  const denied = { botId: "bot-c", serverId: "srv_shared", allowAllTools: false, allowedTools: [] };
  access.all.mockResolvedValueOnce([limited]).mockResolvedValue([limited, denied]);
  mocks.share.mockImplementation(async () => {
    mocks.list.mockResolvedValue([sharedServer(false)]);
    access.all.mockResolvedValue([limited, denied, { botId: "bot-b", serverId: "srv_shared", allowAllTools: true, allowedTools: [] }]);
    return sharedServer(false);
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const toggle = await vi.waitFor(() => {
      const found = [...host.querySelectorAll('[role="switch"]')].at(-1) as HTMLButtonElement | undefined;
      expect(found?.disabled).toBe(false);
      return found;
    });
    await act(async () => toggle?.click());
    // Only the Mico without an assignment gets one; then the share goes.
    expect(access.approve).toHaveBeenCalledTimes(1);
    expect(access.approve).toHaveBeenCalledWith({ botId: "bot-b", serverId: "srv_shared" });
    expect(mocks.share).toHaveBeenCalledWith({ id: "srv_shared", allMicos: false });
    await vi.waitFor(() => expect(toggle?.getAttribute("aria-checked")).toBe("false"));
    expect(micoButton(host, "Nereo")?.disabled).toBe(false);
    expect(micoButton(host, "Mico")?.getAttribute("aria-pressed")).toBe("true");
    expect(micoButton(host, "Agenda")?.getAttribute("aria-pressed")).toBe("false");
    expect(access.setAccess).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("lets the person choose Micos for a new server by turning off All Micos", async () => {
  mocks.list.mockReset().mockResolvedValue([]);
  access.bots.mockResolvedValue([{ id: "bot_1", name: "Ada" }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const chips = () =>
      Array.from(host.querySelectorAll("button")).filter((button) => button.textContent === "Ada");
    await vi.waitFor(() => expect(host.textContent).toContain("All Micos"));
    expect(chips()).toHaveLength(0);
    const toggle = host.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(chips()).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});
