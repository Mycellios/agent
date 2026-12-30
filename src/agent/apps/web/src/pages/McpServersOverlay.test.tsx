// @vitest-environment jsdom
import type { McpServer } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { connectMcpOauth } from "../lib/mcp-connect";
import { SpaceRpcProvider } from "../lib/space-rpc";
import { McpServersOverlay } from "./McpServersOverlay";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  test: vi.fn(),
  update: vi.fn(),
  share: vi.fn(),
  remove: vi.fn(),
}));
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
    assignments: {
      all: access.all,
      list: access.list,
      setAccess: access.setAccess,
      approve: access.approve,
    },
  },
  bots: { list: access.bots },
}));
vi.mock("../lib/rpc", () => ({
  rpc: api,
  rpcForSpace: (spaceId: string) =>
    spaceId === "edited-space"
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
    ["FieldLabel", (props: ComponentProps<"label">) => createElement("label", props)],
    ["Input", (props: ComponentProps<"input">) => createElement("input", props)],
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
  access.approve
    .mockReset()
    .mockImplementation(async (input: { botId: string; serverId: string }) => ({
      ...input,
      allowAllTools: true,
      allowedTools: [],
    }));
  mocks.share.mockReset();
  access.bots.mockReset().mockResolvedValue([]);
});

function overlay(
  editServerId?: string,
  onFormStateChange?: ComponentProps<typeof McpServersOverlay>["onFormStateChange"],
) {
  return (
    <QueryClientProvider client={client}>
      <McpServersOverlay
        onFormStateChange={onFormStateChange}
        editServerId={editServerId}
        onClose={() => {}}
      />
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

it("asks again before removing a replaced configuration and sends the reviewed revision", async () => {
  const original = { ...server("account"), revision: 1 };
  const replacement = { ...original, revision: 2 };
  mocks.list.mockReset().mockResolvedValueOnce([original]).mockResolvedValue([replacement]);
  mocks.remove.mockReset().mockResolvedValue({ ok: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (text: string) =>
    Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.trim() === text);
  try {
    await act(async () => root.render(overlay()));
    await vi.waitFor(() => expect(button("Delete")).toBeTruthy());
    await act(async () => button("Delete")!.click());
    expect(button("Confirm delete")).toBeTruthy();
    await act(async () => {
      await client.invalidateQueries();
    });
    await vi.waitFor(() => expect(button("Delete")).toBeTruthy());
    expect(mocks.remove).not.toHaveBeenCalled();
    await act(async () => button("Delete")!.click());
    await act(async () => button("Confirm delete")!.click());
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ id: "account", revision: 2 });
  } finally {
    await act(async () => root.unmount());
  }
});

it("runs embedded MCP actions in the edited space", async () => {
  const endpoint = server("edited-space-server");
  const onFormStateChange = vi.fn();
  mocks.list.mockResolvedValue([endpoint]);
  mocks.test.mockClear();
  boundTest.mockResolvedValue(endpoint);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SpaceRpcProvider spaceId="edited-space">
            <McpServersOverlay embedded onClose={() => {}} onFormStateChange={onFormStateChange} />
          </SpaceRpcProvider>
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Test connection"));
    expect(host.textContent).toMatch(/Configured servers.*Test connection.*Add server.*Advanced/s);
    const button = [...host.querySelectorAll("button")].find((candidate) =>
      candidate.textContent?.includes("Test connection"),
    );
    await act(async () => button?.click());
    expect(boundTest).toHaveBeenCalledWith({ id: endpoint.id });
    expect(mocks.test).not.toHaveBeenCalled();
    expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: false });
    const field = host.querySelector<HTMLInputElement>("#mcp-name")!;
    const type = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          field,
          text,
        );
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("Local example");
    expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: true });
    await type("");
    expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: false });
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
  [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) =>
    button.textContent?.startsWith(name),
  );

