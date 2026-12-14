import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ManualUpdateController, ManualUpdateDiskSpaceError, ManualUpdatePreflightError, catalogManualRelease, windowsManualRelease, type ManualPackageKind, type ManualRelease, type ManualUpdateHandoff } from "./manual-update.js";
import { UpdatePreferences } from "./update-preferences.js";

const bytes = new Uint8Array(Buffer.from("MZcontrolled-installer-fixture"));
const entry = { id: "windows-x64", version: "0.3.15", format: "EXE",
  fileName: "Mycellios-Desktop-0.3.15-windows-x64-pilot.exe",
  path: "/downloads/desktop/releases/0.3.15/Mycellios-Desktop-0.3.15-windows-x64-pilot.exe",
  bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
const catalog = { automaticUpdates: false, packages: [entry] };
const folders: string[] = [];
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });
async function fixture(overrides: { busy?: () => boolean; prepare?: () => Promise<boolean>; body?: Uint8Array;
  verifyPublisher?(file: string): Promise<void>; autoDownload?: () => boolean; backgroundDownloads?: boolean; publishedRelease?: () => Promise<ManualRelease | null>; catalogUnavailable?: boolean;
  packageKind?: ManualPackageKind; installAction?: "restart" | "system-installer"; catalog?: unknown } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "manual-update-")); folders.push(directory);
  const handoff = vi.fn<(_file: string, _release: ManualRelease, _force: boolean, attempt: ManualUpdateHandoff) => Promise<void>>(async () => {});
  const request = vi.fn(async (url: string | URL | Request) => String(url).includes("/public/v1/desktop-downloads")
    ? overrides.catalogUnavailable ? new Response(null, {status: 503}) : new Response(JSON.stringify(overrides.catalog ?? catalog)) : new Response(overrides.body ?? bytes));
  const controller = new ManualUpdateController({ version: "0.3.13", directory: () => directory,
    fetch: request, busy: overrides.busy ?? (() => false), prepare: overrides.prepare ?? (async () => true), handoff,
    autoDownload: overrides.autoDownload, backgroundDownloads: overrides.backgroundDownloads, publishedRelease: overrides.publishedRelease,
    verifyPublisher: overrides.verifyPublisher, packageKind: overrides.packageKind, installAction: overrides.installAction });
  return { controller, handoff, request, directory };
}
describe("official Windows manual releases", () => {
  it("blocks unsigned and wrong-publisher downloads before ready, including cached bytes with the correct checksum", async () => {
    const verifyPublisher = vi.fn(async (_file: string) => {})
      .mockRejectedValueOnce(Error("unsigned")).mockRejectedValueOnce(Error("wrong publisher"));
    const { controller, handoff, directory, request } = await fixture({ verifyPublisher });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await controller.check(true)).toMatchObject({ phase: "error", installerError: "verification" });
      await controller.install(true);
      expect(handoff).not.toHaveBeenCalled();
    }
    expect(await controller.check(true)).toMatchObject({ phase: "ready", installerError: undefined });
    expect(verifyPublisher).toHaveBeenCalledTimes(3);
    expect(verifyPublisher).toHaveBeenCalledWith(path.join(directory, entry.fileName));
    expect(request).toHaveBeenCalledTimes(4); // Three metadata checks, one transfer.
  });
  it("rejects corrupt bytes before invoking Windows trust services", async () => {
    const verifyPublisher = vi.fn(async () => {});
    const { controller } = await fixture({ body: new Uint8Array(bytes.length), verifyPublisher });
    expect(await controller.check(true)).toMatchObject({ phase: "error" });
    expect(verifyPublisher).not.toHaveBeenCalled();
  });
  it("automates a verified staged package only after native work, renderer approval and the grace period", async () => {
    let now = 0, busy = true;
    const prepare = vi.fn(async () => true);
    const { controller, request, handoff } = await fixture({ backgroundDownloads: true, autoDownload: () => false, busy: () => busy, prepare });
    await controller.check(false);
    expect(controller.state().phase).toBe("available");
    const policy = new UpdatePreferences({ packaged: true, allowed: true, installSupported: true, autoInstallByDefault: true,
      read: async () => null, write: async () => {}, state: () => controller.state(),
      download: () => controller.download(), install: () => controller.install(), cancelInstall: () => controller.cancelInstall(),
      busy: () => busy, prepare, relaunch: async () => {}, now: () => now });
    await policy.load(); await policy.tick();
    expect(request).toHaveBeenCalledTimes(2); expect(controller.state().phase).toBe("ready");
    expect(handoff).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
    busy = false; await policy.tick(); expect(policy.state().automaticRestartAt).toBe(15_000);
    now = 15_000; await policy.tick();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledOnce());
    await policy.tick(); expect(handoff).toHaveBeenCalledOnce();
    expect(prepare.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
  it("checks metadata without downloading when the user disables automatic downloads", async () => {
    const { controller, request, handoff } = await fixture({ backgroundDownloads: true, autoDownload: () => false });
    expect(await controller.check(true)).toMatchObject({ phase: "available", availableVersion: entry.version });
    expect(request).toHaveBeenCalledTimes(1);
    expect(await controller.download()).toMatchObject({ phase: "ready", availableVersion: entry.version });
    expect(request).toHaveBeenCalledTimes(2); expect(handoff).not.toHaveBeenCalled();
  });
  it("stages a newer published package even when the website catalog is unavailable", async () => {
    const version = "0.3.17", fileName = `Mycellios-Desktop-${version}-windows-x64-pilot.exe`;
    const published: ManualRelease = {version, fileName, bytes: bytes.byteLength, sha256: entry.sha256,
      url: `https://github.com/Mycellios/mycellios/releases/download/desktop-v${version}-windows-preview/${fileName}`};
    const {controller, handoff, directory} = await fixture({catalogUnavailable: true,
      backgroundDownloads: true, publishedRelease: async () => published});
    expect(await controller.check(false)).toMatchObject({phase: "ready", availableVersion: version});
    expect(await readFile(path.join(directory, fileName))).toEqual(Buffer.from(bytes));
    expect(handoff).not.toHaveBeenCalled();
  });
  it("retains the official catalog when the secondary feed fails", async () => {
    const {controller, handoff} = await fixture({backgroundDownloads: true,
      publishedRelease: async () => {throw Error("Feed offline");}});
    expect(await controller.check(false)).toMatchObject({phase: "ready", availableVersion: entry.version});
    expect(handoff).not.toHaveBeenCalled();
  });
  it("downloads the published package in the background without closing the app or installing", async () => {
    const prepare = vi.fn(async () => true);
    const { controller, handoff, request } = await fixture({ backgroundDownloads: true, prepare });
    const first = controller.check(false);
    expect(controller.check(true)).toBe(first);
    expect(await first).toMatchObject({ phase: "ready", availableVersion: "0.3.15" });
    expect(controller.state().installPending).not.toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(prepare).not.toHaveBeenCalled();
    expect(handoff).not.toHaveBeenCalled();
    await controller.check(false);
    expect(request).toHaveBeenCalledTimes(3);
    expect(handoff).not.toHaveBeenCalled();
  });
  it("refreshes a staged release without downgrading or installing it", async () => {
    let published: ManualRelease | null = null;
    const { controller, handoff } = await fixture({ backgroundDownloads: true, publishedRelease: async () => published });
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: entry.version });
    const version = "0.3.17";
    const fileName = `Mycellios-Desktop-${version}-windows-x64-pilot.exe`;
    published = { version, fileName, bytes: entry.bytes, sha256: entry.sha256,
      url: `https://github.com/Mycellios/mycellios/releases/download/desktop-v${version}-windows-preview/${fileName}` };
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: version });
    published = null;
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: version });
    expect(handoff).not.toHaveBeenCalled();
  });
  it("keeps the verified restart available if a newer background download fails", async () => {
    let published: ManualRelease | null = null;
    const { controller, handoff, request } = await fixture({ backgroundDownloads: true, publishedRelease: async () => published });
    await controller.check(false);
    const version = "0.3.17", fileName = `Mycellios-Desktop-${version}-windows-x64-pilot.exe`;
    published = { version, fileName, bytes: entry.bytes, sha256: entry.sha256,
      url: `https://github.com/Mycellios/mycellios/releases/download/desktop-v${version}-windows-preview/${fileName}` };
    request.mockImplementation(async url => String(url).includes("/public/v1/desktop-downloads")
      ? new Response(JSON.stringify(catalog)) : new Response(null, { status: 503 }));
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: entry.version, message: null });
    await controller.install();
    await vi.waitFor(() => expect(handoff.mock.calls[0]?.[1].version).toBe(entry.version));
  });
  it("keeps a verified update available for recovery after a failed transfer", async () => {
    const { controller, request, handoff } = await fixture({ backgroundDownloads: true, body: bytes.subarray(0, 3) });
    expect(await controller.check(false)).toMatchObject({ phase: "error", availableVersion: "0.3.15" });
    expect(handoff).not.toHaveBeenCalled();
    expect(await controller.check(true)).toMatchObject({ phase: "error" });
    expect(request).toHaveBeenCalledTimes(4);
  });
  it("downloads and verifies the checksum-qualified catalog URL", async () => {
    const pinned = `${entry.path}?sha256=${entry.sha256}`;
    const { controller, request, handoff } = await fixture({ catalog: { packages: [{ ...entry, path: pinned }] } });
    expect(await controller.check(true)).toMatchObject({ phase: "ready", availableVersion: entry.version });
    expect(request.mock.calls[1]?.[0]).toBe("https://www.mycellios.com" + pinned);
    expect(handoff).not.toHaveBeenCalled();
  });
  it("preserves only a catalog query matching the pinned checksum", () => {
    const withPath = (path: string) => ({ packages: [{ ...entry, path }] });
    const pinned = `${entry.path}?sha256=${entry.sha256}`;
    expect(windowsManualRelease(withPath(pinned), "0.3.13")?.url).toBe("https://www.mycellios.com" + pinned);
    for (const query of [`?sha256=${"a".repeat(64)}`, `?sha256=${entry.sha256}&extra=1`, "?other=1", "#fragment"])
      expect(() => windowsManualRelease(withPath(entry.path + query), "0.3.13")).toThrow();
  });
  it("rejects unsafe paths, hashes, sizes, versions and duplicate platform offers", () => {
    for (const patch of [{ path: "https://other.invalid/app.exe" }, { path: "/downloads/../other.exe" },
      { fileName: "../app.exe" }, { sha256: "wrong" }, { bytes: 2_000_000_001 }, { bytes: -1 },
      { version: "0.3.16-unsafe" }, { format: "MSI" }])
      expect(() => windowsManualRelease({ packages: [{ ...entry, ...patch }] }, "0.3.13")).toThrow();
    expect(() => windowsManualRelease({ packages: [entry, entry] }, "0.3.13")).toThrow();
    expect(windowsManualRelease(catalog, "0.3.15")).toBeNull();
    expect(windowsManualRelease(catalog, "0.3.16")).toBeNull();
    expect(windowsManualRelease(catalog, "0.3.13")?.url).toBe("https://www.mycellios.com" + entry.path);
  });
  it("does no background check or install and serializes explicit verified downloads", async () => {
    const { controller, request, handoff, directory } = await fixture();
    await controller.check(false); expect(request).not.toHaveBeenCalled();
    const first = controller.check(true), second = controller.check(true);
    expect(first).toBe(second);
    expect(await first).toMatchObject({ phase: "ready", availableVersion: "0.3.15" });
    expect(request).toHaveBeenCalledTimes(2); expect(handoff).not.toHaveBeenCalled();
    expect(request.mock.calls[0]?.[0]).toBe("https://www.mycellios.com/public/v1/desktop-downloads");
    expect(await readFile(path.join(directory, entry.fileName))).toEqual(Buffer.from(bytes));
  });
  it("never offers a truncated or checksum-mismatched executable", async () => {
    for (const body of [bytes.subarray(0, 3), new Uint8Array(bytes.length).fill(7)]) {
      const { controller, directory, handoff } = await fixture({ body });
      expect(await controller.check(true)).toMatchObject({ phase: "error" });
      await controller.install(); expect(handoff).not.toHaveBeenCalled();
      expect(await readdir(directory)).toEqual([]);
    }
  });
  it("waits for active work, supports cancellation and never replays the install", async () => {
    let busy = true;
    const { controller, handoff } = await fixture({ busy: () => busy });
    await controller.check(true);
    expect(await controller.install()).toMatchObject({ installPending: true });
    await controller.install(); expect(handoff).not.toHaveBeenCalled();
    await controller.cancelInstall(); busy = false;
    await new Promise(resolve => setTimeout(resolve, 1_050));
    expect(handoff).not.toHaveBeenCalled();
    await controller.install(); await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(1));
    await controller.install(); expect(handoff).toHaveBeenCalledTimes(1);
  });
  it("keeps the verified installer ready when disk space blocks the restart", async () => {
    const { controller, handoff } = await fixture();
    handoff.mockRejectedValueOnce(new ManualUpdateDiskSpaceError());
    await controller.check(true);
    await controller.install();
    await vi.waitFor(() => expect(controller.state()).toMatchObject({
      phase: "ready", installPending: false, message: "Free at least 6 GB of disk space before restarting to update.",
    }));
    await controller.install();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(2));
  });
  it("cancels while waiting for Windows approval and keeps the verified download", async () => {
    const { controller, handoff, request } = await fixture();
    let finishApproval!: () => void;
    handoff.mockImplementationOnce(async (_file, _release, _force, attempt) => {
      attempt.report("windows_approval");
      await new Promise<void>(resolve => { finishApproval = resolve; });
      attempt.commit();
    });
    await controller.check(true);
    await controller.install(true);
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ installerCheck: "windows_approval" }));
    await controller.cancelInstall();
    await controller.install(true);
    expect(handoff).toHaveBeenCalledOnce();
    finishApproval();
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ phase: "ready", installPending: false, message: null }));
    expect(controller.state().installCommitted).toBeUndefined();
    await controller.install(true);
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(2));
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("keeps the native installer failure category after an accepted restart", async () => {
    const { controller, handoff } = await fixture();
    handoff.mockRejectedValueOnce(new ManualUpdatePreflightError("windows_approval", "Windows confirmation timed out"));
    await controller.check(true);
    await controller.install(true);
    await vi.waitFor(() => expect(controller.state()).toMatchObject({
      phase: "ready", installPending: false, installerError: "windows_approval",
    }));
  });
  it.each(["Windows file check was cancelled", "Windows blocked the installer"])("keeps a refused Windows check retryable: %s", async (reason) => {
    const { controller, handoff, request, directory } = await fixture();
    handoff.mockRejectedValueOnce(new Error(reason));
    await controller.check(true);
    await controller.install();
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ phase: "ready", installPending: false }));
    expect(controller.state().handoffComplete).not.toBe(true);
    expect(controller.state().message).toBeTruthy();
    expect(await readFile(path.join(directory, entry.fileName))).toEqual(Buffer.from(bytes));
    const downloads = request.mock.calls.length;
    await controller.install();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(2));
    expect(request).toHaveBeenCalledTimes(downloads);
  });
  it("requires renderer acknowledgement and rechecks activity after acknowledgement", async () => {
    let ready = false, busy = false;
    const { controller, handoff } = await fixture({ busy: () => busy, prepare: async () => { busy = ready; return ready; } });
    await controller.check(true); await controller.install();
    await new Promise(resolve => setTimeout(resolve, 20)); expect(handoff).not.toHaveBeenCalled();
    ready = true;
    await new Promise(resolve => setTimeout(resolve, 1_050)); expect(handoff).not.toHaveBeenCalled();
    await controller.cancelInstall();
  });
  it("keeps the update pending when work starts during the native installer check", async () => {
    let busy = false;
    const { controller, handoff } = await fixture({ busy: () => busy });
    handoff.mockImplementationOnce(async (_file, _release, _force, attempt) => {
      busy = true;
      attempt.commit();
    }).mockImplementationOnce(async (_file, _release, _force, attempt) => attempt.commit());
    await controller.check(true);
    await controller.install();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledOnce());
    expect(controller.state()).toMatchObject({ installPending: true, waitingFor: "local_work" });
    expect(controller.state().installCommitted).not.toBe(true);
    busy = false;
    await vi.waitFor(() => expect(controller.state().installCommitted).toBe(true), { timeout: 3_000 });
    expect(handoff).toHaveBeenCalledTimes(2);
  });
  it("rechecks the executable immediately before handoff and makes tampering retryable", async () => {
    const { controller, handoff, directory } = await fixture();
    await controller.check(true); await writeFile(path.join(directory, entry.fileName), "changed");
    await controller.install();
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ phase: "error", installPending: false }));
    expect(handoff).not.toHaveBeenCalled();
    expect(await controller.check(true)).toMatchObject({ phase: "ready" });
  });
  it("does not consume the installer repeatedly while the renderer still holds unsaved work", async () => {
    let ready = false;
    const { controller, directory, handoff } = await fixture({ prepare: async () => ready });
    await controller.check(true);
    await writeFile(path.join(directory, entry.fileName), "changed while waiting");
    await controller.install();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(controller.state()).toMatchObject({ phase: "ready", installPending: true });
    expect(handoff).not.toHaveBeenCalled();
    ready = true;
    await vi.waitFor(() => expect(controller.state()).toMatchObject({ phase: "error", installPending: false }), { timeout: 2_000 });
    expect(handoff).not.toHaveBeenCalled();
  });
});

