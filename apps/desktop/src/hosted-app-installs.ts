import { createHash } from "node:crypto";
import path from "node:path";
import { hostedAppTarget, openHostedAppArgument, type HostedAppBounds, type HostedAppTarget } from "./app-windows.js";

/**
 * Installed hosted apps are a local preference of this Desktop (no sync). Each entry may own one
 * OS shortcut and one icon file inside Desktop's own data folder; uninstall removes both.
 */
export type InstalledHostedApp = HostedAppTarget & {
  title: string;
  iconDigest: string | null;
  /** File name of the OS shortcut this Desktop wrote, when it wrote one. */
  shortcut?: string | null;
};

type Saved = { version: 1; apps: InstalledHostedApp[]; bounds: Record<string, HostedAppBounds> };
const MAX_APPS = 100;
const MAX_BOUNDS = 200;
const DIGEST = /^[a-f0-9]{64}$/;
const SHORTCUT = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}\.(?:lnk|desktop)$/;

export function hostedAppTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid app title");
  const title = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!title) throw new Error("Invalid app title");
  return title;
}

function entry(value: unknown): InstalledHostedApp | null {
  try {
    const target = hostedAppTarget(value);
    const raw = value as Record<string, unknown>;
    const iconDigest = typeof raw.iconDigest === "string" && DIGEST.test(raw.iconDigest) ? raw.iconDigest : null;
    const shortcut = typeof raw.shortcut === "string" && SHORTCUT.test(raw.shortcut) ? raw.shortcut : null;
    return { ...target, title: hostedAppTitle(raw.title), iconDigest, shortcut };
  } catch {
    return null;
  }
}

function boundsEntry(value: unknown): HostedAppBounds | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  const bounds: HostedAppBounds = { width: width as number, height: height as number };
  if (Number.isInteger(x) && Number.isInteger(y)) { bounds.x = x as number; bounds.y = y as number; }
  return bounds;
}

export const sameApp = (a: HostedAppTarget, b: HostedAppTarget) =>
  a.account === b.account && a.space === b.space && a.siteId === b.siteId;
const boundsKey = (target: HostedAppTarget) => JSON.stringify([target.account, target.space, target.siteId]);

/** The installed list and saved window sizes in one private JSON file. A damaged file reads as empty. */
export class HostedAppsStore {
  private data: Saved = { version: 1, apps: [], bounds: {} };
  private writing: Promise<void> = Promise.resolve();
  constructor(private io: { read: () => Promise<string | null>; write: (raw: string) => Promise<void> }, private report: (error: unknown) => void = () => undefined) {}

  async load() {
    try {
      const raw = await this.io.read();
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<Saved>;
      const apps = Array.isArray(parsed.apps) ? parsed.apps.map(entry).filter((item): item is InstalledHostedApp => item !== null) : [];
      const bounds: Record<string, HostedAppBounds> = {};
      if (parsed.bounds && typeof parsed.bounds === "object") {
        for (const [key, value] of Object.entries(parsed.bounds).slice(-MAX_BOUNDS)) {
          const item = boundsEntry(value);
          if (item && key.length <= 600) bounds[key] = item;
        }
      }
      this.data = { version: 1, apps: apps.slice(0, MAX_APPS), bounds };
    } catch (error) {
      this.report(error);
      this.data = { version: 1, apps: [], bounds: {} };
    }
  }

  list(account: string) { return this.data.apps.filter(app => app.account === account).map(app => ({ ...app })); }
  get(target: HostedAppTarget) { const found = this.data.apps.find(app => sameApp(app, target)); return found ? { ...found } : null; }

  async put(app: InstalledHostedApp) {
    const others = this.data.apps.filter(item => !sameApp(item, app));
    if (others.length >= MAX_APPS) throw new Error("Remove an installed app before adding another");
    this.data = { ...this.data, apps: [...others, { ...app }] };
    await this.persist();
  }

  async remove(target: HostedAppTarget) {
    this.data = { ...this.data, apps: this.data.apps.filter(item => !sameApp(item, target)) };
    await this.persist();
  }

  bounds(key: string) { return this.data.bounds[key] ?? null; }
  saveBounds(key: string, bounds: HostedAppBounds) {
    const next = { ...this.data.bounds };
    delete next[key];
    next[key] = bounds;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_BOUNDS))) delete next[old];
    this.data = { ...this.data, bounds: next };
    void this.persist().catch(this.report);
  }

  boundsKey(target: HostedAppTarget) { return boundsKey(target); }

  private persist() {
    const raw = JSON.stringify(this.data);
    this.writing = this.writing.catch(() => undefined).then(() => this.io.write(raw));
    return this.writing;
  }
}

/** A PNG wrapped as a single-image ICO (Windows Vista and later read PNG entries). */
export function pngToIco(png: Buffer): Buffer {
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47 || png.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Invalid icon image");
  }
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 256 || height > 256) throw new Error("Invalid icon size");
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(width === 256 ? 0 : width, 6);
  header.writeUInt8(height === 256 ? 0 : height, 7);
  header.writeUInt8(0, 8); // no palette
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10); // planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