it("excludes and restores one Mico on a shared server while preserving fresh grants and restrictions", async () => {
  mocks.list.mockReset().mockResolvedValue([sharedServer(true)]);
  access.bots.mockResolvedValue([
    { id: "a", name: "Agenda" },
    { id: "b", name: "Notes" },
  ]);
  const other = { serverId: "other", allowAllTools: false, allowedTools: ["read"] };
  const denied = { serverId: "srv_shared", allowAllTools: false, allowedTools: [] };
  // The second connector was granted after the page opened.
  access.list.mockResolvedValueOnce([{ ...other, botId: "a" }]).mockResolvedValueOnce([
    { ...other, botId: "a" },
    { ...denied, botId: "a" },
  ]);
  access.setAccess
    .mockResolvedValueOnce([
      { ...other, botId: "a" },
      { ...denied, botId: "a" },
    ])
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
    await act(async () => {
      agenda().click();
      notes().click();
    });
    expect(access.list).toHaveBeenCalledTimes(1);
    expect(access.list).toHaveBeenCalledWith({ botId: "a" });
    expect(access.setAccess).toHaveBeenCalledTimes(1);
    expect(access.setAccess).toHaveBeenCalledWith({
      botId: "a",
      serverId: "srv_shared",
      shared: true,
      allow: false,
      expected: null,
    });
    await vi.waitFor(() => expect(agenda().getAttribute("aria-pressed")).toBe("false"));
    expect(notes().getAttribute("aria-pressed")).toBe("true");
    expect(shared().getAttribute("aria-checked")).toBe("true");
    await vi.waitFor(() => expect(agenda().disabled).toBe(false));
    await act(async () => agenda().click());
    expect(access.setAccess).toHaveBeenLastCalledWith({
      botId: "a",
      serverId: "srv_shared",
      shared: true,
      allow: true,
      expected: expect.any(Object),
    });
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
  mocks.list
    .mockReset()
    .mockResolvedValueOnce([sharedServer(true)])
    .mockResolvedValue([sharedServer(false)]);
  access.bots.mockResolvedValue([{ id: "a", name: "Agenda" }]);
  access.all.mockResolvedValue([
    { botId: "a", serverId: "srv_shared", allowAllTools: false, allowedTools: [] },
  ]);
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
      const found = host.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label^="All Micos by default"]',
      );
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
  const limited = {
    botId: "bot-a",
    serverId: "srv_shared",
    allowAllTools: false,
    allowedTools: ["read"],
  };
  const denied = { botId: "bot-c", serverId: "srv_shared", allowAllTools: false, allowedTools: [] };
  access.all.mockResolvedValueOnce([limited]).mockResolvedValue([limited, denied]);
  mocks.share.mockImplementation(async () => {
    mocks.list.mockResolvedValue([sharedServer(false)]);
    access.all.mockResolvedValue([
      limited,
      denied,
      { botId: "bot-b", serverId: "srv_shared", allowAllTools: true, allowedTools: [] },
    ]);
    return sharedServer(false);
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(overlay()));
    const toggle = await vi.waitFor(() => {
      const found = host.querySelector<HTMLButtonElement>(
        '[role="switch"][aria-label^="All Micos by default"]',
      );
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

const url = "https://docs.example.org/mcp";
const http = { ...server("docs"), transport: "streamable_http", endpoint: url } as McpServer;
const config = { type: "http", url, headers: { Authorization: "Bearer MOCK_TOKEN" } };
const json = JSON.stringify({ mcpServers: { docs: config } });

async function addForm() {
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.create.mockReset().mockImplementation(async () => {
    mocks.list.mockResolvedValue([http]);
    return http;
  });
  mocks.test.mockReset().mockResolvedValue({ ...http, health: { status: "ok" } });
  vi.mocked(connectMcpOauth).mockReset().mockResolvedValue("connected");
  const host = document.createElement("div");
  const root = createRoot(host);
  const state = vi.fn();
  await act(async () => root.render(overlay(undefined, state)));
  const input = (selector: string) => host.querySelector<HTMLInputElement>(selector)!;
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const paste = async (text: string) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    await act(async () => {
      input("#mcp-endpoint").dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  };
  const change = async (selector: string, value: string) => {
    const field = input(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    await act(async () => {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  return {
    state,
    host,
    input,
    button,
    paste,
    change,
    close: () => act(async () => root.unmount()),
  };
}

it("allows leaving settings while authorization is still pending after creation", async () => {
  const form = await addForm();
  let save!: () => void;
  mocks.create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        save = () => resolve(http);
      }),
  );
  let finish!: () => void;
  vi.mocked(connectMcpOauth).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("connected");
      }),
  );
  try {
    await form.paste(url);
    await act(async () => form.button("Add and connect").click());
    expect(form.state).toHaveBeenLastCalledWith({ busy: true, dirty: true });
    await act(async () => save());
    await vi.waitFor(() => expect(connectMcpOauth).toHaveBeenCalled());
    expect(form.state).toHaveBeenLastCalledWith({ busy: false, dirty: false });
    expect(mocks.test).not.toHaveBeenCalled();
  } finally {
    await act(async () => finish?.());
    await form.close();
  }
});

it.each(["connected", "authorization_not_requested"] as const)(
  "derives a name, connects once and tests after %s",
  async (result) => {
    const form = await addForm();
    try {
      vi.mocked(connectMcpOauth).mockResolvedValue(result);
      await form.paste(url);
      expect(form.input("#mcp-name").value).toBe("docs.example.org");
      expect(mocks.create).not.toHaveBeenCalled();
      const submit = form.button("Add and connect");
      await act(async () => {
        submit.click();
        submit.click();
      });
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: url,
          name: "docs.example.org",
          allMicos: true,
          transport: "streamable_http",
        }),
      );
      expect(connectMcpOauth).toHaveBeenCalledWith(http.id, api);
      expect(mocks.test).toHaveBeenCalledWith({ id: http.id });
    } finally {
      await form.close();
    }
  },
);

