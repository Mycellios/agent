// @vitest-environment jsdom
import type { Bot, SideThread } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { adeRows, createAdeQueue } from "./ade-conversations";
import { AdeSidebar, AdeViewProvider } from "./ade-sidebar";
import { SidebarViewMenu } from "./sidebar-view-menu";

const list = vi.hoisted(() => vi.fn());
vi.mock("../../lib/rpc", () => ({ rpcForSpace: () => ({ development: { list } }) }));
vi.mock("../../lib/query", () => ({ queryClient: new QueryClient() }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }) }));
vi.mock("@lingui/core/macro", () => ({ t: (parts: TemplateStringsArray) => parts.join("") }));

const bot = (id: string, spaceId = "home") => ({
  id, name: id, spaceId, threadId: "main-" + id, status: "idle", color: "blue",
} as Bot);
const thread = (threadId: string, state: SideThread["state"]): SideThread => ({
  threadId, title: threadId, projectKey: "project:p", taskKey: threadId, state,
});

afterEach(() => { vi.unstubAllGlobals(); list.mockReset(); });

it("keeps project threads once, ignores deletions and never duplicates a side request on the main chat", () => {
  const a = { ...bot("a"), status: "waiting_input", waitingTaskThreadId: "ask" };
  const b = { ...bot("b"), status: "waiting_takeover" };
  const rows = adeRows([a, b], [[thread("ask", "waiting"), thread("ask", "waiting"),
    thread("later", "queued"), { ...thread("deleted", "closed"), deleteAfter: "soon" }],
    [thread("old", "closed"), thread("run", "running")]], [{ id: "p", name: "Studio", conversations: [] }], "Main", "New");
  expect(rows.map(row => [row.threadId, row.section])).toEqual([
    ["main-a", "recent"], ["ask", "waiting"], ["later", "working"],
    ["main-b", "waiting"], ["old", "archived"], ["run", "working"],
  ]);
  expect(rows[1]?.project).toBe("Studio");
});

it("limits reads to two, skips cancelled work and recovers from a failed request", async () => {
  const queue = createAdeQueue();
  const live = new AbortController(), cancelled = new AbortController();
  const starts: number[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const jobs = [0, 1, 2, 3, 4].map(id => queue(id === 2 ? cancelled.signal : live.signal, async () => {
    starts.push(id);
    await hold;
    if (id === 0) throw Error("offline");
  }));
  await Promise.resolve();
  expect(starts).toEqual([0, 1]);
  cancelled.abort();
  release();
  const results = await Promise.allSettled(jobs);
  expect(results.map(item => item.status)).toEqual(["rejected", "fulfilled", "rejected", "fulfilled", "fulfilled"]);
  expect(starts.sort()).toEqual([0, 1, 3, 4]);
});

it("keeps status reads dormant until the view menu opens", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(<SidebarViewMenu folders={[]} hasUnread={false} onMarkAllRead={vi.fn()}
      conversations={{ userId: "owner", spaceId: "home", bots: [bot("a")], projects: [], onOpen: vi.fn() }} />));
    expect(host.querySelector('[data-testid="sidebar-view-menu"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(list).not.toHaveBeenCalled();
  } finally {
    await act(() => root.unmount());
  }
});

it("uses only current Space Micos, follows main and task routes and isolates account data", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const onOpen = vi.fn(), onSelect = vi.fn();
  list.mockResolvedValueOnce([thread("ask/1", "waiting"), thread("old", "closed")]).mockResolvedValue([]);
  const render = (owner: string, activeThreadId?: string) => <QueryClientProvider client={client}>
    <AdeViewProvider><AdeSidebar onSelect={onSelect} userId={owner} spaceId="home" bots={[bot("a"), bot("other", "away")]}
      projects={[{ id: "p", name: "Studio", conversations: [] }]} activeBotId="a" activeThreadId={activeThreadId} onOpen={onOpen} /></AdeViewProvider>
  </QueryClientProvider>;
  try {
    await act(async () => root.render(render("owner")));
    await act(async () => { await vi.waitFor(() => expect(client.isFetching()).toBe(0)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ botId: "a" }, expect.anything());
    expect(host.querySelector("[aria-current]")?.getAttribute("data-ade-thread")).toBe("main-a");
    expect(host.querySelector('[data-ade-thread="old"]')).toBeNull();
    await act(() => host.querySelector<HTMLButtonElement>('[data-ade-thread="ask/1"]')!.click());
    expect(onOpen).toHaveBeenCalledWith("home", "/app/a?task=ask%2F1");
    await act(() => root.render(render("owner", "ask/1")));
    await act(() => host.querySelector<HTMLButtonElement>('[data-ade-thread="main-a"]')!.click());
    expect(onOpen).toHaveBeenLastCalledWith("home", "/app/a");
    const input = host.querySelector("input")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "studio");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('[data-ade-thread="old"]')).toBeTruthy();
    expect(host.querySelector('[data-ade-thread="main-a"]')).toBeNull();
    await act(() => host.querySelector<HTMLButtonElement>('[data-ade-thread="ask/1"]')!.click());
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onOpen).toHaveBeenCalledTimes(2);
    await act(() => root.render(render("another")));
    expect(host.textContent).not.toContain("ask/1");
  } finally {
    await act(() => root.unmount());
    client.clear();
  }
});

