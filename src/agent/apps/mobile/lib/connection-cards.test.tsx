// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppConnectCard } from "../components/AppConnectCard";
import { McpApprovalCard } from "../components/McpApprovalCard";

const api = vi.hoisted(() => ({
  rpc: vi.fn(),
  openURL: vi.fn(),
  alert: vi.fn(),
  readOnly: false,
}));

vi.mock("./api", () => ({ rpc: api.rpc }));
vi.mock("./thread-read-only", () => ({ useThreadReadOnly: () => api.readOnly }));
vi.mock("./native", () => ({ native: {}, useMobileTokens: () => ({}) }));
vi.mock("./i18n", () => {
  const t = (key: string) => key;
  return { t, useI18n: () => ({ t }) };
});
vi.mock("react-native", () => ({
  Alert: { alert: api.alert },
  Linking: { openURL: api.openURL },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../components/connector-icon", () => ({ ConnectorIcon: () => null }));
vi.mock("../components/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.readOnly = false;
  api.rpc.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const app = (threadId: string) => (
  <AppConnectCard
    botId="bot"
    threadId={threadId}
    messageId="card"
    block={{
      kind: "app_connect",
      name: "Agenda",
      description: "",
      provider: "agenda",
      connectorId: "agenda",
      logo: null,
      status: "pending",
    }}
  />
);

const server = (threadId: string, needsOAuth = false) => (
  <McpApprovalCard
    botId="bot"
    threadId={threadId}
    block={{
      kind: "mcp_approval",
      name: "Agenda",
      serverId: "calendar",
      transport: "streamable_http",
      endpoint: "https://agenda.example.invalid",
      needsOAuth,
      status: "pending",
    }}
  />
);

const click = (index = 0) => host.querySelectorAll("button")[index]!.click();

it("opens no late link after leaving a chat and allows a new connection in the next chat", async () => {
  let finish!: () => void;
  api.rpc.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ authorizationUrl: "https://auth.example.invalid" });
      }),
  );
  act(() => root.render(app("first")));
  act(() => {
    click();
    click();
  });
  expect(api.rpc).toHaveBeenCalledOnce();
  const { signal } = api.rpc.mock.calls[0]![2];
  act(() => root.render(app("next")));
  expect(signal.aborted).toBe(true);
  await act(async () => finish());
  expect(api.openURL).not.toHaveBeenCalled();
  expect(api.rpc).toHaveBeenCalledOnce();
  api.rpc
    .mockResolvedValueOnce({ connectionId: "local", authorizationUrl: null })
    .mockResolvedValueOnce({ status: "connected" })
    .mockResolvedValueOnce({ ok: true });
  await act(async () => click());
  expect(api.rpc).toHaveBeenLastCalledWith(
    "onboarding/appConnected",
    {
      botId: "bot",
      threadId: "next",
      messageId: "card",
      connectorId: "agenda",
      provider: "agenda",
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(host.textContent).toContain("Connected");
});

it("ignores a second approval and stale results, and keeps web-only authorization on the web", async () => {
  let finish!: () => void;
  api.rpc.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  act(() => root.render(server("first")));
  act(() => {
    click();
    click(1);
  });
  expect(api.rpc).toHaveBeenCalledOnce();
  expect(api.rpc).toHaveBeenCalledWith(
    "mcp/assignments/approve",
    { botId: "bot", serverId: "calendar", threadId: "first" },
    { signal: expect.any(AbortSignal) },
  );
  act(() => root.render(server("next", true)));
  await act(async () => finish());
  expect(host.textContent).toContain("Finish MCP authorization in the web app.");
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector("button")?.textContent).toBe("Not now");
  await act(async () => click());
  expect(api.rpc.mock.calls.map(([name]) => name)).toEqual([
    "mcp/assignments/approve",
    "mcp/assignments/dismiss",
  ]);
  expect(api.alert).not.toHaveBeenCalled();
});

it("offers no approval actions on a read-only thread", () => {
  api.readOnly = true;
  act(() =>
    root.render(
      <>
        {app("shared")}
        {server("shared")}
      </>,
    ),
  );
  expect(host.querySelector("button")).toBeNull();
  expect(api.rpc).not.toHaveBeenCalled();
});
