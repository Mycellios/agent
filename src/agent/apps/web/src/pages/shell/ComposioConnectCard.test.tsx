// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => {
  const server = {
    id: "server",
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
    test: vi.fn(async () => ({ health: { status: "ok" } })),
    approve: vi.fn(async () => ({})),
    mark: vi.fn(async () => ({ ok: true })),
  };
});
vi.mock("../../lib/rpc", () => ({
  rpc: {
    mcp: {
      servers: { list: calls.list, create: calls.create, update: calls.update, test: calls.test },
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
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  vi.clearAllMocks();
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
  calls.list.mockResolvedValueOnce([]).mockResolvedValue([calls.server]);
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
    { botId: "bot", serverId: "server", threadId: "chat" },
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
  calls.test.mockResolvedValueOnce({ health: { status: "error", message: "Invalid key" } } as never);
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
