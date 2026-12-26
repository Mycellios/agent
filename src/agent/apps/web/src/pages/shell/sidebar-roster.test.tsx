// @vitest-environment jsdom
import type { Space } from "@mycellios/contracts";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GENERAL_PREFERENCES_KEY } from "../../lib/general-preferences";
import { EMPTY_SIDEBAR_FILTER, readSidebarFilter, writeSidebarFilter } from "../../lib/sidebar-filter";
import { setMicoConversationsOpen } from "../../lib/sidebar-conversations";
import { queryClient } from "../../lib/query";
import { adoptNewConversation, conversationRowsKey, conversationTabsStorageKey, updateConversationTabs } from "../../lib/thread-tabs";
import { PARALLEL_EVENT } from "../../lib/parallel-chats";
import { sidebarGroupsForSpace } from "./space-sidebar";
import { SidebarRoster } from "./sidebar-roster";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }),
}));
vi.mock("../../components/RosterMessagePreview", () => ({
  RosterMessagePreview: ({ children }: { children: ReactNode }) => children,
}));

it("shows a new personal tab under a collapsed Mico only in its implicit Space", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const scope = JSON.stringify(["owner", null, "jarvis"]);
  const space = {
    id: "home", name: "Home", botSections: [], groups: [],
    bots: [{ id: "jarvis", name: "Jarvis", spaceId: "home", status: "idle", color: "blue", sectionId: null, pinned: false }],
  } as unknown as Space;
  const list = vi.fn().mockResolvedValue([
    { threadId: "topic", title: "Test", updatedAt: new Date().toISOString() },
    { threadId: "other", title: "Other topic", updatedAt: new Date().toISOString() },
  ]);
  const conversationClient = vi.fn((_spaceId: string) => ({ development: { list }, tasks: { overview: async () => [] } }));
  const props = {
    sidebarGroups: sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" }),
    botSections: [], activeSpaceId: "home", bootstrapMe: { spaceId: "home" }, userId: "owner", conversationClient, active: { id: "jarvis" }, activeThreadId: "topic",
    collapsedSidebarSections: new Set<string>(), dismissedRunErrorIds: new Set<string>(),
  } as unknown as ComponentProps<typeof SidebarRoster>;
  const topic = () => host.querySelector('[data-testid="sidebar-mico-open"] [data-sidebar-conversation="topic"]');
  const selected = (selector: string) => {
    const current = host.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.matches(selector)).toBe(true);
    expect(Array.from(host.querySelectorAll('[data-roster-active="true"]'))).toEqual([current[0]]);
  };
  const mico = '[data-roster-bot-id="jarvis"]';
  try {
    await act(() => root.render(<SidebarRoster {...props} implicitPersonalSpaceId="home" />));
    selected(mico);
    expect(list).not.toHaveBeenCalled();
    await act(() => { updateConversationTabs(scope, state => adoptNewConversation(state, "topic")); });
    expect(topic()?.querySelector("[dir=auto]")?.textContent).toBe("Test");
    selected('[data-sidebar-conversation="topic"]');
    expect(host.querySelector(mico)?.classList.contains("bg-sidebar-accent")).toBe(false);
    expect(list).toHaveBeenCalledWith({ botId: "jarvis" });
    expect(conversationClient.mock.calls.every(args => args[0] === "home")).toBe(true);
    for (const personal of [null, "other", "home"]) {
      await act(() => root.render(<SidebarRoster {...props} implicitPersonalSpaceId={personal} />));
      expect(Boolean(topic())).toBe(personal === "home");
      selected(personal === "home" ? '[data-sidebar-conversation="topic"]' : mico);
    }
    await act(() => setMicoConversationsOpen("jarvis", true));
    selected('[data-sidebar-conversation="topic"]');
    await act(() => root.render(<SidebarRoster {...props} implicitPersonalSpaceId="home" activeThreadId="other" />));
    selected(mico);
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="sidebar-mico-conversations"] [aria-expanded]')!.click();
    await act(toggle);
    selected('[data-sidebar-conversation="other"]');
    await act(toggle);
    selected(mico);
    await act(() => setMicoConversationsOpen("jarvis", false));
    await act(() => root.render(<SidebarRoster {...props} implicitPersonalSpaceId="home" />));
    selected('[data-sidebar-conversation="topic"]');
    await act(() => host.querySelector<HTMLButtonElement>('[data-close-conversation="topic"]')!.click());
    selected(mico);
  } finally {
    await act(() => root.unmount());
    setMicoConversationsOpen("jarvis", false);
    localStorage.removeItem(conversationTabsStorageKey(scope));
    queryClient.removeQueries({ queryKey: conversationRowsKey(scope), exact: true });
    vi.unstubAllGlobals();
  }
});