/** Visible shortcut name: the app title without characters file systems refuse. */
export function shortcutBaseName(title: string) {
  const clean = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  return (clean || "Mycellios app").slice(0, 100);
}

export function iconFileStem(target: HostedAppTarget) {
  return createHash("sha256").update(JSON.stringify([target.account, target.space, target.siteId])).digest("hex").slice(0, 32);
}

/** A `.desktop` value: one line, with the escapes the Desktop Entry spec defines. */
function desktopValue(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/[\r\n\t]/g, " ");
}

/** An Exec argument, quoted as the Desktop Entry spec requires. */
function execArgument(value: string) {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(value)) return value.replace(/%/g, "%%");
  return `"${value.replace(/(["`$\\])/g, "\\$1").replace(/%/g, "%%")}"`;
}

export function linuxDesktopEntry(input: { title: string; exec: string; args: string[]; icon: string | null }) {
  const exec = [input.exec, ...input.args].map(execArgument).join(" ");
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    `Name=${desktopValue(input.title)}`,
    "Comment=Mycellios app",
    `Exec=${desktopValue(exec)}`,
    ...(input.icon ? [`Icon=${desktopValue(input.icon)}`] : []),
    "Terminal=false",
    "Categories=Utility;",
    "",
  ].join("\n");
}

type ShortcutLink = { target: string; args?: string; description?: string; icon?: string; iconIndex?: number; appUserModelId?: string };
export type ShortcutHost = {
  platform: NodeJS.Platform;
  /** Desktop's own data folder for app icons. */
  iconDirectory: string;
  /** Windows Start menu Programs folder. */
  startMenu: string;
  /** Linux ~/.local/share/applications. */
  applications: string;
  /** Executable and leading arguments that start this Desktop. */
  launcher: { exec: string; args: string[] };
  appUserModelId?: string;
  writeShortcutLink: (file: string, operation: "create" | "replace", options: ShortcutLink) => boolean;
  fs: {
    mkdir: (dir: string, options: { recursive: true }) => Promise<unknown>;
    writeFile: (file: string, data: Buffer | string, options?: { mode?: number }) => Promise<void>;
    rm: (file: string, options: { force: true }) => Promise<void>;
  };
};

const WINDOWS_FOLDER = "Mycellios Apps";

export function shortcutsSupported(platform: NodeJS.Platform) {
  return platform === "win32" || platform === "linux";
}

function iconFile(host: ShortcutHost, target: HostedAppTarget) {
  return path.join(host.iconDirectory, `${iconFileStem(target)}${host.platform === "win32" ? ".ico" : ".png"}`);
}

/** Windows Start menu `.lnk` or Linux `.desktop` entry; macOS gets none in v1. */
export async function createShortcut(host: ShortcutHost, app: InstalledHostedApp, png: Buffer | null, taken: string[]) {
  if (!shortcutsSupported(host.platform)) return null;
  let icon: string | null = null;
  if (png) {
    icon = iconFile(host, app);
    await host.fs.mkdir(host.iconDirectory, { recursive: true });
    await host.fs.writeFile(icon, host.platform === "win32" ? pngToIco(png) : png, { mode: 0o644 });
  }
  const argument = openHostedAppArgument(app);
  if (host.platform === "win32") {
    let name = `${shortcutBaseName(app.title)}.lnk`;
    if (taken.includes(name)) name = `${shortcutBaseName(app.title)} (${app.siteId.slice(0, 8)}).lnk`;
    const folder = path.join(host.startMenu, WINDOWS_FOLDER);
    await host.fs.mkdir(folder, { recursive: true });
    const args = [...host.launcher.args.map(arg => `"${arg}"`), argument].join(" ");
    const ok = host.writeShortcutLink(path.join(folder, name), "create", {
      target: host.launcher.exec, args, description: app.title,
      ...(icon ? { icon, iconIndex: 0 } : {}),
      ...(host.appUserModelId ? { appUserModelId: host.appUserModelId } : {}),
    });
    if (!ok) throw new Error("Could not create the Start menu shortcut");
    return name;
  }
  const name = `mycellios-app-${iconFileStem(app)}.desktop`;
  await host.fs.mkdir(host.applications, { recursive: true });
  await host.fs.writeFile(path.join(host.applications, name),
    linuxDesktopEntry({ title: app.title, exec: host.launcher.exec, args: [...host.launcher.args, argument], icon }), { mode: 0o644 });
  return name;
}

export async function removeShortcut(host: ShortcutHost, app: InstalledHostedApp) {
  if (!shortcutsSupported(host.platform)) return;
  const files = [iconFile(host, app)];
  if (app.shortcut && SHORTCUT.test(app.shortcut)) {
    files.push(host.platform === "win32"
      ? path.join(host.startMenu, WINDOWS_FOLDER, app.shortcut)
      : path.join(host.applications, app.shortcut));
  }
  await Promise.all(files.map(file => host.fs.rm(file, { force: true })));
}
