// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }),
}));
vi.mock("@lingui/core/macro", () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }));
import { HoverConversations, PendingMicoConversations, SidebarMicoConversations } from "./SidebarMicoConversations";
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
  it("lists only the live ones, then View all and Show less", async () => {
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host); roots.push(root);
    const open = vi.fn(), toggle = vi.fn();
    await act(() => root.render(<SidebarMicoConversations rows={rows} all={false} onToggleAll={toggle} activeThreadId="b" onOpen={open} />));
    expect(listed(host)).toEqual(["b", "asks"]);
    expect(host.querySelector('[data-sidebar-conversation="b"]')?.getAttribute("aria-current")).toBe("page");
    const more = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "View all (6)")!;
    await act(() => more.click());
    expect(toggle).toHaveBeenCalled();
    await act(() => root.render(<SidebarMicoConversations rows={rows} all onToggleAll={toggle} onOpen={open} />));
    expect(listed(host)).toEqual(["asks", "a", "b", "c", "d", "e"]);
    expect(Array.from(host.querySelectorAll("button")).some(button => button.textContent === "Show less")).toBe(true);
    await act(() => host.querySelector<HTMLButtonElement>('[data-sidebar-conversation="asks"]')!.click());
    expect(open).toHaveBeenCalledWith("asks");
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

it("lists what still asks something of the person: two, then the rest, each with Done", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const done = vi.fn(), open = vi.fn();
  const pending: ConversationRow[] = [
    { threadId: "read", title: "Read", state: "idle", updatedAt: at(1) },
    { threadId: "new", title: "New reply", state: "idle", unread: true, updatedAt: at(2) },
    { threadId: "asks", title: "Asks", state: "waiting", updatedAt: at(50) },
    { threadId: "old", title: "Old reply", state: "idle", unread: true, updatedAt: at(90) },
    { threadId: "gone", title: "Archived", state: "closed", archived: true, unread: true, updatedAt: at(3) },
  ];
  await act(() => root.render(<PendingMicoConversations rows={pending} onOpen={open} onDone={done} />));
  expect(listed(host)).toEqual(["asks", "new"]);
  await act(() => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "1 more")!.click());
  expect(listed(host)).toEqual(["asks", "new", "old"]);
  await act(() => host.querySelector<HTMLButtonElement>('[data-pending-done="new"]')!.click());
  expect(done).toHaveBeenCalledWith("new");
  expect(open).not.toHaveBeenCalled();
});