it("explicit restart bypasses continuous native work but never bypasses saving renderer state", async () => {
  let saved=false;
  const {controller,handoff}=await fixture({busy:()=>true,prepare:async()=>saved});
  await controller.check(true);
  await controller.install();
  expect(controller.state().installPending).toBe(true);
  await controller.install(true);
  await vi.waitFor(()=>expect(controller.state().waitingFor).toBe("unsaved_work"),{timeout:3000});
  expect(handoff).not.toHaveBeenCalled();
  saved=true;
  await vi.waitFor(()=>expect(handoff).toHaveBeenCalledTimes(1),{timeout:5000});
  expect(controller.state().restartMode).toBe("now");
});

const rpmBytes = new Uint8Array(Buffer.from("RPM-controlled-installer-fixture"));
const fedoraEntry = { id: "fedora-x64", version: "0.3.32", format: "RPM",
  fileName: "Mycellios-Desktop-0.3.32-fedora-x86_64.rpm",
  path: "/downloads/desktop/releases/0.3.32/Mycellios-Desktop-0.3.32-fedora-x86_64.rpm",
  bytes: rpmBytes.byteLength, sha256: createHash("sha256").update(rpmBytes).digest("hex"),
  source: { path: "/downloads/desktop/releases/0.3.32/Mycellios-Desktop-0.3.32-source-e25994ba.tar.gz", sha256: "a".repeat(64) } };
