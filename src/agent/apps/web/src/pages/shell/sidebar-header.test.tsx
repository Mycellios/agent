// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { EMPTY_SIDEBAR_FILTER, readSidebarFilter, writeSidebarFilter } from "../../lib/sidebar-filter";
import { SidebarHeader, useNewChatHotkey } from "./sidebar-header";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray | { message: string }) => "message" in parts ? parts.message : parts.join("") }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function Probe({ ready, onNewChat }: { ready: boolean; onNewChat: () => void }) {
  useNewChatHotkey(ready, onNewChat);
  return null;
}

it("starts one chat per Cmd/Ctrl-N, keeping a press made before the first data arrives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onNewChat = vi.fn();
  const press = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { key: "n", ctrlKey: true, cancelable: true, ...init });
  try {
    await act(async () => root.render(<Probe ready={false} onNewChat={onNewChat} />));
    const early = press({});
    await act(async () => window.dispatchEvent(early));
    expect(early.defaultPrevented).toBe(true);
    expect(onNewChat).not.toHaveBeenCalled();
    await act(async () => root.render(<Probe ready onNewChat={onNewChat} />));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(press({ shiftKey: true })));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(press({ ctrlKey: false, metaKey: true })));
    expect(onNewChat).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("places the shared unread filter and status search below the single desktop create button", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const noop = () => undefined;
  const previous = readSidebarFilter();
  const scoped = { ...EMPTY_SIDEBAR_FILTER, folders: ["work"] };
  writeSidebarFilter(scoped);
  const header = (mini: boolean) => (
    <SidebarHeader mini={mini} search={<button aria-label="Search">Search</button>} statusFilter={<span data-status-search />}
      onNewChat={noop} createMenuOpen={false} setCreateMenuOpen={noop} activityMode={false}
      toggleActivityMode={noop} setBotsSidebarCollapsedPref={noop} setMobileSidebarOpen={noop}
      setPanel={noop} setCreateBotOpen={noop}
      history={{ canBack: true, canForward: false, back: noop, forward: noop }} />
  );
  try {
    await act(() => root.render(header(false)));
    const search = host.querySelector('[data-testid="sidebar-search-row"]')!;
    expect(host.querySelectorAll('[data-testid="create-menu-trigger"]')).toHaveLength(1);
    expect(search.querySelector('[data-testid="create-menu-trigger"]')).toBeTruthy();
    const topbar = host.querySelector('[data-testid="sidebar-topbar"]')!;
    expect(topbar.contains(search)).toBe(true);
    expect(Array.from(topbar.querySelectorAll("button"), button => button.getAttribute("aria-label")))
      .toEqual(["Back", "Forward", "Search", "Create", "Close navigation"]);
    const filters = topbar.nextElementSibling!;
    expect(filters.querySelector("[data-status-search]")).toBeTruthy();
    const all = filters.querySelectorAll("button")[0]!;
    const unread = filters.querySelectorAll("button")[1]!;
    expect([all.textContent, unread.textContent]).toEqual(["All", "Unread"]);
    await act(() => unread.click());
    expect(readSidebarFilter()).toEqual({ ...scoped, states: ["unread"] });
    expect(unread.getAttribute("aria-pressed")).toBe("true");
    await act(() => all.click());
    expect(readSidebarFilter()).toEqual(scoped);
    expect(all.getAttribute("aria-pressed")).toBe("true");
    await act(() => root.render(header(true)));
    expect(host.querySelector(".rk-sidebar-compact")).toBeNull();
    expect(host.querySelector('[data-testid="sidebar-search-row"]')).toBeNull();
    expect(host.querySelector('[data-testid="sidebar-chat-filters"]')).toBeNull();
    vi.stubGlobal("mycelliosDesktop", { platform: "darwin" });
    await act(() => root.render(header(false)));
    const drag = host.querySelector('[data-testid="sidebar-topbar"].app-drag')!;
    expect(drag.nextElementSibling?.getAttribute("data-testid")).toBe("sidebar-search-row");
    expect(host.querySelector(".rk-sidebar-compact")).toBeNull();
  } finally {
    await act(() => root.unmount());
    writeSidebarFilter(previous);
  }
});

it("shows the current mobile server and keeps its management actions in the picker", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const noop = () => undefined;
  const list = vi.fn().mockResolvedValue({
    current: "https://one.test",
    servers: [{ name: "Current team", serverUrl: "https://one.test" }, { name: "Other team", serverUrl: "https://two.test" }],
  });
  vi.stubGlobal("mycelliosDesktop", { platform: "linux", servers: { list } });
  try {
    await act(() => root.render(<SidebarHeader mobileMenu={<span />} onOpenNavigation={noop}
      onNewChat={noop} createMenuOpen={false} setCreateMenuOpen={noop} activityMode={false}
      toggleActivityMode={noop} setBotsSidebarCollapsedPref={noop} setMobileSidebarOpen={noop}
      setPanel={noop} setCreateBotOpen={noop}
      history={{ canBack: false, canForward: false, back: noop, forward: noop }} />));
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="mobile-server-trigger"]')!;
    expect(trigger.textContent).toContain("Current team");
    expect(document.body.textContent).not.toMatch(/Other team|Add a server|Server settings/);
    await act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("Other team");
    expect(document.body.textContent).toContain("Add a server");
    expect(document.body.textContent).toContain("Server settings");
    await act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