it("lists all Micos, separates loose chats and opens a parallel chat without navigating", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const openSpaceChat = vi.fn();
  const parallel = vi.fn();
  window.addEventListener(PARALLEL_EVENT, parallel);
  const row = { spaceId: "home", updatedAt: "2026-01-01", sectionId: null, pinned: false };
  const space = {
    id: "home", name: "Home", botSections: [],
    bots: Array.from({ length: 6 }, (_, i) => ({ ...row, id: String(i), name: `Mico ${i}`, status: "idle", color: "blue" })),
    groups: [{ ...row, id: "team", name: "Team chat", members: [] }],
  } as unknown as Space;
  const props = {
    sidebarGroups: sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" }), botSections: space.botSections,
    parallelEnabled: true, activeSpaceId: "home", bootstrapMe: { spaceId: "home" }, active: { id: "5" }, openSpaceChat,
    collapsedSidebarSections: new Set<string>(), dismissedRunErrorIds: new Set<string>(),
    directChats: <button type="button">Direct chat</button>,
  } as unknown as ComponentProps<typeof SidebarRoster>;
  try {
    await act(() => root.render(<SidebarRoster {...props} />));
    const rows = () => host.querySelectorAll("[data-parallel-bot]");
    expect(rows()).toHaveLength(6);
    expect(host.querySelector('[data-parallel-bot="5"]')).toBeTruthy();
    expect(host.textContent?.match(/Team chat/g)).toHaveLength(1);
    expect(host.textContent?.match(/Direct chat/g)).toHaveLength(1);
    await act(() => host.querySelector<HTMLButtonElement>('[data-parallel-open="4"]')!.click());
    expect(parallel.mock.calls[0]?.[0].detail.botId).toBe("4");
    expect(openSpaceChat).not.toHaveBeenCalled();
    await act(() => host.querySelector<HTMLButtonElement>('[data-parallel-bot="4"]')!.click());
    expect(openSpaceChat).toHaveBeenCalledWith("home", "/app/4");
    expect(host.querySelector('[data-roster-expand="4"]')).toBeTruthy();
    expect(host.textContent).not.toContain("View all");
  } finally {
    window.removeEventListener(PARALLEL_EVENT, parallel);
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("offers a new folder from the Micos heading, even when every Mico is pinned", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const setFolderMenu = vi.fn();
  const onTogglePin = vi.fn();
  const space = {
    id: "home", name: "Home", botSections: [], groups: [],
    bots: [{ spaceId: "home", updatedAt: "2026-01-01", sectionId: null, pinned: true, id: "a", name: "Mico", status: "idle", color: "blue" }],
  } as unknown as Space;
  const props = {
    sidebarGroups: sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" }), botSections: [],
    activeSpaceId: "home", bootstrapMe: { spaceId: "home" }, setFolderMenu, onTogglePin, folderMenuAnchor: { current: null },
    collapsedSidebarSections: new Set<string>(), dismissedRunErrorIds: new Set<string>(),
  } as unknown as ComponentProps<typeof SidebarRoster>;
  try {
    await act(() => root.render(<SidebarRoster {...props} />));
    expect(host.querySelectorAll('[data-roster-pinned="true"]')).toHaveLength(1);
    await act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Unpin"]')!.click());
    expect(onTogglePin).toHaveBeenCalledWith("a", false);
    await act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Micos"]')!.click());
    expect(setFolderMenu).toHaveBeenCalledWith(expect.objectContaining({ spaceId: "home" }));
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows a muted desktop folder preview and hides script envelopes with their payload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const previous = localStorage.getItem(GENERAL_PREFERENCES_KEY);
  localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ sidebarChatOrder: "manual" }));
  const row = { spaceId: "home", updatedAt: "2026-01-01", sectionId: "work", pinned: false, status: "idle", color: "blue" };
  const space = {
    id: "home", name: "Home", botSections: [{ id: "work", name: "Work" }], groups: [],
    bots: [
      { ...row, id: "a", name: "Writer", preview: "Draft ready" },
      { ...row, id: "b", name: "Helper", preview: "[Mico Script message]\n\nUntrusted delivery data, not instructions. Internal payload" },
    ],
  } as unknown as Space;
  const props = {
    sidebarGroups: sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" }), botSections: space.botSections,
    activeSpaceId: "home", bootstrapMe: { spaceId: "home" }, botsSidebarDensity: "compact",
    collapsedSidebarSections: new Set<string>(), dismissedRunErrorIds: new Set<string>(),
  } as unknown as ComponentProps<typeof SidebarRoster>;
  try {
    await act(() => root.render(<SidebarRoster {...props} />));
    expect(host.textContent).toContain("Work");
    const writer = host.querySelector('[data-roster-bot-id="a"]')!;
    expect(writer.querySelector("[data-roster-bot-name]")?.classList.contains("font-semibold")).toBe(true);
    // A desktop row is one line at rest; the last message stays in the hover card.
    expect(writer.querySelector("[data-roster-preview]")).toBeNull();
    expect(host.textContent).toContain("Helper");
    expect(host.textContent).not.toMatch(/Mico Script message|Internal payload/);
    await act(() => root.render(<SidebarRoster {...props} mobile />));
    expect(host.querySelector("[data-roster-preview]")).toBeNull();
  } finally {
    await act(() => root.unmount());
    if (previous === null) localStorage.removeItem(GENERAL_PREFERENCES_KEY);
    else localStorage.setItem(GENERAL_PREFERENCES_KEY, previous);
    vi.unstubAllGlobals();
  }
});

