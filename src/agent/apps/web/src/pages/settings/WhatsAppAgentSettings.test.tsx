// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  whatsappAgent: {
    list: vi.fn(),
    connect: vi.fn(async () => ({})),
    remove: vi.fn(async () => ({ ok: true })),
  },
}));
const api = vi.hoisted(() => ({ messaging: { whatsappAgent: mocks.whatsappAgent } }));
vi.mock("../../lib/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce(
      (text, part, index) => `${text}${index > 0 ? String(values[index - 1]) : ""}${part}`,
      "",
    );
  return { useLingui: () => ({ t }), Trans: ({ children }: { children?: ReactNode }) => children };
});
vi.mock("@mycellios/ui-web", () => ({
  Button: ({
    children,
    onClick,
    disabled,
    type,
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type={type ?? "button"} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
}));

import { WhatsAppAgentSettings } from "./WhatsAppAgentSettings";

const bots = [{ id: "bot-1", name: "Chief" }];

function status(overrides: Record<string, unknown> = {}) {
  return { available: true, limit: 5, agents: [], ...overrides };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <WhatsAppAgentSettings bots={bots} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(0));
}

function button(label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

function keyInput() {
  return container.querySelector<HTMLInputElement>('input[aria-label="WhatsApp agent API key"]')!;
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.whatsappAgent.list.mockResolvedValue(status());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("shows nothing when the deployment does not offer it", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(status({ available: false }));
  await render();
  expect(container.querySelector('[data-testid="whatsapp-agent-settings"]')).toBeNull();
});

it("explains the setup and the privacy trade-off", async () => {
  await render();
  expect(container.textContent).toContain(
    "In WhatsApp, open Settings → Agents → Add an agent, then paste its API key here.",
  );
  expect(container.textContent).toContain("Only you can write to this agent in WhatsApp.");
  expect(container.textContent).toContain("Meta can read them");
});

it("trims the key, connects and clears the field", async () => {
  await render();
  await act(async () => setInput(keyInput(), "  sixteen-chars-key-1  "));
  await act(async () => button("Connect WhatsApp agent").click());
  expect(mocks.whatsappAgent.connect).toHaveBeenCalledWith({
    botId: "bot-1",
    apiKey: "sixteen-chars-key-1",
  });
  expect(keyInput().value).toBe("");
});

it("shows each agent's state and the first-message hint while not linked", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: false, state: "connected" }] }),
  );
  await render();
  expect(container.textContent).toContain("Connected");
  expect(container.textContent).toContain("Write to the agent in WhatsApp to start.");
});

it("reconnects a refused agent with replaceId", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: true, state: "refused" }] }),
  );
  await render();
  expect(container.textContent).toContain("WhatsApp no longer accepts this key.");
  expect(button("Connect again").disabled).toBe(true);
  await act(async () => setInput(keyInput(), "another-valid-key-22"));
  await act(async () => button("Connect again").click());
  expect(mocks.whatsappAgent.connect).toHaveBeenCalledWith({
    botId: "bot-1",
    apiKey: "another-valid-key-22",
    replaceId: "a-1",
  });
  expect(keyInput().value).toBe("");
});

it("disables Connect at the limit", async () => {
  const agents = Array.from({ length: 5 }, (_, index) => ({
    id: `a-${index}`,
    botId: "bot-1",
    linked: true,
    state: "connected",
  }));
  mocks.whatsappAgent.list.mockResolvedValue(status({ agents }));
  await render();
  await act(async () => setInput(keyInput(), "sixteen-chars-key-1"));
  expect(button("Connect WhatsApp agent").disabled).toBe(true);
});

it("disconnects an agent", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: true, state: "connected" }] }),
  );
  await render();
  await act(async () => button("Disconnect").click());
  expect(mocks.whatsappAgent.remove).toHaveBeenCalledWith({ id: "a-1" });
});

it("refetches the list every few seconds while an agent is connecting or not yet linked", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: false, state: "connecting" }] }),
  );
  await render();
  const first = mocks.whatsappAgent.list.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(mocks.whatsappAgent.list.mock.calls.length).toBeGreaterThan(first);

  // Once it is connected and linked, polling stops.
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: true, state: "connected" }] }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  const settled = mocks.whatsappAgent.list.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.whatsappAgent.list.mock.calls.length).toBe(settled);
});

it("does not poll when every agent is connected and linked", async () => {
  mocks.whatsappAgent.list.mockResolvedValue(
    status({ agents: [{ id: "a-1", botId: "bot-1", linked: true, state: "connected" }] }),
  );
  await render();
  const first = mocks.whatsappAgent.list.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.whatsappAgent.list.mock.calls.length).toBe(first);
});

it("explains a key of the wrong length without sending it", async () => {
  await render();
  await act(async () => setInput(keyInput(), "too-short"));
  await act(async () => button("Connect WhatsApp agent").click());
  expect(mocks.whatsappAgent.connect).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Paste the API key shown for your WhatsApp agent.",
  );

  await act(async () => setInput(keyInput(), "k".repeat(2049)));
  await act(async () => button("Connect WhatsApp agent").click());
  expect(mocks.whatsappAgent.connect).not.toHaveBeenCalled();
});
