import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ BrowserWindow: class {} }));
import { HostedAppsStore, type ShortcutHost } from "./hosted-app-installs";
import { hostedAppCover, hostedAppCoverUrl, installHostedAppsIpc, readCover } from "./hosted-apps-ipc";

const SITE = "6f9b2a1c-0d3e-4f5a-8b7c-9d0e1f2a3b4c";
const REVISION = "00000000-0000-4000-8000-000000000002";
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR"), Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0]), Buffer.alloc(8),
]);

function fixture(options: { allowed?: boolean; account?: string; space?: string | null } = {}) {
  const handlers = new Map<string, (event: any, ...args: unknown[]) => unknown>();
  const windows = { currentAccount: () => options.account ?? "owner", open: vi.fn(async () => undefined), close: vi.fn() };
  const store = new HostedAppsStore({ read: async () => null, write: async () => undefined });
  const shortcuts: ShortcutHost = {
    platform: "win32", iconDirectory: "/data/icons", startMenu: "/start", applications: "/apps",
    launcher: { exec: "C:/Mycellios/Mycellios.exe", args: [] },
    writeShortcutLink: vi.fn(() => true),
    fs: { mkdir: vi.fn(async () => undefined), writeFile: vi.fn(async () => undefined), rm: vi.fn(async () => undefined) },
  };
  const coverIcon = vi.fn(async () => png);
  installHostedAppsIpc({
    handle: (channel, listener) => { handlers.set(channel, listener); },
    allowed: () => options.allowed ?? true,
    windows: windows as any, store, shortcuts,
    currentSpace: () => options.space === undefined ? "space-a" : options.space,
    mainUrl: () => "https://mycellios.example/agent/app/mico",
    coverIcon, report: vi.fn(),
  });
  const call = (channel: string, ...args: unknown[]) => new Promise(resolve => resolve(handlers.get(channel)!({}, ...args)));
  return { call, windows, store, shortcuts, coverIcon };
}

it("installs for the signed-in account with the published cover, lists, opens and uninstalls", async () => {
  const { call, windows, store, shortcuts, coverIcon } = fixture();
  const installed = await call("desktop.hostedApps.install", {
    space: "space-a", siteId: SITE, title: "  Radar\n", account: "someone-else",
    cover: { slug: "radar", revisionId: REVISION, path: "mycellios-cover.png" },
  });
  expect(coverIcon).toHaveBeenCalledWith(`https://mycellios.example/agent/api/published-webs/radar/_versions/${REVISION}/mycellios-cover.png`);
  expect(installed).toMatchObject({ account: "owner", space: "space-a", siteId: SITE, title: "Radar" });
  expect((installed as any).iconDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(shortcuts.writeShortcutLink).toHaveBeenCalledTimes(1);
  expect(await call("desktop.hostedApps.list")).toEqual({ apps: [installed], shortcuts: true });
  await call("desktop.hostedApps.open", { space: "space-b", siteId: SITE });
  expect(windows.open).toHaveBeenCalledWith({ account: "owner", space: "space-b", siteId: SITE });
  await call("desktop.hostedApps.uninstall", { space: "space-a", siteId: SITE });
  expect(windows.close).toHaveBeenCalledWith({ account: "owner", space: "space-a", siteId: SITE });
  expect(store.list("owner")).toEqual([]);
  expect(shortcuts.fs.rm).toHaveBeenCalledWith(expect.stringContaining("Radar.lnk"), { force: true });
});

it("installs without an icon when the cover cannot be read", async () => {
  const { call, coverIcon } = fixture();
  coverIcon.mockRejectedValueOnce(new Error("404"));
  const installed = await call("desktop.hostedApps.install", {
    space: "space-a", siteId: SITE, title: "Radar", cover: { slug: "radar", revisionId: REVISION, path: "mycellios-cover.png" },
  });
  expect(installed).toMatchObject({ iconDigest: null });
});

it("refuses other windows, signed-out use, another Space and invalid arguments", async () => {
  await expect(fixture({ allowed: false }).call("desktop.hostedApps.list")).rejects.toThrow("main app window");
  await expect(fixture({ account: "" }).call("desktop.hostedApps.list")).rejects.toThrow("Sign in");
  const { call } = fixture({ space: "space-b" });
  await expect(call("desktop.hostedApps.install", { space: "space-a", siteId: SITE, title: "Radar", cover: null }))
    .rejects.toThrow("Space changed");
  for (const value of [null, [], { space: "space-a", siteId: "../x" }, { space: "a b", siteId: SITE }]) {
    await expect(call("desktop.hostedApps.open", value)).rejects.toThrow();
  }
  const ok = fixture();
  await expect(ok.call("desktop.hostedApps.install", { space: "space-a", siteId: SITE, title: "" , cover: null })).rejects.toThrow("title");
  expect(() => hostedAppCover({ slug: "radar", revisionId: REVISION, path: "../index.html" })).toThrow();
  expect(() => hostedAppCover({ slug: "../radar", revisionId: REVISION, path: "mycellios-cover.png" })).toThrow();
  expect(hostedAppCover(null)).toBeNull();
  expect(() => hostedAppCoverUrl("file:///x", { slug: "radar", revisionId: REVISION, path: "mycellios-cover.png" })).toThrow();
});

it("reads only bounded image responses", async () => {
  await expect(readCover(new Response(png, { headers: { "content-type": "image/png" } }))).resolves.toEqual(png);
  await expect(readCover(new Response("<html>", { headers: { "content-type": "text/html" } }))).rejects.toThrow("not an image");
  await expect(readCover(new Response(null, { status: 404 }))).rejects.toThrow("unavailable");
  await expect(readCover(new Response(Buffer.alloc(5 * 1024 * 1024), { headers: { "content-type": "image/png" } })))
    .rejects.toThrow("too large");
});
