import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The extension is plain JavaScript without declarations.
import * as scope from "../../../apps/browser-extension/panel-scope.js";

type Options = { tabId?: number; path?: string; enabled?: boolean };

// A small model of Chrome's side panel options: the shared (window) options plus per-tab
// overrides, and the persisted toolbar behavior. Every call is logged in the order it was sent.
function fakeChrome(tabIds: number[], openOnClick: boolean) {
  const calls: Array<[string, unknown]> = [];
  const shared = { path: "sidepanel.html", enabled: true };
  const perTab = new Map<number, { path: string; enabled: boolean }>();
  let behavior = openOnClick;
  const sidePanel = {
    setOptions: vi.fn(async (options: Options) => {
      calls.push(["setOptions", options]);
      const { tabId, ...rest } = options;
      if (tabId === undefined) Object.assign(shared, rest);
      else perTab.set(tabId, { ...(perTab.get(tabId) ?? shared), ...rest });
    }),
    getOptions: vi.fn(async ({ tabId }: { tabId?: number }) =>
      tabId !== undefined && perTab.has(tabId) ? { ...perTab.get(tabId) } : { ...shared },
    ),
    open: vi.fn(async (options: unknown) => {
      calls.push(["open", options]);
    }),
    close: vi.fn(async () => {}),
    setPanelBehavior: vi.fn(
      async ({ openPanelOnActionClick }: { openPanelOnActionClick: boolean }) => {
        calls.push(["setPanelBehavior", openPanelOnActionClick]);
        behavior = openPanelOnActionClick;
      },
    ),
    getPanelBehavior: vi.fn(async () => ({ openPanelOnActionClick: behavior })),
  };
  const chrome = {
    sidePanel,
    tabs: { query: vi.fn(async () => tabIds.map((id) => ({ id }))) },
  };
  return { chrome, calls, shared, perTab, behavior: () => behavior };
}

describe("the Chrome panel scope", () => {
  let fake: ReturnType<typeof fakeChrome>;

  beforeEach(() => {
    fake = fakeChrome([1, 2, 3], true);
    vi.stubGlobal("chrome", fake.chrome);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers the choice only where Chrome can close a panel", () => {
    expect(scope.supportsPanelScope()).toBe(true);
    vi.stubGlobal("chrome", { sidePanel: { ...fake.chrome.sidePanel, close: undefined } });
    expect(scope.supportsPanelScope()).toBe(false);
    expect(scope.panelScopeOf("#tab")).toBe("tab");
    expect(scope.panelScopeOf("")).toBe("window");
  });

  it("keeps the window panel on install and on Chrome versions without the choice", async () => {
    fake = fakeChrome([], false);
    vi.stubGlobal("chrome", fake.chrome);
    await scope.configurePanel("install");
    expect(fake.behavior()).toBe(true);
    expect(fake.shared.enabled).toBe(true);
    expect(await scope.savedPanelScope()).toBe("window");

    fake = fakeChrome([], false);
    vi.stubGlobal("chrome", {
      ...fake.chrome,
      sidePanel: { ...fake.chrome.sidePanel, close: undefined },
    });
    await scope.configurePanel("startup");
    expect(fake.behavior()).toBe(true);
  });

  it("keeps a saved tab scope across updates and restarts", async () => {
    fake = fakeChrome([], false);
    vi.stubGlobal("chrome", fake.chrome);
    await scope.configurePanel("update");
    expect(fake.behavior()).toBe(false);
    expect(fake.shared.enabled).toBe(false);
    await scope.configurePanel("startup");
    expect(await scope.savedPanelScope()).toBe("tab");
  });

  it("sends every call before the first await, pinning the tab before hiding the shared panel", () => {
    const moved = scope.movePanel("tab", 2, 9);
    // All calls are already sent synchronously, inside the user gesture.
    expect(fake.calls).toEqual([
      ["setOptions", { tabId: 2, path: "sidepanel.html#tab", enabled: true }],
      ["setOptions", { enabled: false }],
      ["setPanelBehavior", false],
      ["open", { tabId: 2, windowId: 9 }],
    ]);
    return moved;
  });

  it("enables the shared panel before giving the pinned tab the shared path back", async () => {
    await scope.movePanel("tab", 2, 9);
    fake.calls.length = 0;
    await scope.movePanel("window", 2, 9);
    expect(fake.calls).toEqual([
      ["setOptions", { enabled: true }],
      ["setOptions", { tabId: 2, path: "sidepanel.html", enabled: true }],
      ["setPanelBehavior", true],
      ["open", { windowId: 9 }],
    ]);
    expect(await scope.savedPanelScope()).toBe("window");
  });

  it("restores the options without opening a panel", async () => {
    await scope.restorePanel("window", 2);
    expect(fake.calls.some(([name]) => name === "open")).toBe(false);
    expect(fake.shared.enabled).toBe(true);
    expect(fake.behavior()).toBe(true);
  });

  it("leaves a tab panel only on its own tab and gives every tab the shared panel back", async () => {
    await scope.movePanel("tab", 1, 9);
    await scope.movePanel("tab", 2, 9);
    await scope.settleOtherTabs("tab", 2);
    expect(fake.perTab.get(1)?.enabled).toBe(false);
    expect(fake.perTab.get(2)).toEqual({ path: "sidepanel.html#tab", enabled: true });
    expect(fake.perTab.has(3)).toBe(false);

    await scope.movePanel("window", 2, 9);
    await scope.settleOtherTabs("window");
    for (const id of [1, 2]) {
      expect(fake.perTab.get(id)).toEqual({ path: "sidepanel.html", enabled: true });
    }
    expect(fake.perTab.has(3)).toBe(false);
  });

  it("skips a tab that closes while it is settled", async () => {
    fake.chrome.sidePanel.getOptions.mockRejectedValueOnce(new Error("No tab with id: 1"));
    await scope.movePanel("tab", 3, 9);
    await expect(scope.settleOtherTabs("tab", 3)).resolves.toBeUndefined();
  });
});
