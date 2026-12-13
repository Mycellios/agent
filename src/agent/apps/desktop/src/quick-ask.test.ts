import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ windows: [] as MockWindow[] }));

vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    destroyed = false;
    visible = false;
    webContents = Object.assign(new EventEmitter(), {
      session: { id: "server" },
      mainFrame: { id: "main" },
      setWindowOpenHandler: vi.fn(),
      getURL: () => "https://mycellios.example/agent/app/mico?secret=unused",
      focus: vi.fn(),
    });
    show = vi.fn(() => { this.visible = true; });
    hide = vi.fn(() => { this.visible = false; });
    focus = vi.fn();
    setBounds = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    constructor(public options: MockWindow["options"]) {
      super();
      state.windows.push(this as unknown as MockWindow);
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  },
}));

type MockWindow = EventEmitter & {
  destroyed: boolean;
  visible: boolean;
  options: { webPreferences: Record<string, unknown> };
  webContents: EventEmitter & {
    session: object;
    mainFrame: object;
    getURL: () => string;
    focus: ReturnType<typeof vi.fn>;
    setWindowOpenHandler: ReturnType<typeof vi.fn>;
  };
  show: ReturnType<typeof vi.fn>;
  hide: ReturnType<typeof vi.fn>;
  setBounds: ReturnType<typeof vi.fn>;
  setAlwaysOnTop: ReturnType<typeof vi.fn>;
  isDestroyed: () => boolean;
  isVisible: () => boolean;
  destroy: () => void;
};

import { BrowserWindow } from "electron";
import { QuickAsk, quickAskSpace, quickAskUrl, registerQuickAskShortcut } from "./quick-ask";

beforeEach(() => {
  state.windows.length = 0;
});

function host(scope = JSON.stringify(["user", "space-a"])) {
  const main = new BrowserWindow({}) as unknown as MockWindow;
  let currentScope = scope;
  let now = 1_000;
  const options = {
    main: () => main as never,
    scope: () => currentScope,
    load: vi.fn(async () => undefined),
    reveal: vi.fn(),
    revealMain: vi.fn(),
    external: vi.fn(),
    focusApp: vi.fn(),
    now: () => now,
    display: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
  };
  const ask = new QuickAsk(options);
  return {
    ...options, ask, main,
    setNow: (value: number) => { now = value; },
    setScope: (value: string) => { currentScope = value; },
  };
}

it("keeps the server prefix and the open Mico without copying the page query", () => {
  expect(quickAskUrl("https://mycellios.example/agent/app/mico?secret=unused#part")).toBe(
    "https://mycellios.example/agent/quick-ask?bot=mico",
  );
  expect(quickAskUrl("https://mycellios.example/agent/app/artifacts")).toBe("https://mycellios.example/agent/quick-ask");
  expect(quickAskUrl("https://mycellios.example/app")).toBe("https://mycellios.example/quick-ask");
  expect(() => quickAskUrl("https://mycellios.example/dashboard")).toThrow();
  expect(() => quickAskUrl("file:///tmp/app")).toThrow();
  expect(() => quickAskUrl("https://user:secret@mycellios.example/app")).toThrow();
});

it("reads only a valid Space from the main window's scope", () => {
  expect(quickAskSpace(JSON.stringify(["user", "space-a"]))).toBe("space-a");
  expect(quickAskSpace(JSON.stringify(["user", null]))).toBeNull();
  expect(quickAskSpace(JSON.stringify(["user", "../other"]))).toBeNull();
  expect(quickAskSpace("")).toBeNull();
});

it("registers one global shortcut and replaces a previous registration", () => {
  const shortcuts = { register: vi.fn(() => true), unregister: vi.fn() };
  const onPress = vi.fn();
  expect(registerQuickAskShortcut(shortcuts, onPress)).toBe(true);
  expect(shortcuts.unregister).toHaveBeenCalledWith("CommandOrControl+Shift+Space");
  expect(shortcuts.register).toHaveBeenCalledWith("CommandOrControl+Shift+Space", onPress);
});