const fedoraCatalog = { ...catalog, fedora: fedoraEntry };

describe("official Fedora manual releases", () => {
  it("selects the RPM entry of the extended catalog for a Fedora installation", () => {
    expect(catalogManualRelease(fedoraCatalog, "0.3.30", "fedora-x64")).toMatchObject({
      version: "0.3.32", fileName: fedoraEntry.fileName,
      url: "https://www.mycellios.com" + fedoraEntry.path });
    expect(catalogManualRelease(fedoraCatalog, "0.3.32", "fedora-x64")).toBeNull();
    // Another package kind never borrows this entry.
    expect(() => catalogManualRelease(fedoraCatalog, "0.3.30", "linux-x64")).toThrow();
    expect(catalogManualRelease(fedoraCatalog, "0.3.30", "windows-x64")).toBeNull();
  });
  it("accepts the RPM builder's build revision and rejects altered artifacts", () => {
    const version = "0.3.32", fileName = "Mycellios-Desktop-0.3.32-2-fedora-x86_64.rpm";
    const rebuilt = { ...fedoraEntry, fileName, path: `/downloads/desktop/releases/${version}/${fileName}` };
    expect(catalogManualRelease({ fedora: rebuilt }, "0.3.30", "fedora-x64")?.fileName).toBe(fileName);
    for (const patch of [{ fileName: "desktop.rpm" }, { path: "https://other.invalid/desktop.rpm" },
      { path: "/downloads/../desktop.rpm" }, { sha256: "wrong" }, { bytes: 2_000_000_001 },
      { bytes: 0 }, { version: "0.3.32-2" }, { format: "DEB" }])
      expect(() => catalogManualRelease({ fedora: { ...fedoraEntry, ...patch } }, "0.3.30", "fedora-x64")).toThrow();
    expect(() => catalogManualRelease({ packages: [entry] }, "0.3.30", "fedora-x64")).toThrow();
  });
  it("downloads the verified RPM and hands it to the system installer without quitting", async () => {
    const { controller, handoff, request, directory } = await fixture({ packageKind: "fedora-x64",
      installAction: "system-installer", catalog: fedoraCatalog, body: rpmBytes });
    expect(controller.state()).toMatchObject({ installAction: "system-installer", supportsForceRestart: false });
    expect(await controller.check(true)).toMatchObject({ phase: "ready", availableVersion: "0.3.32" });
    expect(request.mock.calls[0]?.[0]).toBe("https://www.mycellios.com/public/v1/desktop-downloads");
    expect(await readFile(path.join(directory, fedoraEntry.fileName))).toEqual(Buffer.from(rpmBytes));
    await controller.install();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(controller.state()).toMatchObject({
      phase: "ready", installPending: false, handoffComplete: true,
      message: "Opened the system installer. Restart Mycellios when it finishes.",
    }));
  });
  it("keeps an unchanged staged RPM ready after a failed system installer handoff", async () => {
    const { controller, handoff } = await fixture({ packageKind: "fedora-x64",
      installAction: "system-installer", catalog: fedoraCatalog, body: rpmBytes });
    handoff.mockRejectedValueOnce(new ManualUpdateDiskSpaceError());
    await controller.check(true);
    await controller.install();
    await vi.waitFor(() => expect(controller.state()).toMatchObject({
      phase: "ready", installPending: false, message: "Free at least 6 GB of disk space before restarting to update." }));
    expect(controller.state().handoffComplete).not.toBe(true);
    await controller.install();
    await vi.waitFor(() => expect(handoff).toHaveBeenCalledTimes(2));
  });
});

