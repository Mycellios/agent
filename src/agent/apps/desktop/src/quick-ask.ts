import path from "node:path";
import type { WebContents, WebFrameMain } from "electron";
import { BrowserWindow } from "electron";
import type { FloatingChatTarget } from "./floating-chats.js";
import { floatingChatUrl } from "./floating-chats.js";

export const QUICK_ASK_ACCELERATOR = "CommandOrControl+Shift+Space";
const WIDTH = 640;
const HEIGHT = 220;
const BLUR_GRACE_MS = 500;
const ID = /^[a-zA-Z0-9_-]{1,160}$/;
const RESERVED_APP_SEGMENTS = new Set(["artifacts", "board", "g", "run"]);

/** The quick ask page on the main window's server, keeping its base path and open Mico. */
export function quickAskUrl(base: string): string {
  const url = new URL(base);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid chat server");
  }
  const app = /\/app(?:\/|$)/.exec(url.pathname);
  if (!app) throw new Error("The main window is not showing Mycellios");
  const prefix = url.pathname.slice(0, app.index);
  const segment = /\/app\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  const botId = segment && !RESERVED_APP_SEGMENTS.has(segment) && ID.test(segment) ? segment : "";
  url.pathname = `${prefix}/quick-ask`;
  url.search = botId ? `bot=${botId}` : "";
  url.hash = "";
  return url.href;
}

/** The Space the quick ask window is pinned to, from the main window's account scope. */
export function quickAskSpace(scope: string): string | null {
  if (!scope) return null;
  const parsed: unknown = JSON.parse(scope);
  return Array.isArray(parsed) && typeof parsed[1] === "string" && ID.test(parsed[1]) ? parsed[1] : null;
}

export function registerQuickAskShortcut(
  shortcuts: {
    register: (accelerator: string, callback: () => void) => boolean;
    unregister: (accelerator: string) => void;
  },
  onPress: () => void,
): boolean {
  shortcuts.unregister(QUICK_ASK_ACCELERATOR);
  return shortcuts.register(QUICK_ASK_ACCELERATOR, onPress);
}

/**
 * A small always-on-top prompt opened by a global shortcut. It shares the main
 * window's session and Space; the answer stays in that Mico's normal chat.
 */
export class QuickAsk {
  private window: BrowserWindow | null = null;
  private key = "";
  private shownAt = 0;

  constructor(
    private readonly options: {
      main: () => BrowserWindow | null;
      /** The main window's current `[userId, spaceId]` scope, or "" before it is known. */
      scope: () => string;
      load: (win: BrowserWindow, url: string) => Promise<unknown>;
      /** Shows a Mico's chat in the main window. */
      reveal: (target: FloatingChatTarget) => void;
      /** Raises the main or setup window when no conversation can be offered. */
      revealMain: () => void;
      external: (url: string) => void;
      focusApp: () => void;
      now: () => number;
      display: () => { x: number; y: number; width: number; height: number };
    },
  ) {}

  toggle(): void {
    const current = this.window;
    if (current && !current.isDestroyed() && current.isVisible()) {
      current.hide();
      return;
    }
    void this.open().catch(() => this.options.revealMain());
  }

  private async open(): Promise<void> {
    const main = this.options.main();
    if (!main || main.isDestroyed()) {
      this.options.revealMain();
      return;
    }
    const target = quickAskUrl(main.webContents.getURL());
    const scope = this.options.scope();
    const spaceId = quickAskSpace(scope);
    const key = JSON.stringify([new URL(target).origin, scope]);
    // Another server, account or Space needs a fresh renderer with its own pinned Space.
    if (this.key !== key) this.reset();
    if (!this.window || this.window.isDestroyed()) this.window = this.create(main, target, spaceId);
    this.key = key;
    const win = this.window;
    this.place(win);
    try {
      await this.options.load(win, target);
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
    if (win.isDestroyed() || this.window !== win) return;
    this.shownAt = this.options.now();
    this.options.focusApp();
    win.show();
    win.focus();
    win.webContents.focus();
  }

  private create(main: BrowserWindow, target: string, spaceId: string | null): BrowserWindow {
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: "Quick Ask",
      webPreferences: {
        preload: path.join(import.meta.dirname, "quick-ask-preload.cjs"),
        session: main.webContents.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        additionalArguments: spaceId ? [`--mycellios-quick-ask-space=${spaceId}`] : [],
      },
    });
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.on("blur", () => {
      if (win.isDestroyed() || this.shownAt === 0 || this.options.now() - this.shownAt <= BLUR_GRACE_MS) return;
      win.hide();
    });
    win.webContents.on("render-process-gone", () => {
      if (!win.isDestroyed()) win.destroy();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      this.options.external(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, destination) => {
      let sameOrigin = false;
      try {
        sameOrigin = new URL(destination).origin === new URL(target).origin;
      } catch {
        sameOrigin = false;
      }
      if (sameOrigin) return;
      event.preventDefault();
      this.options.external(destination);
    });
    win.on("closed", () => {
      if (this.window === win) {
        this.window = null;
        this.key = "";
      }
    });
    // A hidden prompt must not keep the app alive after its main window closes.
    main.once("closed", () => {
      if (this.window === win) this.reset();
    });
    return win;
  }

  private place(win: BrowserWindow): void {
    const area = this.options.display();
    win.setBounds({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: Math.round(area.y + area.height / 4),
      width: WIDTH,
      height: HEIGHT,
    });
  }

  private owned(sender: WebContents, frame: WebFrameMain | null): BrowserWindow {
    const win = this.window;
    if (!win || win.isDestroyed() || win.webContents !== sender || frame !== win.webContents.mainFrame) {
      throw new Error("Untrusted quick ask window");
    }
    return win;
  }

  closeFrom(sender: WebContents, frame: WebFrameMain | null): void {
    this.owned(sender, frame).hide();
  }

  /** The prompt delivered its question; show that Mico's chat in the main window. */
  async sent(sender: WebContents, frame: WebFrameMain | null, botId: unknown): Promise<void> {
    const win = this.owned(sender, frame);
    if (typeof botId !== "string" || !ID.test(botId)) throw new Error("Invalid Mico");
    const main = this.options.main();
    if (!main || main.isDestroyed()) throw new Error("Open the main Mycellios window first");
    win.hide();
    const scope = this.options.scope();
    // The main window selects the chat in its own Space when it still shows the asked one.
    if (quickAskSpace(scope) && JSON.stringify([new URL(main.webContents.getURL()).origin, scope]) === this.key) {
      this.options.reveal({ scope, botId });
      return;
    }
    this.options.revealMain();
    await this.options.load(main, floatingChatUrl(main.webContents.getURL(), botId));
  }

  reset(): void {
    const win = this.window;
    this.window = null;
    this.key = "";
    this.shownAt = 0;
    if (win && !win.isDestroyed()) win.destroy();
  }
}