it("opens one sandboxed always-on-top prompt in the main window's Space and hides it when focus leaves", async () => {
  const { ask, main, load, focusApp, setNow } = host();
  ask.toggle();
  const win = state.windows[1]!;
  await vi.waitFor(() => expect(win.show).toHaveBeenCalled());
  expect(load).toHaveBeenCalledWith(win, "https://mycellios.example/agent/quick-ask?bot=mico");
  expect(win.options.webPreferences).toMatchObject({
    session: main.webContents.session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    additionalArguments: ["--mycellios-quick-ask-space=space-a"],
  });
  expect(String(win.options.webPreferences.preload)).toContain("quick-ask-preload.cjs");
  expect(focusApp).toHaveBeenCalled();
  expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
  expect(win.setBounds).toHaveBeenCalledWith({ x: 400, y: 225, width: 640, height: 220 });
  setNow(1_200);
  win.emit("blur");
  expect(win.hide).not.toHaveBeenCalled();
  setNow(1_800);
  win.emit("blur");
  expect(win.hide).toHaveBeenCalledTimes(1);
  ask.toggle();
  await vi.waitFor(() => expect(win.show).toHaveBeenCalledTimes(2));
  expect(state.windows).toHaveLength(2);
  ask.toggle();
  expect(win.hide).toHaveBeenCalledTimes(2);
});

it("replaces the prompt when the main window changes Space and closes it with the main window", async () => {
  const { ask, main, setScope } = host();
  ask.toggle();
  const first = state.windows[1]!;
  await vi.waitFor(() => expect(first.show).toHaveBeenCalled());
  first.hide();
  setScope(JSON.stringify(["user", "space-b"]));
  ask.toggle();
  await vi.waitFor(() => expect(state.windows).toHaveLength(3));
  expect(first.destroyed).toBe(true);
  const second = state.windows[2]!;
  expect(second.options.webPreferences.additionalArguments).toEqual(["--mycellios-quick-ask-space=space-b"]);
  main.destroy();
  expect(second.destroyed).toBe(true);
});

it("accepts replies only from its own prompt and shows the asked Mico in the main window", async () => {
  const { ask, reveal, external, load, main, revealMain } = host();
  ask.toggle();
  const win = state.windows[1]!;
  await vi.waitFor(() => expect(win.show).toHaveBeenCalled());
  expect(() => ask.closeFrom({} as never, null)).toThrow("Untrusted");
  await expect(ask.sent({} as never, null, "mico")).rejects.toThrow("Untrusted");
  await expect(ask.sent(win.webContents as never, win.webContents.mainFrame as never, "../admin")).rejects.toThrow();
  ask.closeFrom(win.webContents as never, win.webContents.mainFrame as never);
  expect(win.hide).toHaveBeenCalled();
  await ask.sent(win.webContents as never, win.webContents.mainFrame as never, "mico");
  expect(reveal).toHaveBeenCalledWith({ scope: JSON.stringify(["user", "space-a"]), botId: "mico" });
  expect(load).not.toHaveBeenCalledWith(main, expect.anything());
  expect(revealMain).not.toHaveBeenCalled();
  const preventDefault = vi.fn();
  win.webContents.emit("will-navigate", { preventDefault }, "https://other.example/phish");
  expect(preventDefault).toHaveBeenCalled();
  expect(external).toHaveBeenCalledWith("https://other.example/phish");
});

it("opens the Mico by address when the main window has not published a Space", async () => {
  const { ask, reveal, load, main, revealMain } = host("");
  ask.toggle();
  const win = state.windows[1]!;
  await vi.waitFor(() => expect(win.show).toHaveBeenCalled());
  expect(win.options.webPreferences.additionalArguments).toEqual([]);
  await ask.sent(win.webContents as never, win.webContents.mainFrame as never, "mico");
  expect(reveal).not.toHaveBeenCalled();
  expect(revealMain).toHaveBeenCalled();
  expect(load).toHaveBeenCalledWith(main, "https://mycellios.example/agent/app/mico");
});

it("raises the main window instead when it is not showing Mycellios", async () => {
  const { ask, main, revealMain } = host();
  main.webContents.getURL = () => "https://www.mycellios.com/dashboard";
  ask.toggle();
  await vi.waitFor(() => expect(revealMain).toHaveBeenCalled());
  expect(state.windows).toHaveLength(1);
});