const dmgName = "Mycellios-Desktop-0.3.41-macos-arm64-adhoc-ea645147545f.dmg";
const macosCatalog = {
  ...catalog,
  packages: [
    ...catalog.packages,
    { id: "macos-arm64", format: "DMG", version: "0.3.41", fileName: dmgName,
      path: `/downloads/desktop/releases/0.3.41/${dmgName}`, bytes: 42, sha256: "b".repeat(64),
      source: { path: "/downloads/desktop/releases/0.3.41/Mycellios-Desktop-0.3.41-macos-source-553948e.tar.gz", sha256: "c".repeat(64) } },
  ],
};

describe("official macOS disk images", () => {
  it.each(["macos-arm64", "macos-x64"] as const)("accepts the unified preview catalog for %s, including the installed version", async kind => {
    const fileName = `Mycellios-Desktop-0.3.52-${kind}-preview.dmg`;
    const item = { ...macosCatalog.packages.at(-1)!, id: kind, version: "0.3.52", fileName,
      path: `/downloads/desktop/releases/0.3.52/${fileName}` };
    const feed = { packages: [item] };
    expect(catalogManualRelease(feed, "0.3.51", kind)).toMatchObject({ version: "0.3.52", fileName });
    expect(catalogManualRelease(feed, "0.3.52", kind)).toBeNull();
    const { controller, handoff } = await fixture({ packageKind: kind, catalog: feed, autoDownload: () => false });
    expect(await controller.check(true)).toMatchObject({ phase: "available", availableVersion: "0.3.52" });
    expect(handoff).not.toHaveBeenCalled();
    expect(() => catalogManualRelease({ packages: [{ ...item, id: kind === "macos-arm64" ? "macos-x64" : "macos-arm64" }] }, "0.3.51", kind)).toThrow();
  });

  it("selects the disk image for the running architecture", () => {
    expect(catalogManualRelease(macosCatalog, "0.3.40", "macos-arm64")).toMatchObject({
      version: "0.3.41", fileName: dmgName,
      url: "https://www.mycellios.com" + macosCatalog.packages.at(-1)!.path });
    // The Intel entry is absent until it is published.
    expect(() => catalogManualRelease(macosCatalog, "0.3.40", "macos-x64")).toThrow();
    // Another platform never borrows it.
    expect(catalogManualRelease(macosCatalog, "0.3.40", "windows-x64")).toBeNull();
  });
  it("rejects a disk image whose name does not belong to the version or architecture", () => {
    const patch = (fileName: string) => ({ packages: [...macosCatalog.packages.slice(0, -1),
      { ...macosCatalog.packages.at(-1)!, fileName, path: `/downloads/desktop/releases/0.3.41/${fileName}` }] });
    expect(() => catalogManualRelease(patch("Mycellios-Desktop-0.3.40-macos-arm64-adhoc-ea645147545f.dmg"), "0.3.39", "macos-arm64")).toThrow();
    expect(() => catalogManualRelease(patch("Mycellios-Desktop-0.3.41-macos-x64-adhoc-ea645147545f.dmg"), "0.3.40", "macos-arm64")).toThrow();
    expect(() => catalogManualRelease(patch("Mycellios-Desktop-0.3.41-macos-arm64.dmg"), "0.3.40", "macos-arm64")).toThrow();
  });
});

