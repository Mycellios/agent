import { BrowserWindow, type NativeImage, type Rectangle } from "electron";

/**
 * Desktop windows for hosted apps (specs/hosted-web-platform/spec.md, phase 5). Each window
 * shows one published app through the chrome-free `/app/run/:siteId` host route, on the main
 * window's server session. It has no preload: hosted content and the host page around it never
 * reach a Desktop API. Navigation stays on that one route.
 */
export type HostedAppTarget = { account: string; space: string; siteId: string };
export type HostedAppBounds = { x?: number; y?: number; width: number; height: number };

const ID = /^[a-zA-Z0-9_-]{1,160}$/;
const SITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const OPEN_HOSTED_APP_FLAG = "--open-hosted-app=";
const MAX_WINDOWS = 12;
const PENDING_MS = 5 * 60_000;

/** Strict account/Space/site ids; site ids are canonical lowercase UUIDs. */
export function hostedAppTarget(value: unknown): HostedAppTarget {
  if (!value || typeof value !== "object") throw new Error("Invalid app");
  const { account, space, siteId } = value as Record<string, unknown>;
  if (typeof account !== "string" || !ID.test(account) || typeof space !== "string" || !ID.test(space) ||
      typeof siteId !== "string" || !SITE_ID.test(siteId)) {
    throw new Error("Invalid app");
  }
  return { account, space, siteId };
}

export function openHostedAppArgument(target: HostedAppTarget): string {
  const valid = hostedAppTarget(target);
  return `${OPEN_HOSTED_APP_FLAG}${valid.account}:${valid.space}:${valid.siteId}`;
}

/** The one `--open-hosted-app=<account>:<space>:<siteId>` of a launch, or null when absent or invalid. */
export function parseOpenHostedAppArgument(argv: readonly string[]): HostedAppTarget | null {
  const values = argv.filter(arg => typeof arg === "string" && arg.startsWith(OPEN_HOSTED_APP_FLAG));
  if (values.length !== 1) return null;
  const parts = values[0]!.slice(OPEN_HOSTED_APP_FLAG.length).split(":");
  if (parts.length !== 3) return null;
  try {
    return hostedAppTarget({ account: parts[0], space: parts[1], siteId: parts[2] });
  } catch {
    return null;
  }
}

/** The run route on the main window's server, keeping a hosted `/agent` prefix. */
export function hostedAppUrl(base: string, target: HostedAppTarget): string {
  const valid = hostedAppTarget(target);
  const url = new URL(base);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid app server");
  }
  const app = /\/app(?:\/|$)/.exec(url.pathname);
  const prefix = app ? url.pathname.slice(0, app.index) : url.pathname.replace(/\/$/, "");
  url.pathname = `${prefix}/app/run/${valid.siteId}`;
  url.search = `?space=${encodeURIComponent(valid.space)}`;
  url.hash = "";
  return url.href;
}

/** What a navigation of an app window may do: stay on its route, go to the main window, or leave. */
export function appNavigation(appUrl: string, destination: string): "allow" | "main" | "external" | "deny" {
  let target: URL;
  try { target = new URL(destination); } catch { return "deny"; }
  const app = new URL(appUrl);
  if (target.origin === app.origin) {
    return target.pathname === app.pathname && target.search === app.search ? "allow" : "main";
  }
  return target.protocol === "https:" || target.protocol === "http:" ? "external" : "deny";
}

export function hostedAppKey(origin: string, target: HostedAppTarget) {
  return JSON.stringify([origin, target.account, target.space, target.siteId]);
}

/** Saved bounds only when they are sane; a position is dropped when no display shows it. */
export function restoredBounds(saved: HostedAppBounds | null | undefined, displays: Rectangle[]): HostedAppBounds {
  const fallback = { width: 1100, height: 760 };
  if (!saved || !Number.isInteger(saved.width) || !Number.isInteger(saved.height) ||
      saved.width < 320 || saved.height < 240 || saved.width > 10_000 || saved.height > 10_000) return fallback;
  const size = { width: saved.width, height: saved.height };
  if (!Number.isInteger(saved.x) || !Number.isInteger(saved.y)) return size;
  const x = saved.x!, y = saved.y!;
  const visible = displays.some(area =>
    x + 80 > area.x && x < area.x + area.width - 80 && y >= area.y - 10 && y < area.y + area.height - 40);
  return visible ? { ...size, x, y } : size;
}

type AppWindowRecord = { win: BrowserWindow; target: HostedAppTarget };

export class HostedAppWindows {
  private readonly windows = new Map<string, AppWindowRecord>();
  private userId = "";
  private pending: { target: HostedAppTarget; until: number } | null = null;
  constructor(private options: {
    main: () => BrowserWindow | null;
    load: (win: BrowserWindow, url: string) => Promise<unknown>;
    external: (url: string) => void;
    revealMain: () => void;
    icon: (target: HostedAppTarget) => NativeImage | string | undefined;
    title: (target: HostedAppTarget) => string | undefined;
    bounds: { get: (key: string) => HostedAppBounds | null; save: (key: string, bounds: HostedAppBounds) => void };
    displays: () => Rectangle[];
    report: (error: unknown) => void;
    onEmpty?: () => void;
    now?: () => number;
  }) {}

