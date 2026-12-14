import type { DesktopUpdateState } from "@mycellios/contracts";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fetchDesktopArtifact } from "./published-desktop-release.js";
import { ManualUpdateInProgressError } from "./manual-update-lock.js";
import { downloadDifferential } from "./manual-update-differential.js";

const GITHUB_RELEASES = "https://github.com/Mycellios/mycellios/releases/download/";
/** A real local file (never a link) that a differential download may read blocks from. */
async function verifyManualInstallerExists(file: string): Promise<boolean> {
  return lstat(file).then(info => info.isFile(), () => false);
}

const ORIGIN = "https://www.mycellios.com";
/** Fedora RPMs are published as the optional `fedora` entry of the extended catalog. */
export const DESKTOP_CATALOG_URL = `${ORIGIN}/public/v1/desktop-downloads`;
export const DESKTOP_CATALOG_ALL_URL = `${ORIGIN}/public/v1/desktop-downloads?include=macos-all`;
const MAX_BYTES = 2_000_000_000;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const MIN_INSTALL_BYTES = 6 * 1024 ** 3;
/** A download is abandoned (and the next source tried) after this long without data. */
const DOWNLOAD_STALL_MS = 60_000;

/** The package this installation owns; each one is published under its own entry. */
export type ManualPackageKind = "windows-x64" | "fedora-x64" | "linux-x64" | "macos-arm64" | "macos-x64";

const escapeVersion = (value: string) => value.replaceAll(".", "\\.");
const PACKAGES: Record<ManualPackageKind, { format: "EXE" | "RPM" | "DEB" | "DMG"; entry: "packages" | "fedora"; fileName: (version: string) => RegExp }> = {
  "windows-x64": { format: "EXE", entry: "packages", fileName: version => new RegExp(`^Mycellios-Desktop-${escapeVersion(version)}-windows-x64-pilot\\.exe$`) },
  "linux-x64": { format: "DEB", entry: "packages", fileName: version => new RegExp(`^Mycellios-Desktop-${escapeVersion(version)}-linux-x64-pilot\\.deb$`) },
  // The RPM builder appends its own build revision after the first one.
  "fedora-x64": { format: "RPM", entry: "fedora", fileName: version => new RegExp(`^Mycellios-Desktop-${escapeVersion(version)}(-\\d+)?-fedora-x86_64\\.rpm$`) },
  // Current unified releases use preview; retain earlier ad-hoc package names.
  "macos-arm64": { format: "DMG", entry: "packages", fileName: version => new RegExp(`^Mycellios-Desktop-${escapeVersion(version)}-macos-arm64-(?:preview|adhoc-[a-f0-9]+)\\.dmg$`) },
  "macos-x64": { format: "DMG", entry: "packages", fileName: version => new RegExp(`^Mycellios-Desktop-${escapeVersion(version)}-macos-x64-(?:preview|adhoc-[a-f0-9]+)\\.dmg$`) },
};

export class ManualUpdateDiskSpaceError extends Error {
  constructor() { super("Free at least 6 GB of disk space before restarting to update."); }
}

export class ManualUpdatePreflightError extends Error {
  constructor(readonly reason: NonNullable<DesktopUpdateState["installerError"]>, message: string) {
    super(message);
  }
}

class ManualUpdateWorkPending extends Error {}

export type ManualUpdateHandoff = {
  signal: AbortSignal;
  report(check: DesktopUpdateState["installerCheck"]): void;
  commit(): void;
};

export async function requireManualUpdateSpace(profile: string, executable: string): Promise<void> {
  const volumes = await Promise.all([statfs(profile), statfs(path.dirname(executable))]);
  if (volumes.some(volume => volume.bavail * volume.bsize < MIN_INSTALL_BYTES)) throw new ManualUpdateDiskSpaceError();
}

export type ManualRelease = { version: string; url: string; fileName: string; sha256: string; bytes: number };
export function newerRelease(candidate: string, current: string): boolean {
  if (!VERSION.test(candidate) || !VERSION.test(current)) return false;
  const a = candidate.split(".").map(Number), b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i]! > b[i]!; }
  return false;
}
export function windowsManualRelease(catalog: unknown, current: string): ManualRelease | null {
  return catalogManualRelease(catalog, current, "windows-x64");
}

function catalogEntry(catalog: unknown, kind: ManualPackageKind): Record<string, unknown> {
  if (!catalog || typeof catalog !== "object") throw Error("Invalid release catalog");
  const spec = PACKAGES[kind];
  if (spec.entry === "fedora") {
    const fedora = (catalog as { fedora?: unknown }).fedora;
    if (!fedora || typeof fedora !== "object") throw Error("Fedora release is unavailable");
    return fedora as Record<string, unknown>;
  }
  const packages = (catalog as { packages?: unknown }).packages;
  if (!Array.isArray(packages) || packages.length > 32) throw Error("Invalid release catalog");
  const matches = packages.filter(item => item && typeof item === "object" && (item as Record<string, unknown>).id === kind);
  if (matches.length !== 1) throw Error(`${kind} release is unavailable`);
  return matches[0] as Record<string, unknown>;
}