describe("download source", () => {
  const github = `https://github.com/Mycellios/mycellios/releases/download/desktop-v${entry.version}-windows-preview/${entry.fileName}`;
  async function source(installer: (url: string) => Response, sha256 = entry.sha256) {
    const directory = await mkdtemp(path.join(os.tmpdir(), "manual-update-source-")); folders.push(directory);
    const downloads: string[] = [];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/public/v1/desktop-downloads")) return new Response(JSON.stringify(catalog));
      downloads.push(url);
      return installer(url);
    });
    const published: ManualRelease = { version: entry.version, fileName: entry.fileName, bytes: entry.bytes, sha256, url: github };
    const controller = new ManualUpdateController({ version: "0.3.13", directory: () => directory, fetch: request,
      busy: () => false, prepare: async () => true, handoff: vi.fn(async () => {}), backgroundDownloads: true,
      publishedRelease: async () => published });
    return { controller, downloads, directory };
  }
  const githubDown = (url: string) => url.startsWith("https://github.com/") ? new Response(null, { status: 503 }) : new Response(bytes);

  it("downloads the identical published file from GitHub before the website", async () => {
    const { controller, downloads, directory } = await source(() => new Response(bytes));
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: entry.version });
    expect(downloads).toEqual([github]);
    expect(await readFile(path.join(directory, entry.fileName))).toEqual(Buffer.from(bytes));
  });

  it("falls back to the website copy when the GitHub download fails", async () => {
    const { controller, downloads } = await source(githubDown);
    expect(await controller.check(false)).toMatchObject({ phase: "ready", availableVersion: entry.version });
    expect(downloads).toEqual([github, `https://www.mycellios.com${entry.path}`]);
  });

  it("never treats a different file as a fallback copy", async () => {
    const { controller, downloads } = await source(githubDown, "0".repeat(64));
    await controller.check(true);
    expect(downloads).toEqual([github]);
    expect(controller.state().phase).not.toBe("ready");
  });
});