  /** The signed-in account of the main window, as `[userId, spaceId|null]` JSON or "" when signed out. */
  account(scope: string) {
    let userId = "";
    if (scope) {
      const parsed: unknown = JSON.parse(scope);
      if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || !ID.test(parsed[0])) {
        throw new Error("Invalid app account");
      }
      userId = parsed[0];
    }
    if (userId !== this.userId) this.clear();
    this.userId = userId;
    const pending = this.pending;
    if (!pending || !userId) return;
    this.pending = null;
    if (pending.until < this.now()) return;
    if (pending.target.account !== userId) { this.options.revealMain(); return; }
    void this.open(pending.target).catch(error => { this.options.revealMain(); this.options.report(error); });
  }

  currentAccount() { return this.userId; }

  /**
   * An OS shortcut or second launch. It opens only for the account the main window is signed in
   * to; before sign-in it waits (bounded) for that account, and otherwise only shows the main window.
   */
  request(target: HostedAppTarget) {
    const valid = hostedAppTarget(target);
    if (!this.userId) {
      this.pending = { target: valid, until: this.now() + PENDING_MS };
      this.options.revealMain();
      return;
    }
    if (valid.account !== this.userId) { this.options.revealMain(); return; }
    void this.open(valid).catch(error => { this.options.revealMain(); this.options.report(error); });
  }

  async open(input: HostedAppTarget) {
    const target = hostedAppTarget(input);
    if (!this.userId || target.account !== this.userId) throw new Error("The account changed");
    const main = this.options.main();
    if (!main || main.isDestroyed()) throw new Error("Open the main Mycellios window first");
    const url = hostedAppUrl(main.webContents.getURL(), target);
    const key = hostedAppKey(new URL(url).origin, target);
    const existing = this.windows.get(key);
    if (existing && !existing.win.isDestroyed()) {
      if (existing.win.isMinimized()) existing.win.restore();
      existing.win.show();
      existing.win.focus();
      return;
    }
    if (this.windows.size >= MAX_WINDOWS) throw new Error("Close an app window before opening another");
    const savedKey = JSON.stringify([target.account, target.space, target.siteId]);
    const bounds = restoredBounds(this.options.bounds.get(savedKey), this.options.displays());
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 320, minHeight: 240,
      icon: this.options.icon(target),
      title: this.options.title(target) ?? "Mycellios",
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        session: main.webContents.session,
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webviewTag: false, navigateOnDragDrop: false, spellcheck: false,
      },
    });
    const record = { win, target };
    this.windows.set(key, record);
    win.on("close", () => {
      try {
        const { x, y, width, height } = win.getNormalBounds();
        this.options.bounds.save(savedKey, { x, y, width, height });
      } catch (error) { this.options.report(error); }
    });
    win.on("closed", () => {
      if (this.windows.get(key) !== record) return;
      this.windows.delete(key);
      if (!this.windows.size) this.options.onEmpty?.();
    });
    win.webContents.on("render-process-gone", () => { if (!win.isDestroyed()) win.destroy(); });
    win.webContents.setWindowOpenHandler(({ url: destination }) => {
      if (appNavigation(url, destination) === "external") this.options.external(destination);
      return { action: "deny" };
    });
    const guard = (event: { preventDefault: () => void }, destination: string) => {
      const decision = appNavigation(url, destination);
      if (decision === "allow") return;
      event.preventDefault();
      if (decision === "external") this.options.external(destination);
      // Sign-in or any other page of the server belongs to the main window.
      if (decision === "main") this.options.revealMain();
    };
    win.webContents.on("will-navigate", (event, destination) => guard(event, destination));
    win.webContents.on("will-redirect", (event, destination) => guard(event, destination));
    try {
      await this.options.load(win, url);
      if (this.windows.get(key) !== record) throw new Error("The account changed");
      if (!win.isDestroyed()) { win.show(); win.focus(); }
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }

  /** Close the windows of one app, as uninstall does. */
  close(target: HostedAppTarget) {
    for (const [key, record] of this.windows) {
      const same = record.target.account === target.account && record.target.space === target.space &&
        record.target.siteId === target.siteId;
      if (!same) continue;
      this.windows.delete(key);
      if (!record.win.isDestroyed()) record.win.destroy();
    }
  }

  liveWindows() {
    return [...this.windows.values()].map(item => item.win).filter(win => !win.isDestroyed());
  }

  clear() {
    const windows = this.liveWindows();
    this.windows.clear();
    for (const win of windows) win.destroy();
  }

  private now() { return (this.options.now ?? Date.now)(); }
}
