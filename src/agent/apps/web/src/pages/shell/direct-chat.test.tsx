// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { canUseDirectChat, DirectChat } from "./direct-chat";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }) }));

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
