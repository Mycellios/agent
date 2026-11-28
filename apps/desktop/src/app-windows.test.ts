import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ windows: [] as any[], mainUrl: "https://mycellios.example/agent/app/mico" }));
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      session: { id: "server" }, mainFrame: {}, setWindowOpenHandler: vi.fn(), getURL: () => state.mainUrl,
    });
    show = vi.fn(); focus = vi.fn(); restore = vi.fn();
    getNormalBounds = () => ({ x: 40, y: 50, width: 900, height: 700 });
    constructor(public options: any = {}) { super(); state.windows.push(this); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    destroy() { this.destroyed = true; this.emit("closed"); }
  },
}));
import { BrowserWindow } from "electron";
import {
  appNavigation, HostedAppWindows, hostedAppUrl, openHostedAppArgument, parseOpenHostedAppArgument, restoredBounds,
} from "./app-windows";

const SITE = "6f9b2a1c-0d3e-4f5a-8b7c-9d0e1f2a3b4c";
const target = { account: "owner", space: "space-a", siteId: SITE };
const owner = JSON.stringify(["owner", "space-a"]);
beforeEach(() => { state.windows.length = 0; });

function fixture(now = () => 1_000) {
  const main = new BrowserWindow();
  const saved = new Map<string, any>();
  const options = {
    main: () => main,
    load: vi.fn<(win: BrowserWindow, url: string) => Promise<unknown>>(async () => undefined),
    external: vi.fn(), revealMain: vi.fn(), report: vi.fn(), onEmpty: vi.fn(),
    icon: () => "/icons/app.ico", title: () => "Radar",
    bounds: { get: (key: string) => saved.get(key) ?? null, save: (key: string, value: any) => { saved.set(key, value); } },
    displays: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
    now,
  };
  const windows = new HostedAppWindows(options);
  return { windows, main, options, saved };
}

it("parses only one strict --open-hosted-app argument", () => {
  expect(parseOpenHostedAppArgument(["app.exe", `--open-hosted-app=owner:space-a:${SITE}`])).toEqual(target);
  expect(openHostedAppArgument(target)).toBe(`--open-hosted-app=owner:space-a:${SITE}`);
  for (const argv of [
    [],
    [`--open-hosted-app=owner:space-a:${SITE.toUpperCase()}`],
    [`--open-hosted-app=owner:space-a`],
    [`--open-hosted-app=owner:space-a:${SITE}:extra`],
    [`--open-hosted-app=own er:space-a:${SITE}`],
    [`--open-hosted-app=owner:../x:${SITE}`],
    [`--open-hosted-app=owner:space-a:${SITE}`, `--open-hosted-app=owner:space-b:${SITE}`],
  ]) expect(parseOpenHostedAppArgument(argv)).toBeNull();
});

it("builds the run route on the main server and locks navigation to it", () => {
  const url = hostedAppUrl("https://mycellios.example/agent/app/mico?x=1#y", target);
  expect(url).toBe(`https://mycellios.example/agent/app/run/${SITE}?space=space-a`);
  expect(() => hostedAppUrl("file:///tmp/app", target)).toThrow();
  expect(() => hostedAppUrl("https://user:secret@mycellios.example/app", target)).toThrow();
  expect(appNavigation(url, url)).toBe("allow");
  expect(appNavigation(url, "https://mycellios.example/agent/sign-in?next=x")).toBe("main");
  expect(appNavigation(url, `https://mycellios.example/agent/app/run/${SITE}?space=space-b`)).toBe("main");
  expect(appNavigation(url, "https://elsewhere.example/page")).toBe("external");
  expect(appNavigation(url, "javascript:alert(1)")).toBe("deny");
  expect(appNavigation(url, "file:///etc/passwd")).toBe("deny");
});

it("opens one sandboxed, preload-free window per app on the server session and focuses it again", async () => {
  const { windows, main, options } = fixture();
  windows.account(owner);
  await windows.open(target);
  await windows.open(target);
  expect(state.windows).toHaveLength(2);
  const win = state.windows[1];
  expect(win.options.webPreferences).toEqual({
    session: main.webContents.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
    webviewTag: false, navigateOnDragDrop: false, spellcheck: false,
  });
  expect(win.options.webPreferences.preload).toBeUndefined();
  expect(win.options).toMatchObject({ title: "Radar", icon: "/icons/app.ico", width: 1100, height: 760 });
  expect(options.load).toHaveBeenCalledExactlyOnceWith(win, `https://mycellios.example/agent/app/run/${SITE}?space=space-a`);
  expect(win.focus).toHaveBeenCalledTimes(2);
  await windows.open({ ...target, space: "space-b" });
  expect(state.windows).toHaveLength(3);
});