it("imports a masked bearer token only on confirmation and tests without OAuth", async () => {
  const form = await addForm();
  try {
    await form.paste(json);
    expect(form.input("#mcp-endpoint").value).toBe(url);
    expect(form.input("#mcp-name").value).toBe("docs");
    expect(form.host.querySelectorAll('label[for="mcp-endpoint"]')).toHaveLength(1);
    expect(form.host.querySelector('label[for="mcp-secret"]')?.textContent).toBe(
      "Access token (optional)",
    );
    expect(form.input("#mcp-secret").type).toBe("password");
    expect(form.input("#mcp-secret").value).toBe("MOCK_TOKEN");
    expect(form.host.textContent).not.toContain("MOCK_TOKEN");
    expect(mocks.create).not.toHaveBeenCalled();
    await form.change("#mcp-name", "Team docs");
    await act(async () => form.button("Add and connect").click());
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: url,
        name: "Team docs",
        secret: "MOCK_TOKEN",
        headers: {},
      }),
    );
    expect(connectMcpOauth).not.toHaveBeenCalled();
    expect(mocks.test).toHaveBeenCalledWith({ id: http.id });
  } finally {
    await form.close();
  }
});

it("keeps a manually entered local endpoint on the original save-only path", async () => {
  const form = await addForm();
  try {
    const endpoint = "http://localhost:8765/mcp";
    await form.change("#mcp-endpoint", endpoint);
    await form.change("#mcp-name", "Local MCP");
    await act(async () => form.button("Add server").click());
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ endpoint }));
    expect(connectMcpOauth).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  } finally {
    await form.close();
  }
});

it("handles JSON inserted without a clipboard event without displaying the token", async () => {
  const form = await addForm();
  try {
    await form.change("#mcp-endpoint", json.slice(0, -1));
    expect(form.input("#mcp-endpoint").value).toBe("");
    expect(form.button("Add and connect").disabled).toBe(true);
    await form.change("#mcp-endpoint", json);
    expect(form.input("#mcp-endpoint").value).toBe(url);
    expect(form.input("#mcp-secret").value).toBe("MOCK_TOKEN");
    expect(form.host.textContent).not.toContain("MOCK_TOKEN");
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    await form.close();
  }
});

it("drops an imported credential when the destination changes", async () => {
  const form = await addForm();
  try {
    await form.paste(json);
    await form.change("#mcp-endpoint", "https://other.example.org/mcp");
    expect(form.input("#mcp-secret").value).toBe("");
    await act(async () => form.button("Add and connect").click());
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ secret: undefined }));
    expect(connectMcpOauth).toHaveBeenCalledTimes(1);
  } finally {
    await form.close();
  }
});

