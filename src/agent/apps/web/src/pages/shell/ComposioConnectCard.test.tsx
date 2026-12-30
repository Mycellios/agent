// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => {
  const server = {
    id: "server",
    spaceId: "space",
    revision: 2,
    health: { status: "ok" },
    slug: "app-composio-connect",
    name: "Composio",
    endpoint: "https://connect.composio.dev/mcp",
    enabled: true,
    headerKeys: [],
    description: "",
  };
  return {
    server,
    list: vi.fn(async () => [] as unknown[]),
    create: vi.fn(async () => server),
    update: vi.fn(async () => server),
    test: vi.fn(async () => server),
    begin: vi.fn(async () => ({ status: "already_connected" })),
    approve: vi.fn(async () => ({ botId: "bot", serverId: server.id })),
    mark: vi.fn(async () => ({ ok: true })),
  };
});
vi.mock("../../lib/rpc", () => ({
  rpc: {
    mcp: {
      servers: { list: calls.list, create: calls.create, update: calls.update, test: calls.test },
      oauth: { begin: calls.begin },
      assignments: { approve: calls.approve },
    },
    onboarding: { appConnected: calls.mark },
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((out, part, index) => out + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

import { MCP_OAUTH_CHANNEL } from "../../lib/mcp-connect";
import { ComposioConnectCard } from "./ComposioConnectCard";

const block = {
  kind: "app_connect" as const,
  connectorId: "composio-connect",
  provider: "composio-connect",
  name: "Composio",
  description: "",
  logo: "https://composio.dev/favicon.ico",
  status: "pending" as const,
  forApp: { name: "Discord", logo: "https://logos.composio.dev/api/discord" },
};
const other = { ...calls.server, id: "other", slug: "app-composio-connect-2" };
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.clearAllMocks();
  calls.list.mockReset().mockResolvedValue([]);
});
function mount(props: Partial<Parameters<typeof ComposioConnectCard>[0]> = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(<ComposioConnectCard botId="bot" threadId="chat" block={block} {...props} />),
  );
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const signIn = () =>
  host.querySelector<HTMLButtonElement>('[data-testid="builtin-sign-in"]')!.click();
const connectButton = () =>
  [...host.querySelectorAll("button")].find((button) => button.textContent === "Connect with key")!;
function openKeyDisclosure() {
  const trigger = host.querySelector('[data-testid="builtin-key-disclosure"] button') as HTMLButtonElement;
  act(() => trigger.click());
}

it("explains why it is shown, naming the app the person was talking about", () => {
  mount();
  expect(host.textContent).toContain("Connect Composio");
  expect(host.querySelector('[data-testid="composio-for-app"]')?.textContent).toContain("Discord");
  expect(host.querySelector('[data-testid="builtin-sign-in"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="builtin-key-disclosure"]')).not.toBeNull();
  openKeyDisclosure();
  expect(host.querySelector('[data-testid="builtin-open-key-page"]')).not.toBeNull();
});

it("connects with a pasted key, lets this Mico use Composio and wakes it", async () => {
  mount({ messageId: "message" });
  openKeyDisclosure();
  type(host.querySelector('input[type="password"]') as HTMLInputElement, "ck_personal");
  calls.list.mockResolvedValueOnce([]).mockResolvedValue([other, calls.server]);
  await act(async () => {
    connectButton().click();
    connectButton().click();
  });
  expect(calls.create).toHaveBeenCalledOnce();
  expect(calls.create).toHaveBeenCalledWith(
    expect.objectContaining({
      endpoint: "https://connect.composio.dev/mcp",
      headers: { "x-consumer-api-key": "ck_personal" },
    }),
  );
  expect(calls.approve).toHaveBeenCalledOnce();
  expect(calls.approve).toHaveBeenCalledWith(
    { botId: "bot", serverId: "server", threadId: "chat", revision: calls.server.revision },
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.mark).toHaveBeenCalledWith({
    botId: "bot",
    threadId: "chat",
    messageId: "message",
    connectorId: "composio-connect",
    provider: "composio-connect",
  });
  expect(host.textContent).toContain("Connected");
  expect(host.querySelector('input[type="password"]')).toBeNull();
});

it("does not approve an already-connected account replaced during verification", async () => {
  // begin reuses revision 1. Both the probe and the next list see the healthy replacement.
  calls.list
    .mockResolvedValueOnce([{ ...calls.server, revision: 1 }])
    .mockResolvedValue([calls.server]);
  mount();
  await act(async () => signIn());
  expect(calls.begin).toHaveBeenCalledOnce();
  expect(calls.test).toHaveBeenCalledOnce();
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.mark).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "The connection changed. Check the account and try again.",
  );
});

it("approves only the verified account when the Composio accounts change order", async () => {
  calls.list.mockResolvedValueOnce([calls.server, other]).mockResolvedValue([other, calls.server]);
  mount();
  await act(async () => signIn());
  expect(calls.begin).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ serverId: "server" }),
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.test).toHaveBeenCalledExactlyOnceWith(
    { id: "server" },
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.approve).toHaveBeenCalledExactlyOnceWith(
    { botId: "bot", serverId: "server", threadId: "chat", revision: calls.server.revision },
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.mark).toHaveBeenCalledOnce();
});

