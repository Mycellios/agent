// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }),
}));
vi.mock("@lingui/core/macro", () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }));
import { HoverConversations, OpenMicoConversations, SidebarMicoConversations } from "./SidebarMicoConversations";
import type { ConversationRow } from "../lib/thread-tabs";

const roots: ReturnType<typeof createRoot>[] = [];
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => { for (const root of roots.splice(0)) await act(() => root.unmount()); document.body.innerHTML = ""; });
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const rows: ConversationRow[] = [
  { threadId: "asks", title: "Choose a supplier", state: "waiting", updatedAt: at(40) },
  ...["a", "b", "c", "d", "e"].map((id, index) => ({ threadId: id, title: `Topic ${id}`, state: "idle" as const, updatedAt: at(index + 1) })),
];
const listed = (host: ParentNode) => Array.from(host.querySelectorAll("[data-sidebar-conversation]")).map(row => row.getAttribute("data-sidebar-conversation"));

describe("a Mico's conversations in the sidebar", () => {
  it("lists the open tabs and what waits, then View all and Show less", async () => {
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host); roots.push(root);
    const open = vi.fn(), toggle = vi.fn();
    await act(() => root.render(<SidebarMicoConversations rows={rows} tabIds={["b"]} all={false} onToggleAll={toggle} activeThreadId="b" onOpen={open} />));
    expect(listed(host)).toEqual(["asks", "b"]);
    expect(host.querySelector('[data-sidebar-conversation="b"]')?.getAttribute("aria-current")).toBe("page");
    await act(() => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "View all (6)")!.click());
    expect(toggle).toHaveBeenCalled();
    await act(() => root.render(<SidebarMicoConversations rows={rows} tabIds={["b"]} all onToggleAll={toggle} onOpen={open} />));
    expect(listed(host)).toEqual(["asks", "b", "a", "c", "d", "e"]);
    expect(Array.from(host.querySelectorAll("button")).some(button => button.textContent === "Show less")).toBe(true);
    await act(() => host.querySelector<HTMLButtonElement>('[data-sidebar-conversation="asks"]')!.click());
    expect(open).toHaveBeenCalledWith("asks");
  });

  it("keeps the age beside the title and distinguishes unread tabs from the current one", async () => {
    const host = document.createElement("div");
    const root = createRoot(host); roots.push(root);
    const current = { threadId: "long", title: "Topic ".repeat(60).trim(), updatedAt: at(17) };
    const unread = { threadId: "new", title: "New reply", updatedAt: at(5), unread: true };
    await act(() => root.render(<OpenMicoConversations rows={[current, unread]} tabIds={["long", "new"]}
      activeThreadId="long" onOpen={vi.fn()} onClose={vi.fn()} />));
    const active = host.querySelector('[aria-current="page"]')!;
    expect(active.getAttribute("title")).toBe(current.title);
    expect(active.querySelector("time")?.textContent).toBe("17 min");
    expect(active.querySelector("time")?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(active.classList.contains("font-semibold")).toBe(true);
    const other = host.querySelector('[data-sidebar-conversation="new"]')!;
    expect(other.hasAttribute("aria-current")).toBe(false);
    expect(other.classList.contains("font-semibold")).toBe(true);
    expect(other.querySelector('[data-thread-status="unread"]')).toBeTruthy();
  });

  it("fills the hover card only with what is already loaded, else the roster's summary", () => {
    const withRows = renderToStaticMarkup(<HoverConversations rows={rows} onOpen={() => undefined} />);
    expect(withRows).toContain("Conversations: 6");
    expect(withRows).toContain("Choose a supplier");
    const summaryOnly = renderToStaticMarkup(<HoverConversations rows={[]} onOpen={() => undefined}
      summary={{ open: 4, unread: 1, waiting: 2, working: 0, revision: "r" }} />);
    expect(summaryOnly).toContain("Conversations: 4");
    expect(summaryOnly).toContain("Waiting for you: 2");
    expect(renderToStaticMarkup(<HoverConversations rows={[]} onOpen={() => undefined} />)).toBe("");
  });
});

it("can open the main chat or draft a first topic before any conversations exist", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  roots.push(root);
  const main = vi.fn(), draft = vi.fn(), open = vi.fn();
  await act(() => root.render(<SidebarMicoConversations rows={[]} all={false} onToggleAll={vi.fn()}
    onMain={main} onNew={draft} onOpen={open} />));
  const buttons = Array.from(host.querySelectorAll("button"));
  expect(buttons.map(button => button.textContent || button.getAttribute("aria-label"))).toEqual(["Main chat", "New topic"]);
  await act(() => buttons[0]!.click());
  expect(main).toHaveBeenCalledOnce();
  expect(draft).not.toHaveBeenCalled();
  await act(() => buttons[1]!.click());
  expect(draft).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

it("closes an open tab without opening it, never one that waits for the person", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const close = vi.fn(), open = vi.fn();
  await act(() => root.render(<OpenMicoConversations rows={rows} tabIds={["a"]} onOpen={open} onClose={close} />));
  expect(listed(host)).toEqual(["asks", "a"]);
  expect(host.querySelector('[data-close-conversation="asks"]')).toBeNull();
  await act(() => host.querySelector<HTMLButtonElement>('[data-close-conversation="a"]')!.click());
  expect(close).toHaveBeenCalledWith("a");
  expect(open).not.toHaveBeenCalled();
});
