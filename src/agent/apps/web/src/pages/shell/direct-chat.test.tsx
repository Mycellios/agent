// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { canUseDirectChat, DirectChat } from "./direct-chat";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ i18n: { locale: "en" }, t: (parts: TemplateStringsArray) => parts.join("") }) }));

it("keeps an empty draft separate and cannot send it without a provider", async () => {
  const rootEl = document.createElement("div");
  const root = createRoot(rootEl);
  const client = new QueryClient();
  const connect = vi.fn();
  const development = { directModels: async () => [], directRead: vi.fn(), directSend: vi.fn() };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(() => root.render(<QueryClientProvider client={client}>
      <DirectChat rpc={{ development } as unknown as RpcClient} user="u" space="s" id="id" projectId={null}
        settingsOpen={false} draft onMenu={vi.fn()} onConnect={connect} onSaved={vi.fn()} />
    </QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
    expect(rootEl.textContent).toContain("Write to start");
    expect(rootEl.textContent).toContain("Use my credits");
    const send = rootEl.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
    expect(send.disabled).toBe(true);
    await act(() => Array.from(rootEl.querySelectorAll("button")).find(b => b.textContent === "Connect provider")!.click());
    expect(connect).toHaveBeenCalledOnce();
    expect(development.directRead).not.toHaveBeenCalled();
    expect(development.directSend).not.toHaveBeenCalled();
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("keeps unsent messages separate across direct chats and accounts", async () => {
  const rootEl = document.createElement("div");
  const root = createRoot(rootEl);
  const client = new QueryClient();
  const rpc = { development: { directModels: async () => [] } } as unknown as RpcClient;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    const show = async (id: string, user = "owner") => {
      await act(() => root.render(<QueryClientProvider client={client}>
        <DirectChat key={user + id} rpc={rpc} user={user} space="s" id={id} projectId={null}
          settingsOpen={false} draft onMenu={vi.fn()} onConnect={vi.fn()} onSaved={vi.fn()} />
      </QueryClientProvider>));
      return rootEl.querySelector("textarea")!;
    };
    const input = await show("first");
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "unsent note");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("unsent note");
    expect((await show("second")).value).toBe("");
    expect((await show("first", "other")).value).toBe("");
    expect((await show("first")).value).toBe("unsent note");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("reserves direct chat for signed-in accounts outside the event bridge", () => {
  expect(canUseDirectChat("ed_event", false)).toBe(false);
  expect(canUseDirectChat("guest", true)).toBe(false);
  expect(canUseDirectChat(undefined, false)).toBe(false);
  expect(canUseDirectChat("owner", false)).toBe(true);
});

function setupDirectChat() {
  const el = document.createElement("div");
  const root = createRoot(el);
  const client = new QueryClient();
  const paid = { credentialId: "mine", provider: "openai-compatible", id: "managed", billing: "credits", label: "Paid", priceLabel: "0.01 Credits / request" };
  const free = { ...paid, id: "free", billing: "free", label: "Zero", priceLabel: "0 Credits" };
  let available: number | null = 0;
  const development = {
    directModels: async (): Promise<unknown[]> => [paid],
    directRead: async () => ({ model: paid, messages: [], revision: 1 }),
    directSend: vi.fn(),
  };
  const rpc = { development, models: { mycelliosAccount: async () => {
    if (available === null) throw new Error("offline");
    return { contributionFundingSupported: true, balanceMicrounits: 1000000, availableMicrounits: available };
  } } } as unknown as RpcClient;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const wait = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); }); };
  const show = async (id: string, draft: boolean) => {
    await act(() => root.render(<QueryClientProvider client={client}>
      <DirectChat key={id} rpc={rpc} user="u" space="s" id={id} projectId={null}
        settingsOpen={false} draft={draft} onMenu={vi.fn()} onConnect={vi.fn()} onSaved={vi.fn()} />
    </QueryClientProvider>));
    await wait();
    await wait();
    const input = el.querySelector("textarea")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Hello");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return el.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  };
  onTestFinished(async () => {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  });
  const personal = { provider: "openai", credentialId: "key", id: "private", label: "Personal model" };
  return { show, wait, development, el, client, paid, free, personal, balance(value: number | null) { available = value; } };
}

it("enables a free-only catalog without loading or advertising a wallet", async () => {
  const { development, show, el, client, free } = setupDirectChat();
  development.directModels = async () => [free];
  expect((await show("free-only", true)).disabled).toBe(false);
  expect(client.getQueryState(["direct-wallet", "u", "s", "mine"])?.dataUpdateCount).toBe(0);
  expect(el.textContent).not.toContain("Use my credits");
  expect(el.textContent).not.toContain("Mycellios · Credits");
});

it("prefers personal over free and does not switch when the connection disappears", async () => {
  const { development, show, el, client, wait, free, personal } = setupDirectChat();
  development.directModels = async () => [free, personal];
  const send = await show("mixed", true);
  expect(send.disabled).toBe(false);
  expect(el.textContent).toContain("Personal model");
  development.directModels = async () => [free];
  await act(async () => { await client.invalidateQueries({ queryKey: ["direct-models"] }); });
  await wait();
  expect(send.disabled).toBe(true);
});

it.each(["partial", "personal outage", "offline"])("requires explicit selection after discovery failure (%s)", async scenario => {
  const { development, show, el, wait, free, personal } = setupDirectChat();
  development.directModels = async () => {
    if (scenario === "offline") throw new Error("offline");
    return scenario === "partial" ? [{ ...personal, unavailableCatalog: "mycellios" }]
      : [{ ...free, unavailableCatalog: "personal" }];
  };
  const partial = await show("partial", true);
  expect(partial.disabled).toBe(true);
  expect(el.textContent).toContain(scenario === "partial" ? "Mycellios models are unavailable"
    : scenario === "offline" ? "Your providers could not be checked" : "Personal models are unavailable");
  expect(el.textContent).not.toContain("Use my credits");
  development.directModels = async () => [free, personal];
  await act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Try again"]')!.click());
  await wait();
  expect(partial.disabled).toBe(true);
  expect(el.textContent).toContain("Choose a model");
});

it.each([0, 10000])("prevents resending a pending request with %i available", async remaining => {
  const { balance, show, development, wait, el } = setupDirectChat();
  balance(20000);
  const send = await show("pending", false);
  development.directSend.mockRejectedValueOnce({ code: "DIRECT_PENDING" });
  balance(remaining);
  expect(send.disabled).toBe(false);
  await act(() => { el.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await wait();
  expect(el.textContent).toContain("pending");
  expect(el.textContent).not.toContain("Choose a free model");
  expect(send.disabled).toBe(true);
  await act(() => { el.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(development.directSend).toHaveBeenCalledOnce();
});

it("never defaults to Credits and checks spendable balance without blocking free messages", async () => {
  const { balance, show, development, wait, el, client, free, paid } = setupDirectChat();
  balance(500000);
  expect((await show("fresh", true)).disabled).toBe(true);
  expect(el.textContent).toContain("Choose a model");
  expect(el.textContent).toContain("0.5");
  balance(0);
  const send = await show("existing", false);
  expect(el.textContent).toContain("0.01 Credits / request");
  expect(el.textContent).toContain("No Credits available");
  expect(send.disabled).toBe(true);
  await act(() => { el.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(development.directSend).not.toHaveBeenCalled();
  balance(1);
  await act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Try again"]')!.click());
  await wait();
  expect(send.disabled).toBe(false);
  balance(null);
  development.directModels = async () => [paid, free];
  expect((await show("free", true)).disabled).toBe(false);
  expect(el.textContent).toContain("Balance unavailable");
  expect(el.textContent).toContain("Mycellios · Free · Zero");
  development.directModels = async () => [paid];
  await act(async () => { await client.invalidateQueries({ queryKey: ["direct-models"] }); });
  await wait();
  expect(el.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.disabled).toBe(true);
});