it("denies popups and sends other pages to the browser or the main window", async () => {
  const { windows, options } = fixture();
  windows.account(owner);
  await windows.open(target);
  const win = state.windows[1];
  const popup = win.webContents.setWindowOpenHandler.mock.calls[0][0];
  expect(popup({ url: "https://elsewhere.example/" })).toEqual({ action: "deny" });
  expect(popup({ url: "file:///etc/passwd" })).toEqual({ action: "deny" });
  expect(options.external).toHaveBeenCalledExactlyOnceWith("https://elsewhere.example/");
  const navigate = (destination: string) => {
    const event = { preventDefault: vi.fn() };
    win.webContents.emit("will-navigate", event, destination);
    return event.preventDefault.mock.calls.length > 0;
  };
  expect(navigate(`https://mycellios.example/agent/app/run/${SITE}?space=space-a`)).toBe(false);
  expect(navigate("https://mycellios.example/agent/app/mico")).toBe(true);
  expect(options.revealMain).toHaveBeenCalledTimes(1);
  const redirect = { preventDefault: vi.fn() };
  win.webContents.emit("will-redirect", redirect, "https://tracker.example/");
  expect(redirect.preventDefault).toHaveBeenCalled();
  expect(options.external).toHaveBeenLastCalledWith("https://tracker.example/");
});

it("remembers size and position per app and drops a position no display shows", async () => {
  const { windows, saved } = fixture();
  windows.account(owner);
  await windows.open(target);
  state.windows[1].emit("close");
  expect(saved.get(JSON.stringify(["owner", "space-a", SITE]))).toEqual({ x: 40, y: 50, width: 900, height: 700 });
  state.windows[1].destroy();
  await windows.open(target);
  expect(state.windows[2].options).toMatchObject({ x: 40, y: 50, width: 900, height: 700 });
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];
  expect(restoredBounds({ x: 5000, y: 50, width: 900, height: 700 }, displays)).toEqual({ width: 900, height: 700 });
  expect(restoredBounds({ width: 10, height: 700 }, displays)).toEqual({ width: 1100, height: 760 });
});

it("closes every app window when the account changes and refuses another account", async () => {
  const { windows } = fixture();
  windows.account(owner);
  await windows.open(target);
  windows.account(JSON.stringify(["owner", "space-b"]));
  expect(state.windows[1].destroyed).toBe(false);
  windows.account(JSON.stringify(["someone", "space-a"]));
  expect(state.windows[1].destroyed).toBe(true);
  await expect(windows.open(target)).rejects.toThrow("account changed");
});

it("routes a shortcut launch only after sign-in and only for that account", async () => {
  let now = 1_000;
  const { windows, options } = fixture(() => now);
  windows.request(target);
  expect(state.windows).toHaveLength(1);
  expect(options.revealMain).toHaveBeenCalledTimes(1);
  windows.account(owner);
  await vi.waitFor(() => expect(state.windows).toHaveLength(2));

  windows.request({ ...target, account: "someone" });
  expect(state.windows).toHaveLength(2);
  expect(options.revealMain).toHaveBeenCalledTimes(2);

  windows.account("");
  windows.request(target);
  now += 6 * 60_000;
  windows.account(owner);
  expect(state.windows).toHaveLength(2);
  expect(() => windows.request({ ...target, siteId: "../x" })).toThrow();
});

it("discards a window whose load fails and reports nothing as open", async () => {
  const { windows, options } = fixture();
  windows.account(owner);
  options.load.mockRejectedValueOnce(new Error("HTTP 404"));
  await expect(windows.open(target)).rejects.toThrow("HTTP 404");
  expect(state.windows[1].destroyed).toBe(true);
  expect(windows.liveWindows()).toHaveLength(0);
  expect(options.onEmpty).toHaveBeenCalledTimes(1);
});