/** The official catalog entry for this installation, never a renderer-supplied path. */
export function catalogManualRelease(catalog: unknown, current: string, kind: ManualPackageKind = "windows-x64"): ManualRelease | null {
  const spec = PACKAGES[kind];
  const item = catalogEntry(catalog, kind);
  if (typeof item.version !== "string" || !VERSION.test(item.version)) throw Error("Invalid release version");
  const version = item.version;
  if (typeof item.fileName !== "string" || !spec.fileName(version).test(item.fileName) || item.format !== spec.format ||
      (item.path !== `/downloads/desktop/releases/${version}/${item.fileName}` &&
       item.path !== `/downloads/desktop/releases/${version}/${item.fileName}?sha256=${item.sha256}`) ||
      typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !Number.isSafeInteger(item.bytes) || (item.bytes as number) <= 0 || (item.bytes as number) > MAX_BYTES)
    throw Error(`Invalid ${kind} release artifact`);
  return newerRelease(version, current) ? { version, fileName: item.fileName,
    url: ORIGIN + item.path, sha256: item.sha256, bytes: item.bytes as number } : null;
}
export async function verifyManualInstaller(file: string, release: ManualRelease): Promise<void> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== release.bytes) throw Error("Installer size differs");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== release.sha256) throw Error("Installer checksum differs");
}