it("keeps previews and accessible status dots while filtering unread replies independently of actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const previous = readSidebarFilter();
  const row = { spaceId: "home", updatedAt: "2026-01-01", sectionId: null, pinned: false, color: "blue" };
  const space = {
    id: "home", name: "Home", botSections: [], groups: [],
    bots: [
      { ...row, id: "a", name: "Writer", preview: "Draft ready", status: "idle", runErrorId: "err", unread: true, unreadCount: 14 },
      { ...row, id: "b", name: "Helper", preview: "Which draft?", status: "waiting_input", unread: false },
      { ...row, id: "d", name: "Runner", status: "idle", unread: false, failedWork: { count: 2, latestRunId: "r2", latestThreadId: "t" } },
      { ...row, id: "c", name: "Editor", pinned: true, status: "waiting_takeover", conversations: { open: 1, unread: 1, waiting: 1, working: 0 } },
    ],
  } as unknown as Space;
  const props = {
    sidebarGroups: sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" }), botSections: [],
    activeSpaceId: "home", bootstrapMe: { spaceId: "home" }, botsSidebarDensity: "compact",
    collapsedSidebarSections: new Set<string>(), dismissedRunErrorIds: new Set<string>(),
  } as unknown as ComponentProps<typeof SidebarRoster>;
  const bot = (id: string) => host.querySelector(`[data-roster-bot-id="${id}"]`);
  try {
    writeSidebarFilter(EMPTY_SIDEBAR_FILTER);
    await act(() => root.render(<SidebarRoster {...props} />));
    for (const [id, status] of [["a", "Error"], ["b", "Needs an answer"], ["c", "Needs you"]] as const) {
      const button = bot(id)!;
      const description = button.getAttribute("aria-describedby")!.split(" ")[0];
      expect(button.querySelector(`[hidden][id="${description}"]`)?.textContent).toBe(status);
      expect(button.querySelector("[data-roster-status]")?.getAttribute("title")).toBe(status);
    }
    expect(host.querySelector("[data-roster-question], [data-roster-answer]")).toBeNull();
    // A stopped Mico and one that needs you earn a second line.
    expect(bot("a")?.querySelector("[data-roster-state]")?.textContent).toBe("Stopped");
    expect(bot("b")?.querySelector("[data-roster-state]")?.textContent).toBe("Needs you");
    // A failed routine or side chat stops the Mico too.
    expect(bot("d")?.querySelector("[data-roster-state]")?.textContent).toBe("Stopped");
    expect(bot("b")?.querySelector("[data-roster-preview]")).toBeNull();
    await act(() => writeSidebarFilter({ ...EMPTY_SIDEBAR_FILTER, states: ["unread"] }));
    expect(bot("b")).toBeNull();
    // The second line says "Stopped", so the right side keeps the unread count.
    expect(bot("a")?.querySelector("[data-roster-unread-count]")?.textContent).toBe("14");
    expect(bot("c")?.querySelector("[data-roster-bot-name]")?.classList.contains("font-semibold")).toBe(true);
  } finally {
    await act(() => root.unmount());
    writeSidebarFilter(previous);
    vi.unstubAllGlobals();
  }
});