it("blocks malformed, ambiguous, executable and credential-bearing URL pastes without echoing them", async () => {
  const form = await addForm();
  try {
    for (const text of [
      json.slice(0, -1),
      JSON.stringify({ mcpServers: { docs: config, other: config } }),
      json.replace('"type":', '"url":"https://other.example.org","type":'),
      "https://user:MOCK_TOKEN@example.org/mcp",
      `${url}?access_token=MOCK_TOKEN`,
      "http://example.org/mcp",
      ...[
        { command: "node" },
        { type: "stdio" },
        { url: `${url}?key=MOCK_TOKEN` },
        { url: `${url}#MOCK_TOKEN` },
        { url: "http://example.org" },
        { headers: { Authorization: "Basic MOCK_TOKEN" } },
        { headers: { Authorization: "Bearer MOCK_TOKEN\nX: other" } },
        { headers: { ...config.headers, Extra: "MOCK_TOKEN" } },
      ].map((patch) => JSON.stringify({ mcpServers: { docs: { ...config, ...patch } } })),
    ]) {
      await form.paste(text);
      expect(form.host.querySelector('[role="alert"]')).toBeTruthy();
      expect(form.host.textContent).not.toContain("MOCK_TOKEN");
      expect(form.input("#mcp-endpoint").value).toBe("");
      expect(form.button("Add and connect").disabled).toBe(true);
    }
    await form.paste(url);
    expect(form.button("Add and connect").disabled).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    await form.close();
  }
});

it("keeps this server busy when another OAuth session finishes", async () => {
  const form = await addForm();
  const channel = new BroadcastChannel("test");
  let finish: (() => void) | undefined;
  vi.mocked(connectMcpOauth).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("cancelled");
      }),
  );
  try {
    await form.paste(url);
    await act(async () => form.button("Add and connect").click());
    await vi.waitFor(() => expect(form.button("Connecting…")?.disabled).toBe(true));
    const reads = mocks.list.mock.calls.length;
    await act(async () => {
      channel.postMessage({ type: "mcp-oauth-complete", sessionId: "a-different-session" });
      await vi.waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(reads));
    });
    expect(form.button("Connecting…")?.disabled).toBe(true);
    expect(mocks.test).not.toHaveBeenCalled();
    await act(async () => finish?.());
    await vi.waitFor(() => expect(form.button("Connect OAuth")?.disabled).toBe(false));
  } finally {
    channel.close();
    await act(async () => finish?.());
    await form.close();
  }
});

it("keeps the saved server available for manual OAuth after cancellation", async () => {
  const form = await addForm();
  try {
    vi.mocked(connectMcpOauth).mockResolvedValueOnce("cancelled");
    await form.paste(url);
    await act(async () => form.button("Add and connect").click());
    expect(mocks.test).not.toHaveBeenCalled();
    expect(form.input("#mcp-endpoint").value).toBe("");
    await vi.waitFor(() => expect(form.button("Connect OAuth")?.disabled).toBe(false));
    await act(async () => form.button("Connect OAuth").click());
    expect(connectMcpOauth).toHaveBeenCalledTimes(2);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  } finally {
    await form.close();
  }
});

it.each(["refresh", "test", "assignment", "oauth"])(
  "never recreates after a failed %s",
  async (stage) => {
    access.bots.mockResolvedValue([{ id: "a", name: "Ada" }]);
    const form = await addForm();
    try {
      if (stage === "assignment") {
        access.approve.mockRejectedValueOnce(new Error("offline"));
        await vi.waitFor(() => expect(form.host.textContent).toContain("All Micos"));
        await act(async () =>
          form.host.querySelector<HTMLButtonElement>('[role="switch"]')!.click(),
        );
        await vi.waitFor(() => expect(form.button("Ada")?.disabled).toBe(false));
        await act(async () => form.button("Ada").click());
      }
      if (stage === "refresh")
        mocks.create.mockImplementationOnce(async () => {
          mocks.list.mockRejectedValue(new Error("offline"));
          return http;
        });
      if (stage === "test") mocks.test.mockRejectedValueOnce(new Error("offline"));
      if (stage === "oauth") vi.mocked(connectMcpOauth).mockRejectedValueOnce(new Error("offline"));
      await form.paste(url);
      await act(async () => form.button("Add and connect").click());
      await vi.waitFor(() => expect(form.button("Test connection")?.disabled).toBe(false));
      expect(form.host.querySelector('[role="alert"]')).toBeTruthy();
      expect(form.input("#mcp-endpoint").value).toBe("");
      await act(async () => form.button("Test connection").click());
      expect(mocks.create).toHaveBeenCalledTimes(1);
    } finally {
      await form.close();
    }
  },
);