it("keeps search, folded groups and pagination across thread remounts only in the same account and Space", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const rows = [thread("ask", "waiting"), ...Array.from({ length: 42 }, (_, i) => thread("item-" + i, "running"))];
  const render = (route: string, userId = "owner", spaceId = "home") => {
    client.setQueryData(["ade-conversations", userId, spaceId, "a", undefined], rows);
    return act(() => root.render(<QueryClientProvider client={client}><AdeViewProvider>
      <AdeSidebar key={route} userId={userId} spaceId={spaceId} bots={[bot("a", spaceId)]}
        projects={[]} activeBotId="a" activeThreadId={route} onOpen={vi.fn()} />
    </AdeViewProvider></QueryClientProvider>));
  };
  const search = (value: string) => act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await render("item-0");
    await act(() => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    expect(host.querySelector('[data-ade-thread="item-41"]')).toBeNull();
    await act(() => host.querySelectorAll("section")[1]!.querySelectorAll("button").item(41).click());
    await search("item");
    await render("item-1");
    expect(host.querySelector("input")!.value).toBe("item");
    expect(host.querySelector('[data-ade-thread="item-41"]')).toBeTruthy();
    await search("");
    expect(host.querySelector('[data-ade-thread="ask"]')).toBeNull();
    await search("private");
    await render("item-2", "owner", "away");
    expect(host.querySelector("input")!.value).toBe("");
    expect(host.querySelector('[data-ade-thread="ask"]')).toBeTruthy();
    expect(host.querySelector('[data-ade-thread="item-41"]')).toBeNull();
    await search("private");
    await render("item-3", "another", "away");
    expect(host.querySelector("input")!.value).toBe("");
  } finally {
    await act(() => root.unmount());
    client.clear();
  }
});

it("keeps the last list during a revision refresh only for the same account, Space and Mico", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  client.setQueryData(["ade-conversations", "owner", "home", "a", "v1"], [thread("previous", "waiting")]);
  let finish!: (rows: SideThread[]) => void;
  list.mockReturnValue(new Promise<SideThread[]>(resolve => { finish = resolve; }));
  const render = (userId: string, spaceId: string, id: string, revision: string) => act(async () => {
    root.render(<QueryClientProvider client={client}><AdeViewProvider>
      <AdeSidebar userId={userId} spaceId={spaceId} bots={[{ ...bot(id, spaceId),
        conversations: { revision, open: 1, unread: 0, waiting: 1, working: 0 } }]} projects={[]} onOpen={vi.fn()} />
    </AdeViewProvider></QueryClientProvider>);
  });
  try {
    await render("owner", "home", "a", "v1");
    await render("owner", "home", "a", "v2");
    expect(list).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("previous");
    await render("owner", "home", "b", "v2");
    expect(host.textContent).not.toContain("previous");
    await render("owner", "away", "a", "v2");
    expect(host.textContent).not.toContain("previous");
    await render("other", "home", "a", "v2");
    expect(host.textContent).not.toContain("previous");
    await render("owner", "home", "a", "v2");
    expect(host.textContent).toContain("previous");
    await act(async () => {
      finish([thread("updated", "waiting")]);
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    });
    expect(host.textContent).toContain("updated");
    expect(host.textContent).not.toContain("previous");
  } finally {
    await act(() => root.unmount());
    client.clear();
  }
});