async function completeSignIn(testedRevision: number) {
  const started = {
    status: "authorization_required",
    sessionId: "composio-sign-in",
    authorizationUrl: "https://provider.example/authorize",
  };
  const tested = { ...calls.server, revision: testedRevision };
  calls.begin.mockResolvedValueOnce(started);
  const initial = { ...calls.server, revision: 1 };
  calls.list.mockResolvedValueOnce([initial, other]).mockResolvedValue([other, tested]);
  calls.test.mockResolvedValueOnce(tested);
  const open = vi
    .spyOn(window, "open")
    .mockReturnValue({ closed: false, close: vi.fn() } as unknown as Window);
  const channel = new BroadcastChannel(MCP_OAUTH_CHANNEL);
  try {
    mount();
    await act(async () => signIn());
    expect(open).toHaveBeenCalledOnce();
    expect(calls.test).not.toHaveBeenCalled();
    await act(async () => {
      channel.postMessage({ type: "mcp-oauth-complete", sessionId: started.sessionId });
      await vi.waitFor(() => expect(calls.test).toHaveBeenCalledOnce());
    });
  } finally {
    channel.close();
    open.mockRestore();
  }
}

it("approves the revision created by this account's OAuth completion after a reorder", async () => {
  await completeSignIn(2);
  expect(calls.approve).toHaveBeenCalledExactlyOnceWith(
    { botId: "bot", serverId: "server", threadId: "chat", revision: 2 },
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.mark).toHaveBeenCalledOnce();
});

it.each([1, 3])(
  "rejects revision %i when this OAuth completion advanced 1 to 2",
  async (revision) => {
    await completeSignIn(revision);
    expect(calls.approve).not.toHaveBeenCalled();
    expect(calls.mark).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  },
);

it.each([
  { reason: "removed", current: [] },
  { reason: "disabled", current: [{ ...calls.server, enabled: false }] },
  { reason: "unhealthy", current: [{ ...calls.server, health: { status: "error" } }] },
  { reason: "redirected", current: [{ ...calls.server, endpoint: "https://other.example/mcp" }] },
  { reason: "reconfigured", current: [{ ...calls.server, revision: 3 }] },
  { reason: "in another Space", current: [{ ...calls.server, spaceId: "elsewhere" }] },
])("never substitutes another account when the verified one is $reason", async ({ current }) => {
  calls.list.mockResolvedValueOnce([calls.server]).mockResolvedValue([other, ...current]);
  mount();
  await act(async () => signIn());
  expect(calls.test).toHaveBeenCalledOnce();
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.mark).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

it("ignores a late health check from a cancelled sign-in after another attempt", async () => {
  let finish!: () => void;
  calls.list.mockResolvedValueOnce([calls.server]).mockResolvedValue([other]);
  calls.test.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(calls.server);
      }),
  );
  mount();
  await act(async () => signIn());
  expect(calls.test).toHaveBeenCalledOnce();
  await act(async () => signIn()); // Cancel while the first check is still pending.
  calls.test.mockResolvedValueOnce(other);
  calls.approve.mockResolvedValueOnce({ botId: "bot", serverId: other.id });
  await act(async () => signIn());
  await act(async () => finish());
  expect(calls.approve).toHaveBeenCalledExactlyOnceWith(
    { botId: "bot", serverId: other.id, threadId: "chat", revision: other.revision },
    { signal: expect.any(AbortSignal) },
  );
  expect(calls.mark).toHaveBeenCalledOnce();
});

it.each([
  { botId: "bot", serverId: other.id },
  { botId: "another-bot", serverId: calls.server.id },
])("does not wake the Mico on an unrelated approval for $botId and $serverId", async (receipt) => {
  calls.list.mockResolvedValue([calls.server]);
  calls.approve.mockResolvedValueOnce(receipt);
  mount();
  await act(async () => signIn());
  expect(calls.approve).toHaveBeenCalledOnce();
  expect(calls.mark).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

it("does not approve after leaving while the connected server is being located", async () => {
  mount();
  openKeyDisclosure();
  type(host.querySelector('input[type="password"]') as HTMLInputElement, "ck_fixture");
  let finish!: () => void;
  calls.list.mockResolvedValueOnce([]).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([calls.server]);
      }),
  );
  await act(async () => connectButton().click());
  expect(calls.test).toHaveBeenCalledOnce();
  expect(calls.list).toHaveBeenCalledTimes(2);
  act(() => root!.unmount());
  root = undefined;
  await act(async () => finish());
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.mark).not.toHaveBeenCalled();
});

it("refuses a project key without calling the server", () => {
  mount();
  openKeyDisclosure();
  type(host.querySelector('input[type="password"]') as HTMLInputElement, "ak_project");
  expect(host.querySelector('[data-testid="builtin-project-key"]')).not.toBeNull();
  expect(connectButton().disabled).toBe(true);
  expect(calls.create).not.toHaveBeenCalled();
});

it("shows the failure and grants nothing when the key does not work", async () => {
  mount();
  openKeyDisclosure();
  calls.test.mockResolvedValueOnce({
    ...calls.server,
    health: { status: "error", message: "Invalid key" },
  } as never);
  type(host.querySelector('input[type="password"]') as HTMLInputElement, "ck_bad");
  await act(async () => connectButton().click());
  expect(host.textContent).toContain("Invalid key");
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.mark).not.toHaveBeenCalled();
});

it("shows an already connected card as connected", () => {
  mount({ block: { ...block, status: "connected" } });
  expect(host.textContent).toContain("Connected");
  expect(host.querySelector('input[type="password"]')).toBeNull();
});
