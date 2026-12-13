import { createHash } from "node:crypto";
import type { HostedAppTarget, HostedAppWindows } from "./app-windows.js";
import {
  createShortcut, hostedAppTitle, removeShortcut, shortcutsSupported,
  type HostedAppsStore, type InstalledHostedApp, type ShortcutHost,
} from "./hosted-app-installs.js";

const ID = /^[a-zA-Z0-9_-]{1,160}$/;
const SITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/;
const COVERS = new Set(["mycellios-cover.png", "mycellios-cover.jpg", "mycellios-cover.webp"]);
const MAX_COVER_BYTES = 4 * 1024 * 1024;

export type HostedAppCover = { slug: string; revisionId: string; path: string };
type Invoke = { sender: unknown; senderFrame: unknown };
type Handle = (channel: string, listener: (event: Invoke, ...args: unknown[]) => unknown) => void;

function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid app");
  return value as Record<string, unknown>;
}

function appRef(value: unknown) {
  const raw = plain(value);
  if (typeof raw.space !== "string" || !ID.test(raw.space) || typeof raw.siteId !== "string" || !SITE_ID.test(raw.siteId)) {
    throw new Error("Invalid app");
  }
  return { space: raw.space, siteId: raw.siteId };
}

export function hostedAppCover(value: unknown): HostedAppCover | null {
  if (value === null || value === undefined) return null;
  const raw = plain(value);
  if (typeof raw.slug !== "string" || !SLUG.test(raw.slug) || typeof raw.revisionId !== "string" ||
      !SITE_ID.test(raw.revisionId) || typeof raw.path !== "string" || !COVERS.has(raw.path)) {
    throw new Error("Invalid app cover");
  }
  return { slug: raw.slug, revisionId: raw.revisionId, path: raw.path };
}

/** The published cover file on the main window's server, keeping a hosted `/agent` prefix. */
export function hostedAppCoverUrl(base: string, cover: HostedAppCover) {
  const url = new URL(base);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid app server");
  const app = /\/app(?:\/|$)/.exec(url.pathname);
  const prefix = app ? url.pathname.slice(0, app.index) : url.pathname.replace(/\/$/, "");
  url.pathname = `${prefix}/api/published-webs/${cover.slug}/_versions/${cover.revisionId}/${cover.path}`;
  url.search = "";
  url.hash = "";
  return url.href;
}

/** Read a bounded image response; never follows a redirect off the server. */
export async function readCover(response: Response): Promise<Buffer> {
  if (!response.ok) throw new Error("The app cover is unavailable");
  const type = response.headers.get("content-type") ?? "";
  if (!/^image\/(png|jpeg|webp)\b/.test(type)) throw new Error("The app cover is not an image");
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_COVER_BYTES) throw new Error("The app cover is too large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The app cover is unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_COVER_BYTES) { await reader.cancel().catch(() => undefined); throw new Error("The app cover is too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * IPC for the main Agent renderer: install, uninstall, list and open. Every argument is
 * validated here; the account always comes from the signed-in main window, never the caller.
 */
export function installHostedAppsIpc(options: {
  handle: Handle;
  allowed: (event: Invoke) => boolean;
  windows: HostedAppWindows;
  store: HostedAppsStore;
  shortcuts: ShortcutHost;
  /** The current Space of the main window, or null. */
  currentSpace: () => string | null;
  mainUrl: () => string | null;
  /** Fetch the cover bytes and return a square PNG (256 px) for icons. */
  coverIcon: (url: string) => Promise<Buffer>;
  report: (error: unknown) => void;
}) {
  const guard = (event: Invoke) => {
    if (!options.allowed(event)) throw new Error("Apps require the main app window");
    const account = options.windows.currentAccount();
    if (!account) throw new Error("Sign in to use apps on this computer");
    return account;
  };
  const view = (app: InstalledHostedApp) => ({
    account: app.account, space: app.space, siteId: app.siteId, title: app.title, iconDigest: app.iconDigest,
  });

  options.handle("desktop.hostedApps.list", event => {
    const account = guard(event);
    return { apps: options.store.list(account).map(view), shortcuts: shortcutsSupported(options.shortcuts.platform) };
  });

  options.handle("desktop.hostedApps.open", async (event, value) => {
    const account = guard(event);
    const ref = appRef(value);
    await options.windows.open({ account, ...ref });
  });

  options.handle("desktop.hostedApps.install", async (event, value) => {
    const account = guard(event);
    const raw = plain(value);
    const ref = appRef(raw);
    // Install from the Space the person is looking at; opening later works from any Space.
    if (options.currentSpace() !== ref.space) throw new Error("The Space changed");
    const title = hostedAppTitle(raw.title);
    const cover = hostedAppCover(raw.cover);
    const target: HostedAppTarget = { account, ...ref };
    let png: Buffer | null = null;
    if (cover) {
      const base = options.mainUrl();
      if (!base) throw new Error("Open the main Mycellios window first");
      try { png = await options.coverIcon(hostedAppCoverUrl(base, cover)); } catch (error) { options.report(error); }
    }
    const previous = options.store.get(target);
    if (previous) await removeShortcut(options.shortcuts, previous).catch(options.report);
    const taken = options.store.list(account).filter(app => app.siteId !== ref.siteId).map(app => app.shortcut ?? "");
    const record: InstalledHostedApp = {
      ...target, title, iconDigest: png ? createHash("sha256").update(png).digest("hex") : null, shortcut: null,
    };
    record.shortcut = await createShortcut(options.shortcuts, record, png, taken);
    try {
      await options.store.put(record);
    } catch (error) {
      await removeShortcut(options.shortcuts, record).catch(options.report);
      throw error;
    }
    return view(record);
  });

  options.handle("desktop.hostedApps.uninstall", async (event, value) => {
    const account = guard(event);
    const target: HostedAppTarget = { account, ...appRef(value) };
    const previous = options.store.get(target);
    options.windows.close(target);
    if (!previous) return;
    await options.store.remove(target);
    await removeShortcut(options.shortcuts, previous).catch(options.report);
  });
}
