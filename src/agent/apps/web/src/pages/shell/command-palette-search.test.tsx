// @vitest-environment jsdom

import type { Bot, Group, SearchFilter, SearchHit } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act, createRef, Profiler } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

import {
  botRank,
  CommandPalette,
  type CommandPaletteHandle,
  CommandPaletteHost,
  type GlobalSearchPage,
  searchResultTime,
} from "./command-palette";

function bot(id: string, name: string, extra: Partial<Bot> = {}): Bot {
  return { id, name, title: "", description: "", preview: "", color: "#888", status: "idle", ...extra } as Bot;
}

function group(id: string, name: string): Group {
  return { id, name, spaceId: "space", purpose: "", preview: "", archivedAt: null, members: [] } as unknown as Group;
}

const message: SearchHit = {
  kind: "message",
  botId: "bot-ana",
  botName: "Ana",
  title: "Ana",
  snippet: "the launch report is ready",
  messageId: "msg-1",
  seq: 1,
  fromUser: true,
  at: new Date().toISOString(),
};
const file: SearchHit = {
  kind: "file",
  botId: "bot-ana",
  botName: "Ana",
  title: "launch.pdf",
  snippet: "application/pdf",
  artifactId: "file-1",
  messageId: "msg-2",
  seq: 2,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => undefined;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Props = Parameters<typeof CommandPalette>[0];

async function show(props: Partial<Props> = {}) {
  const all: Props = {
    open: true,
    onOpenChange: vi.fn(),
    bots: [bot("bot-ana", "Ana", { title: "Research" }), bot("bot-launch", "Launch helper"), bot("bot-zed", "Zed", { description: "plans the launch" })],
    groups: [group("group-launch", "Launch team")],
    onSelectBot: vi.fn(),
    onSelectGroup: vi.fn(),
    search: vi.fn(async (): Promise<GlobalSearchPage> => ({ hits: [message, file] })),
    onSelectHit: vi.fn(),
    settings: [{ id: "voice", label: "Voice", keywords: "speech audio" }],
    onSelectSetting: vi.fn(),
    actions: [{ id: "new-mico", label: "New Mico", icon: () => null, run: vi.fn() }] as unknown as Props["actions"],
    ...props,
  };
  await act(async () => root.render(<CommandPalette {...all} />));
  return all;
}

function input() {
  return document.querySelector<HTMLInputElement>('[data-testid="command-palette-search"]')!;
}

async function type(text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

function sections() {
  return [...document.querySelectorAll<HTMLElement>('[data-testid^="search-section-"]')].map((section) =>
    section.dataset.testid!.replace("search-section-", ""),
  );
}

function selectedTab() {
  return document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
}

describe("botRank", () => {
  it("orders exact names, prefixes, words, inner matches, titles and descriptions", () => {
    expect(botRank(bot("1", "Launch"), "launch")).toBe(0);
    expect(botRank(bot("1", "Launcher"), "launch")).toBe(1);
    expect(botRank(bot("1", "Big launch"), "launch")).toBe(2);
    expect(botRank(bot("1", "Relaunched"), "launch")).toBe(3);
    expect(botRank(bot("1", "Ana", { title: "Launch lead" }), "launch")).toBe(4);
    expect(botRank(bot("1", "Ana", { description: "launch plans" }), "launch")).toBe(5);
    expect(botRank(bot("1", "Ana"), "launch")).toBeNull();
    expect(botRank(bot("1", "Andrés"), "andres")).toBe(0);
  });
});

describe("searchResultTime", () => {
  it("shows the time today and the date otherwise", () => {
    const now = new Date("2026-12-11T15:00:00");
    expect(searchResultTime(new Date("2026-12-11T09:05:00").toISOString(), now)).toMatch(/09:05/);
    expect(searchResultTime(new Date("2026-03-02T09:05:00").toISOString(), now)).not.toMatch(/09:05/);
    expect(searchResultTime(undefined, now)).toBe("");
    expect(searchResultTime("not a date", now)).toBe("");
  });
});

describe("CommandPalette", () => {
  it("opens on Micos and groups without searching the server", async () => {
    const props = await show();
    expect(sections()).toEqual(["micos", "groups"]);
    expect(props.search).not.toHaveBeenCalled();
    expect(document.body.textContent).toMatch(/(⌘|Ctrl)1/);
  });

  it("finds every kind with text, Micos ranked first, server results after the pause", async () => {
    const props = await show();
    await type("launch");
    expect(props.search).toHaveBeenCalledWith("launch", "all");
    expect(sections()).toEqual(["micos", "groups", "messages", "files"]);
    const micos = document.querySelector('[data-testid="search-section-micos"]')!.textContent!;
    expect(micos.indexOf("Launch helper")).toBeLessThan(micos.indexOf("Zed"));
    expect(document.querySelector('[data-testid="search-section-messages"]')!.textContent).toContain("You");
  });

  it("finds actions and settings by name or keyword", async () => {
    await show({ search: vi.fn(async () => ({ hits: [] })) });
    await type("speech");
    expect(sections()).toEqual(["settings"]);
    await type("new mico");
    expect(sections()).toEqual(["actions"]);
  });

  it("cycles tabs with Tab and Shift+Tab, asking the server for that kind only", async () => {
    const props = await show();
    await type("launch");
    await press("Tab");
    expect(selectedTab()).toBe("Micos");
    expect(sections()).toEqual(["micos"]);
    await press("Tab");
    await press("Tab");
    expect(selectedTab()).toBe("Messages");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(props.search).toHaveBeenLastCalledWith("launch", "messages");
    await press("Tab", { shiftKey: true });
    expect(selectedTab()).toBe("Groups");
  });

  it("lists recent files without text and asks for messages to be typed", async () => {
    const props = await show();
    for (let step = 0; step < 4; step += 1) await press("Tab");
    expect(selectedTab()).toBe("Files");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(props.search).toHaveBeenLastCalledWith("", "files");
    await press("Tab", { shiftKey: true });
    expect(selectedTab()).toBe("Messages");
    expect(document.body.textContent).toContain("Type to search messages");
  });

  it("loads the next page of one kind as the list scrolls to its end", async () => {
    const search = vi.fn(async (_q: string, _filter: SearchFilter, offset?: number): Promise<GlobalSearchPage> =>
      offset ? { hits: [{ ...message, messageId: "msg-9", snippet: "launch again" }], more: false } : { hits: [message], more: true },
    );
    await show({ search });
    await type("launch");
    await press("Tab");
    await press("Tab");
    await press("Tab");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(document.querySelector('[data-testid="search-section-messages"]')!.textContent).toContain("1+");
    const list = document.querySelector<HTMLElement>('[data-testid="command-palette-list"]')!;
    await act(async () => {
      list.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    expect(search).toHaveBeenLastCalledWith("launch", "messages", 1);
    expect(document.querySelector('[data-testid="search-section-messages"]')!.textContent).toContain("launch again");
  });

  it("opens the first result with Enter and the nth with Cmd+n", async () => {
    const props = await show();
    await type("launch");
    await press("Enter");
    expect(props.onSelectBot).toHaveBeenCalledWith("bot-launch");
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    await press("3", { metaKey: true });
    expect(props.onSelectGroup).toHaveBeenCalledWith("group-launch");
  });

  it("opens a message result where it was said", async () => {
    const props = await show();
    await type("report");
    const row = [...document.querySelectorAll<HTMLElement>("[data-search-row]")].find((element) =>
      element.textContent?.includes("the launch report"),
    )!;
    await act(async () => row.click());
    expect(props.onSelectHit).toHaveBeenCalledWith(message);
  });

  it("offers a retry when the server search fails", async () => {
    const search = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ hits: [message] });
    await show({ search });
    await type("report");
    expect(document.body.textContent).toContain("Search failed");
    const retry = [...document.querySelectorAll("button")].find((button) => button.textContent === "Retry")!;
    await act(async () => retry.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(document.body.textContent).not.toContain("Search failed");
    expect(sections()).toContain("messages");
  });

  it("says so when nothing matches", async () => {
    await show({ search: vi.fn(async () => ({ hits: [] })) });
    await type("qwerty");
    expect(document.querySelector('[data-testid="search-empty"]')).not.toBeNull();
  });

  it("mounts only the numbered rows of a large roster until a tab or text asks for more", async () => {
    const bots = Array.from({ length: 200 }, (_, index) => bot(`bot-${index}`, `Mico ${index}`));
    const groups = Array.from({ length: 50 }, (_, index) => group(`group-${index}`, `Team ${index}`));
    const props = await show({ bots, groups });
    const rows = (key: string) => document.querySelectorAll(`[data-testid="search-section-${key}"] [data-search-row]`).length;
    expect(rows("micos")).toBe(9);
    expect(rows("groups")).toBe(5);
    expect(document.querySelector('[data-testid="search-section-micos"]')!.textContent).toContain("200");
    await press("9", { metaKey: true });
    expect(props.onSelectBot).toHaveBeenCalledWith("bot-8");
    await press("Tab");
    expect(rows("micos")).toBe(200);
    await press("Tab");
    expect(rows("groups")).toBe(50);
    await press("Tab", { shiftKey: true });
    await press("Tab", { shiftKey: true });
    await type("Mico 199");
    expect(document.body.textContent).toContain("Mico 199");
  });

  it("numbers groups after a short roster", async () => {
    const groups = Array.from({ length: 20 }, (_, index) => group(`group-${index}`, `Team ${index}`));
    const props = await show({ bots: [bot("bot-ana", "Ana")], groups });
    await press("9", { metaKey: true });
    expect(props.onSelectGroup).toHaveBeenCalledWith("group-7");
  });

  it("never offers the previous answer after the text or tab changes", async () => {
    const search = vi.fn(async (): Promise<GlobalSearchPage> => ({ hits: [message, file] }));
    const props = await show({ search, bots: [], groups: [] });
    await type("launch");
    search.mockImplementation(() => new Promise<GlobalSearchPage>(() => undefined));
    const rows = () => document.querySelectorAll("[data-search-row]").length;
    expect(rows()).toBe(2);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input(), "other");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows()).toBe(0);
    await press("Enter");
    expect(props.onSelectHit).not.toHaveBeenCalled();
    search.mockImplementation(async () => ({ hits: [message, file] }));
    await type("launch");
    expect(rows()).toBe(2);
    search.mockImplementation(() => new Promise<GlobalSearchPage>(() => undefined));
    for (let step = 0; step < 3; step += 1) await press("Tab");
    expect(selectedTab()).toBe("Messages");
    expect(rows()).toBe(0);
    await press("1", { metaKey: true });
    expect(props.onSelectHit).not.toHaveBeenCalled();
  });

  it("opens through its handle without rendering its parent, focused on the input", async () => {
    const ref = createRef<CommandPaletteHandle>();
    let parentRenders = 0;
    function Parent() {
      parentRenders += 1;
      return (
        <>
          <button type="button" onClick={() => ref.current?.open()}>open</button>
          <CommandPaletteHost ref={ref} bots={[bot("bot-ana", "Ana")]} onSelectBot={vi.fn()} />
        </>
      );
    }
    const commits = vi.fn();
    await act(async () => root.render(<Profiler id="palette" onRender={commits}><Parent /></Profiler>));
    expect(input()).toBeNull();
    const trigger = container.querySelector("button")!;
    trigger.focus();
    await act(async () => trigger.click());
    expect(document.activeElement).toBe(input());
    await act(async () => ref.current!.toggle());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(parentRenders).toBe(1);
  });
});
