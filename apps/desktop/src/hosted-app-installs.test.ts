import path from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ BrowserWindow: class {} }));
import {
  createShortcut, HostedAppsStore, iconFileStem, linuxDesktopEntry, pngToIco, removeShortcut,
  shortcutBaseName, type InstalledHostedApp, type ShortcutHost,
} from "./hosted-app-installs";

const SITE = "6f9b2a1c-0d3e-4f5a-8b7c-9d0e1f2a3b4c";
const app: InstalledHostedApp = { account: "owner", space: "space-a", siteId: SITE, title: "Radar", iconDigest: null };
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR"), Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0]), Buffer.alloc(8),
]);

function host(platform: NodeJS.Platform, ok = true) {
  const files = new Map<string, Buffer | string>();
  const shortcut: ShortcutHost = {
    platform,
    iconDirectory: path.join("/data", "hosted-app-icons"),
    startMenu: path.join("/appdata", "Start Menu", "Programs"),
    applications: path.join("/home", ".local", "share", "applications"),
    launcher: { exec: "/opt/Mycellios/mycellios", args: [] },
    appUserModelId: platform === "win32" ? "com.mycellios.agent.desktop" : undefined,
    writeShortcutLink: vi.fn(() => ok),
    fs: {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async (file: string, data: Buffer | string) => { files.set(file, data); }),
      rm: vi.fn(async (file: string) => { files.delete(file); }),
    },
  };
  return { shortcut, files };
}

it("persists the installed list and bounds, and reads a damaged file as empty", async () => {
  let raw: string | null = null;
  const store = new HostedAppsStore({ read: async () => raw, write: async value => { raw = value; } });
  await store.load();
  await store.put({ ...app, shortcut: "Radar.lnk" });
  store.saveBounds(store.boundsKey(app), { x: 1, y: 2, width: 800, height: 600 });
  await store.put({ ...app, title: "Radar 2" });
  const again = new HostedAppsStore({ read: async () => raw, write: async () => undefined });
  await again.load();
  expect(again.list("owner")).toEqual([{ ...app, title: "Radar 2", shortcut: null }]);
  expect(again.list("someone")).toEqual([]);
  expect(again.bounds(again.boundsKey(app))).toEqual({ x: 1, y: 2, width: 800, height: 600 });

  raw = JSON.stringify({ apps: [{ ...app, siteId: "../x" }, { ...app, title: "\n" }, { ...app, iconDigest: "zz", shortcut: "../evil.lnk" }] });
  await again.load();
  expect(again.list("owner")).toEqual([{ ...app, iconDigest: null, shortcut: null }]);
  const report = vi.fn();
  const broken = new HostedAppsStore({ read: async () => "{", write: async () => undefined }, report);
  await broken.load();
  expect(broken.list("owner")).toEqual([]);
  expect(report).toHaveBeenCalled();
  const failing = new HostedAppsStore({ read: async () => { throw new Error("EACCES"); }, write: async () => undefined }, report);
  await failing.load();
  expect(failing.list("owner")).toEqual([]);
});

it("wraps a PNG as a single-image ICO", () => {
  const ico = pngToIco(png);
  expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(1);
  expect(ico[6]).toBe(0);
  expect(ico.readUInt32LE(14)).toBe(png.length);
  expect(ico.subarray(22).equals(png)).toBe(true);
  expect(() => pngToIco(Buffer.from("not a png"))).toThrow();
});

it("creates and removes a Windows Start menu shortcut with its icon", async () => {
  const { shortcut, files } = host("win32");
  const name = await createShortcut(shortcut, app, png, []);
  expect(name).toBe("Radar.lnk");
  const icon = path.join("/data", "hosted-app-icons", `${iconFileStem(app)}.ico`);
  expect(files.get(icon)).toEqual(pngToIco(png));
  const lnk = path.join("/appdata", "Start Menu", "Programs", "Mycellios Apps", "Radar.lnk");
  expect(shortcut.writeShortcutLink).toHaveBeenCalledWith(lnk, "create", {
    target: "/opt/Mycellios/mycellios", args: `--open-hosted-app=owner:space-a:${SITE}`, description: "Radar",
    icon, iconIndex: 0, appUserModelId: "com.mycellios.agent.desktop",
  });
  expect(await createShortcut(shortcut, app, null, ["Radar.lnk"])).toBe(`Radar (${SITE.slice(0, 8)}).lnk`);
  await removeShortcut(shortcut, { ...app, shortcut: name });
  expect(shortcut.fs.rm).toHaveBeenCalledWith(lnk, { force: true });
  expect(shortcut.fs.rm).toHaveBeenCalledWith(icon, { force: true });
  expect(files.has(icon)).toBe(false);
  await expect(createShortcut(host("win32", false).shortcut, app, null, [])).rejects.toThrow("Start menu");
});

it("creates and removes a Linux .desktop entry and makes none on macOS", async () => {
  const { shortcut, files } = host("linux");
  const name = await createShortcut(shortcut, { ...app, title: "Radar \"$HOME\"" }, png, []);
  expect(name).toBe(`mycellios-app-${iconFileStem(app)}.desktop`);
  const entry = String(files.get(path.join("/home", ".local", "share", "applications", name!)));
  expect(entry).toContain(`Exec=/opt/Mycellios/mycellios --open-hosted-app=owner:space-a:${SITE}`);
  // Desktop Entry values escape backslashes (only Windows test paths have them).
  expect(entry).toContain(`Icon=${path.join("/data", "hosted-app-icons", `${iconFileStem(app)}.png`).replaceAll("\\", "\\\\")}`);
  expect(entry).toContain("Name=Radar \"$HOME\"");
  await removeShortcut(shortcut, { ...app, shortcut: name });
  expect(files.size).toBe(0);
  const mac = host("darwin");
  expect(await createShortcut(mac.shortcut, app, png, [])).toBeNull();
  expect(mac.shortcut.fs.writeFile).not.toHaveBeenCalled();
  await removeShortcut(mac.shortcut, app);
  expect(mac.shortcut.fs.rm).not.toHaveBeenCalled();
});

it("quotes Exec arguments and keeps names to one safe line", () => {
  const entry = linuxDesktopEntry({ title: "A\nB", exec: "/opt/My App/run", args: ["100%", "--x=y"], icon: null });
  expect(entry).toContain("Name=A B");
  expect(entry).toContain(`Exec="/opt/My App/run" "100%%" --x=y`);
  expect(entry).not.toContain("Icon=");
  expect(shortcutBaseName("a/b:c*?.")).toBe("a b c");
  expect(shortcutBaseName("...")).toBe("Mycellios app");
});