/** Downloads may run in the background; installation always needs an explicit request. */
export class ManualUpdateController {
  private current: DesktopUpdateState;
  private release: ManualRelease | null = null;
  /** Another feed's URL for the identical file (same name, size and SHA-256). */
  private mirror: string | null = null;
  private file: string | null = null;
  private operation: Promise<DesktopUpdateState> | null = null;
  private intent = 0;
  private committed = false;
  private preflight: AbortController | null = null;
  private checkRequested = false;
  private force = false;
  constructor(private readonly options: {
    version: string; directory(): string;
    fetch?: typeof fetch;
    busy(): boolean;
    prepare(): Promise<boolean>;
    handoff(file: string, release: ManualRelease, force: boolean, attempt: ManualUpdateHandoff): Promise<void>;
    /** Defaults to the Windows installer; the RPM/DEB entries use their own catalog and handoff. */
    packageKind?: ManualPackageKind;
    verifyPublisher?(file: string): Promise<void>;
    catalogUrl?: string;
    installAction?: "restart" | "system-installer";
    pause?: (ms: number) => Promise<void>;
    backgroundDownloads?: boolean;
    autoDownload?: () => boolean;
    publishedRelease?: () => Promise<ManualRelease | null>;
  }) {
    this.current = { phase: "idle", installAction: options.installAction ?? "restart",
      supportsForceRestart: options.installAction !== "system-installer",
      currentVersion: options.version, availableVersion: null,
      percent: null, message: null, checkedAt: null };
  }
  state() { return { ...this.current }; }
  private fail(error?: unknown) { this.committed = false; this.current = { ...this.current, phase: this.file ? "ready" : "error",
    installPending: false, restartMode: undefined, waitingFor: undefined, installerCheck: undefined, installCommitted: undefined,
    installerError: error instanceof ManualUpdatePreflightError ? error.reason : undefined,
    message: error instanceof ManualUpdateDiskSpaceError || error instanceof ManualUpdateInProgressError ? error.message : "Could not complete the update. Try again." }; }
  check(userInitiated: boolean): Promise<DesktopUpdateState> {
    if ((!userInitiated && !this.options.backgroundDownloads) || this.current.installPending) return Promise.resolve(this.state());
    if (userInitiated) this.checkRequested = true;
    if (this.operation) return this.operation;
    this.operation = this.runCheck().finally(() => { this.operation = null; this.checkRequested = false; });
    return this.operation;
  }
  private async runCheck() {
    const previous = this.state();
    const staged = this.file && this.release ? { file: this.file, release: this.release, mirror: this.mirror } : null;
    const restoreStaged = () => {
      if (!staged) return;
      this.file = staged.file;
      this.release = staged.release;
      this.mirror = staged.mirror;
      this.current = previous;
    };
    if (!staged) this.current = { ...this.current, phase: "checking", message: null };
    try {
      // The published GitHub release comes first: for the same version its CDN is far
      // faster than the website, which stays the fallback for the identical file.
      const feeds: Promise<ManualRelease | null>[] = [];
      if (this.options.publishedRelease) feeds.push(Promise.resolve().then(() => this.options.publishedRelease!()));
      feeds.push(this.catalogRelease());
      const results = await Promise.allSettled(feeds);
      if (this.current.installPending) return this.state();
      const available = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
      if (!available.length) throw Error("Release feeds unavailable");
      const release = available.reduce<ManualRelease | null>((latest, r) =>
        r && newerRelease(r.version, latest?.version ?? this.options.version) ? r : latest, null);
      if (staged && (!release || !newerRelease(release.version, staged.release.version))) return this.state();
      this.file = null;
      this.release = release;
      this.mirror = available.find(r => r && release && r.url !== release.url && r.version === release.version &&
        r.fileName === release.fileName && r.sha256 === release.sha256 && r.bytes === release.bytes)?.url ?? null;
      this.current = { ...this.current, phase: this.release ? "available" : "idle",
        availableVersion: this.release?.version ?? null, checkedAt: new Date().toISOString(), handoffComplete: false,
        installerError: undefined };
      if (this.release && (this.options.autoDownload?.() ?? true)) {
        await this.runDownload();
        if (this.current.phase === "error") restoreStaged();
      }
    } catch {
      if (staged) restoreStaged();
      else if (this.checkRequested || this.current.availableVersion) this.fail();
      else this.current = previous;
    }
    return this.state();
  }
  private async catalogRelease(): Promise<ManualRelease | null> {
      const response = await (this.options.fetch ?? fetch)(this.options.catalogUrl ?? DESKTOP_CATALOG_URL, {
        redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw Error("Catalog unavailable");
      if (!response.body) throw Error("Empty release catalog");
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let text = "", size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 64_000) throw Error("Catalog too large");
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
      } finally { await reader.cancel().catch(() => undefined); }
      return catalogManualRelease(JSON.parse(text), this.options.version, this.options.packageKind);
  }
  download(): Promise<DesktopUpdateState> {
    if (this.operation) return this.operation;
    this.operation = this.runDownload().then(() => this.state()).finally(() => { this.operation = null; });
    return this.operation;
  }
  private async runDownload() {
    const release = this.release;
    if (!release || this.file) return;
    const directory = this.options.directory();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const destination = path.join(directory, release.fileName);
    let origin = release.url;
    try { await verifyManualInstaller(destination, release); this.file = destination; }
    catch {
      const temporary = destination + ".part";
      let source: string | null = null;
      // Reuse the installer of the running version when both have published block maps.
      const previous = path.join(directory, `Mycellios-Desktop-${this.options.version}-windows-x64-pilot.exe`);
      if ((this.options.packageKind ?? "windows-x64") === "windows-x64" && release.url.startsWith(GITHUB_RELEASES) &&
          await verifyManualInstallerExists(previous)) {
        this.current = { ...this.current, phase: "downloading", percent: 0 };
        try {
          await this.withStall(signal => downloadDifferential({ fetch: this.options.fetch ?? fetch, release, previousFile: previous,
            previousBlockmapUrl: `${GITHUB_RELEASES}desktop-v${this.options.version}-windows-preview/Mycellios-Desktop-${this.options.version}-windows-x64-pilot.exe.blockmap`,
            temporary, signal, progress: written => this.progress(written, release.bytes) }));
          await rename(temporary, destination);
          source = release.url;
        } catch { await rm(temporary, { force: true }); }
      }
      for (const url of source ? [] : [release.url, ...(this.mirror ? [this.mirror] : [])]) {
        this.current = { ...this.current, phase: "downloading", percent: 0 };
        try {
          await this.transfer(url, release, temporary);
          await rename(temporary, destination);
          source = url;
          break;
        } catch { await rm(temporary, { force: true }); }
      }
      if (!source) { this.fail(); return; }
      this.file = destination;
      origin = source;
    }
    // Preserve Windows' normal downloaded-file checks; never remove its zone mark.
    if (process.platform === "win32") {
      try { await writeFile(destination + ":Zone.Identifier", `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${origin}\r\n`, { mode: 0o600 }); }
      catch { this.file = null; this.fail(); return; }
    }
    if (this.options.verifyPublisher) {
      try { await this.options.verifyPublisher(destination); }
      catch {
        this.file = null;
        this.fail(new ManualUpdatePreflightError("verification", "Windows could not verify the installer publisher"));
        return;
      }
    }
    this.current = { ...this.current, phase: "ready", percent: 100, installerError: undefined, message: null };
  }
  /**
   * Stream one source into `temporary`, verifying size and SHA-256. A large installer on a slow
   * link may take longer than any fixed total deadline, so only a stalled transfer is abandoned.
   */
  private stallTimer: (() => void) | null = null;
  private progress(bytes: number, total: number) {
    this.stallTimer?.();
    this.current = { ...this.current, percent: Math.floor(bytes / total * 100) };
  }
  /** Run a transfer that is abandoned only after DOWNLOAD_STALL_MS without progress. */
  private async withStall<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let stall: NodeJS.Timeout | undefined;
    const arm = () => { clearTimeout(stall); stall = setTimeout(() => controller.abort(), DOWNLOAD_STALL_MS); stall.unref?.(); };
    arm();
    this.stallTimer = arm;
    try { return await work(controller.signal); }
    finally { clearTimeout(stall); this.stallTimer = null; }
  }
  private async transfer(url: string, release: ManualRelease, temporary: string) {
    await this.withStall(async signal => {
      const response = await fetchDesktopArtifact(this.options.fetch ?? fetch, url, signal, release.sha256);
      if (!response.ok || !response.body) throw Error("Installer unavailable");
      let bytes = 0;
      const hash = createHash("sha256");
      const check = new Transform({ transform: (chunk: Buffer, _encoding, done) => {
        bytes += chunk.length;
        if (bytes > release.bytes) return done(Error("Installer exceeds catalog size"));
        hash.update(chunk);
        this.progress(bytes, release.bytes);
        done(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as ReadableStream), check,
        createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal });
      if (bytes !== release.bytes || hash.digest("hex") !== release.sha256) throw Error("Installer differs from catalog");
    });
  }
  install(force = false): Promise<DesktopUpdateState> {
    if (force && this.current.phase === "ready" && this.current.installPending && !this.committed && !this.preflight) {
      this.force = true;
      this.current = { ...this.current, restartMode: "now" };
      return Promise.resolve(this.state());
    }
    if (this.current.phase !== "ready" || this.current.installPending || !this.file || !this.release)
      return Promise.resolve(this.state());
    this.force = force;
    this.current = { ...this.current, installPending: true, restartMode: force ? "now" : "whenIdle", waitingFor: "local_work",
      installerError: undefined, message: "Waiting for local tasks and unsaved work…" };
    void this.finishInstall(++this.intent);
    return Promise.resolve(this.state());
  }
  cancelInstall(): Promise<DesktopUpdateState> {
    if (this.committed) return Promise.resolve(this.state());
    if (this.preflight) {
      this.preflight.abort();
      return Promise.resolve(this.state());
    }
    ++this.intent;
    this.force = false;
    this.current = { ...this.current, installPending: false, restartMode: undefined, waitingFor: undefined, message: null };
    return Promise.resolve(this.state());
  }
  private async finishInstall(intent: number) {
    try {
      while (intent === this.intent) {
        // Waiting on an unsaved form must not reread a large installer every second.
        // The second acknowledgement below remains authoritative after hashing.
        const canInterrupt = () => this.force || !this.options.busy();
        this.current = { ...this.current, waitingFor: canInterrupt() ? "unsaved_work" : "local_work" };
        if (canInterrupt() && await this.options.prepare() && canInterrupt()) {
          if (intent !== this.intent) return;
          try { await verifyManualInstaller(this.file!, this.release!); }
          catch (error) { this.file = null; throw error; }
          if (intent !== this.intent) return;
          if (canInterrupt() && await this.options.prepare() && canInterrupt()) {
            if (intent !== this.intent) return;
            this.current = { ...this.current, waitingFor: undefined, installerCheck: "verifying" };
            const preflight = this.preflight = new AbortController();
            try {
              await this.options.handoff(this.file!, this.release!, this.force, {
                signal: preflight.signal,
                report: installerCheck => { this.current = { ...this.current, installerCheck }; },
                commit: () => {
                  preflight.signal.throwIfAborted();
                  if (!canInterrupt()) throw new ManualUpdateWorkPending();
                  this.committed = true;
                  this.current = { ...this.current, installerCheck: undefined, installCommitted: true };
                },
              });
            } catch (error) {
              if (error instanceof ManualUpdateWorkPending && !preflight.signal.aborted) {
                this.current = { ...this.current, waitingFor: "local_work", installerCheck: undefined };
                continue;
              }
              if (!preflight.signal.aborted) throw error;
              this.current = { ...this.current, installPending: false, restartMode: undefined,
                installerCheck: undefined, message: null };
              return;
            } finally {
              this.preflight = null;
            }
            // The system package manager applies the update; the app stays open so the
            // owner can finish work and restart after the installer exits.
            if (this.options.installAction === "system-installer") {
              this.current = { ...this.current, phase: "ready", installPending: false, restartMode: undefined,
                waitingFor: undefined, installerCheck: undefined, installCommitted: undefined, handoffComplete: true, percent: 100,
                message: "Opened the system installer. Restart Mycellios when it finishes." };
            }
            return;
          }
        }
        await (this.options.pause ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(1_000);
      }
    } catch (error) { if (intent === this.intent) this.fail(error); }
  }
}
