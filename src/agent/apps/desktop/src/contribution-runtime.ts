import { contributionComponent } from "./contribution-component.js";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { nodeEnrollmentBundleSchema } from "../../../../contracts/node-control.js";
import {
  DESKTOP_RUNTIME_SETUP_PROGRESS_MAX_BYTES, parseDesktopRuntimeSetupProgress,
  type DesktopRuntimeSetupProgress, type DesktopRuntimeSetupStage, type DesktopRuntimeStatus,
} from "../../../../contracts/desktop-runtime.js";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";

export const CONTRIBUTION_ORIGIN = "https://www.mycellios.com";

/**
 * A development build may also accept one explicit loopback page (the production-API
 * preview), so the native runtime can be tried from a local UI. Packaged builds never do.
 */
export function developmentContributionOrigin(packaged: boolean, value: string | undefined): string | undefined {
  if (packaged || !value) return undefined;
  try {
    const url = new URL(value);
    const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    return loopback && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash ? url.origin : undefined;
  } catch { return undefined; }
}

export function mayManageContribution(sender: string, mainFrame: boolean, developmentOrigin?: string) {
  if (!mainFrame) return false;
  try {
    const url = new URL(sender);
    if (url.username || url.password) return false;
    if (developmentOrigin && url.origin === developmentOrigin) return true;
    return url.origin === CONTRIBUTION_ORIGIN &&
      (url.pathname === "/dashboard" || url.pathname === "/agent" || url.pathname.startsWith("/agent/"));
  } catch { return false; }
}

/**
 * Development builds may borrow a verified runtime descriptor instead of their own
 * (missing) bundled one. The value is an installed Desktop's resources directory (its
 * `contribution/` holds the pinned descriptor and the privileged scripts), or a
 * directory or `runtime.json` holding only a pinned component descriptor, such as the
 * `runtime-component` output of the packaging scripts. A descriptor without scripts
 * uses this source tree's own copies of them. Packaged builds never borrow anything.
 */
export function developmentContributionResources(input: {
  packaged: boolean; platform: NodeJS.Platform; value: string | undefined; sourceScripts: string;
  exists?: (file: string) => boolean;
}): { resources: string; manifest?: string; scripts?: string } | undefined {
  const { packaged, platform, value, sourceScripts } = input;
  const exists = input.exists ?? existsSync;
  if (packaged || !value || /[\0\r\n]/.test(value) || !path.isAbsolute(value)) return undefined;
  const installer = INSTALL_SCRIPT[platform];
  if (!installer) return undefined;
  const bundled = path.join(value, "contribution");
  if (exists(path.join(bundled, "runtime.json"))) {
    return exists(path.join(bundled, installer)) ? { resources: value } : { resources: value, scripts: sourceScripts };
  }
  const manifest = value.endsWith(".json") ? value : path.join(value, "runtime.json");
  if (!exists(manifest) || !exists(path.join(sourceScripts, installer))) return undefined;
  return { resources: path.dirname(manifest), manifest, scripts: sourceScripts };
}

const INSTALL_SCRIPT: Partial<Record<NodeJS.Platform, string>> = {
  win32: "install-runtime.ps1", linux: "install-runtime.sh", darwin: "install-runtime-macos.sh",
};

export class ContributionRuntime {
  private installing = false;
  /** The setup running now: its status when it started, Desktop's own stage and the installer's file. */
  private setup?: { before: DesktopRuntimeStatus; stage: DesktopRuntimeSetupProgress; progressFile?: string };
  constructor(private readonly options: {
    platform: NodeJS.Platform;
    arch?: NodeJS.Architecture;
    resources: string;
    /** The pinned runtime descriptor; defaults to `<resources>/contribution/runtime.json`. */
    manifest?: string;
    /** The privileged scripts; defaults to `<resources>/contribution`. */
    scripts?: string;
    userData: string;
    programFiles: string;
    programData: string;
    linuxRoot?: string;
    linuxConfig?: string;
    macRoot?: string;
    macConfig?: string;
    run?: (executable: string, args: string[]) => Promise<number>;
    serviceRegistered?: () => Promise<boolean>;
    now?: () => number;
    fetch?: typeof fetch;
  }) {}

  private scriptRoot() {
    return this.options.scripts ?? path.join(this.options.resources, "contribution");
  }

  private manifestPath() {
    return this.options.manifest ?? path.join(this.options.resources, "contribution", "runtime.json");
  }

  /** Platforms whose installer can resume a retained identity with a fresh pairing. */
  private resumable() {
    return this.options.platform === "win32" || this.options.platform === "darwin";
  }

  private supported() {
    return ["win32", "linux", "darwin"].includes(this.options.platform) &&
      (this.options.platform !== "darwin" || (this.options.arch ?? process.arch) === "arm64");
  }

  private layout() {
    const mac = this.options.platform === "darwin";
    const unix = mac || this.options.platform === "linux";
    return {
      unix,
      root: mac ? this.options.macRoot ?? "/Library/Application Support/Mycellios/Product" : unix ? this.options.linuxRoot ?? "/opt/mycellios" : path.join(this.options.programFiles, "Mycellios"),
      config: mac ? this.options.macConfig ?? "/Library/Application Support/Mycellios/Configuration/node.json" : unix ? this.options.linuxConfig ?? "/etc/mycellios/node.json" : path.join(this.options.programData, "Mycellios", "Configuration", "node.json"),
    };
  }

  private privileged(script: string, arguments_: string[], windowsArguments: string[]) {
    const run = this.options.run ?? runInstaller;
    if (this.options.platform === "darwin") {
      const command = ["/bin/sh", script, ...arguments_].map(shellQuote).join(" ");
      const literal = '"' + command.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
      return run("/usr/bin/osascript", ["-e", "do shell script " + literal + " with administrator privileges"]);
    }
    return this.options.platform === "linux" ? run("pkexec", [script, ...arguments_]) : run("powershell.exe", windowsArguments);
  }

  /**
   * While a setup or repair runs, the page polls this for its stage. It answers from the
   * status taken when that setup started instead of probing the installation it is changing.
   */
  async status(): Promise<DesktopRuntimeStatus> {
    const setup = this.setup;
    if (this.installing && setup) return { ...setup.before, installing: true, setup: await this.setupProgress(setup) };
    return this.readStatus();
  }

  /** The elevated installer's stage once it has written one, otherwise Desktop's own. */
  private async setupProgress(setup: NonNullable<ContributionRuntime["setup"]>): Promise<DesktopRuntimeSetupProgress> {
    if (setup.progressFile) {
      const raw = await readPrivateFile(setup.progressFile, DESKTOP_RUNTIME_SETUP_PROGRESS_MAX_BYTES);
      if (raw) {
        try {
          const reported = parseDesktopRuntimeSetupProgress(JSON.parse(raw));
          if (reported) return reported;
        } catch { /* A partial or foreign file is no progress. */ }
      }
    }
    return setup.stage;
  }

  private setStage(stage: DesktopRuntimeSetupStage, percent?: number) {
    if (!this.setup) return;
    this.setup.stage = percent === undefined ? { stage } : { stage, percent: Math.max(0, Math.min(100, Math.floor(percent))) };
  }

  private async readStatus(): Promise<DesktopRuntimeStatus> {
    const { unix, root, config: configPath } = this.layout();
    let installed = false;
    try { const info = await lstat(path.join(root, "bin", unix ? "node" : "node.exe")); installed = info.isFile() && !info.isSymbolicLink(); } catch {}
    let enrolled = false;
    let protectedConfiguration = false;
    let nodeId: string | null = null;
    try {
      const info = await lstat(configPath);
      // An inaccessible existing service is never permission to create another identity.
      enrolled = true;
      if (info.isFile() && !info.isSymbolicLink() && info.size <= 64 * 1024) {
        const config = JSON.parse(await readFile(configPath, "utf8"));
        if (typeof config.nodeId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(config.nodeId)) nodeId = config.nodeId;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") enrolled = true;
      protectedConfiguration = ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");
    }
    // Service configuration remains private. Only root/admin publishes this non-secret descriptor.
    if (enrolled && installed && protectedConfiguration && !nodeId) {
      try {
        const publicPath = path.join(root, "desktop-node.json");
        const info = await lstat(publicPath);
        if (unix && process.platform !== "win32" && (info.uid !== 0 || (info.mode & 0o022) !== 0)) throw new Error("Untrusted descriptor");
        const value = JSON.parse(await readPrivateFile(publicPath, 4096) ?? "null");
        if (value?.schema === "mycellios-desktop-runtime-status/1" && typeof value.nodeId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value.nodeId)) nodeId = value.nodeId;
      } catch { /* An existing but unreadable identity is never permission to replace it. */ }
    }
    let version: string | null = null;
    try {
      const raw = await readPrivateFile(path.join(root, unix ? "app/manifest.json" : "package.json"), 64 * 1024);
      const value = JSON.parse(raw ?? "null");
      if (typeof value?.version === "string" && /^\d+\.\d+\.\d+$/.test(value.version)) version = value.version;
    } catch {}
    let upgradeAvailable = false;
    if (this.options.platform === "win32" && installed && enrolled) {
      let trusted = true;
      try { await lstat(path.join(root, "app", RUNTIME_COMPONENT_TRUST_FILE)); }
      catch (error) { trusted = (error as NodeJS.ErrnoException).code !== "ENOENT"; }
      upgradeAvailable = !trusted && await this.pinnedRuntimeUpgrades();
    }
    // An identity whose program or service is gone (an uninstall that kept data, or a
    // repair cut short) can only be resumed; it never becomes a fresh enrollment.
    const repairable = this.resumable() && this.supported() && enrolled &&
      (!installed || !await (this.options.serviceRegistered ??
        (this.options.platform === "darwin" ? macServiceRegistered : windowsServiceRegistered))());
    return { supported: this.supported(), installed, enrolled, nodeId, version, installing: this.installing, upgradeAvailable, repairable };
  }

  async identify(): Promise<DesktopRuntimeStatus> {
    if (!this.supported()) throw new Error("Contribution setup is not available on this platform.");
    if (this.installing) throw new Error("Contribution setup is already running.");
    const before = await this.readStatus();
    if (!before.installed || !before.enrolled) return before;
    this.installing = true;
    try {
      const root = this.scriptRoot();
      const script = this.options.platform === "darwin" ? "describe-runtime-macos.sh" : "describe-runtime.sh";
      const code = await this.privileged(path.join(root, script), [], ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "describe-runtime.ps1")]);
      if (code !== 0) throw new Error("The existing runtime identity could not be read. No identity was changed.");
      return { ...await this.readStatus(), installing: false };
    } finally { this.installing = false; }
  }

  async enroll(value: unknown): Promise<DesktopRuntimeStatus> {
    return this.install(value, false);
  }

  /**
   * Windows and macOS repair: this PC keeps its runtime identity but lost the installed
   * program or its service (for example after an uninstall that kept data). Reinstalls the
   * verified package and resumes that same identity with a fresh account pairing; it never
   * creates another.
   */
  async repair(value: unknown): Promise<DesktopRuntimeStatus> {
    if (!this.resumable()) throw new Error("Runtime repair is not available on this platform.");
    return this.install(value, true);
  }

  private async install(value: unknown, resume: boolean): Promise<DesktopRuntimeStatus> {
    if (!this.supported()) throw new Error("Contribution setup is not available on this platform.");
    if (this.installing) throw new Error("Contribution setup is already running.");
    const parsed = nodeEnrollmentBundleSchema.safeParse(value);
    if (!parsed.success) throw new Error("Invalid contribution pairing request.");
    const bundle = parsed.data;
    if (bundle.coordinatorUrl !== CONTRIBUTION_ORIGIN ||
      Date.parse(bundle.expiresAt) <= (this.options.now?.() ?? Date.now()))
      throw new Error("This pairing request expired or belongs to another server.");
    this.installing = true;
    let grantPath: string | undefined;
    const grants = path.join(this.options.userData, "runtime-pairing");
    try {
      const before = await this.readStatus();
      if (!resume && before.enrolled) throw new Error("This computer already has a runtime identity. Manage the existing node instead.");
      if (resume && !before.repairable) throw new Error("There is no runtime to repair on this computer.");
      this.setup = { before, stage: { stage: "verifying" } };
      const root = this.scriptRoot();
      const mac = this.options.platform === "darwin";
      const { file: msi, sha256 } = await this.bundledRuntime(true);
      // A retained Windows program that predates signed component updates is lifted inside
      // the same elevated run, so neither setup nor repair needs a separate update prompt.
      const upgradeLegacy = this.options.platform === "win32" && await this.pinnedRuntimeUpgrades();
      if (Date.parse(bundle.expiresAt) <= (this.options.now?.() ?? Date.now())) throw new Error("This pairing request expired. Request a new pairing before installation.");
      await mkdir(grants, { recursive: true, mode: 0o700 });
      grantPath = path.join(grants, `${bundle.enrollmentId}.json`);
      await removeSetupFiles(grants, bundle.enrollmentId, false);
      await writePrivateFile(grantPath, JSON.stringify(bundle));
      // The elevated script and the node installer report their stages beside the grant.
      this.setup.progressFile = `${grantPath}.progress`;
      this.setStage("awaiting-approval");
      // The one operating-system prompt of this setup or repair.
      const code = await this.privileged(path.join(root, mac ? "install-runtime-macos.sh" : "install-runtime.sh"), [msi, sha256, grantPath, ...(resume && mac ? ["--resume"] : [])], [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "install-runtime.ps1"),
        "-Msi", msi, "-ExpectedSha256", sha256, "-Enrollment", grantPath, ...(resume ? ["-Resume"] : []),
        ...(upgradeLegacy ? ["-UpgradeLegacy"] : []),
      ]);
      if (code !== 0) {
        if (code === 1223) throw new Error("Installation was cancelled.");
        // The elevated script writes a fixed code or a path-free exception line.
        const reason = (await readPrivateFile(`${grantPath}.result`, 256).catch(() => null))?.trim();
        console.warn("Contribution setup failed", { code, reason: reason && /^[\w .,:'()<>-]{1,240}$/.test(reason) ? reason : undefined });
        throw new Error("Contribution setup did not complete. Your existing data was retained.");
      }
      const result = await this.readStatus();
      if (!result.installed || !result.enrolled) throw new Error("Contribution setup has not been confirmed.");
      return { ...result, installing: false };
    } finally {
      if (grantPath) await removeSetupFiles(grants, path.basename(grantPath, ".json"), true);
      this.setup = undefined;
      this.installing = false;
    }
  }

  /**
   * One-time lift of an enrolled Windows runtime that predates signed component
   * updates. The MSI MajorUpgrade replaces product files only; the identity,
   * configuration and service stay as they are.
   */
  async upgrade(): Promise<DesktopRuntimeStatus> {
    if (this.options.platform !== "win32") throw new Error("Runtime upgrade is not available on this platform.");
    if (this.installing) throw new Error("Contribution setup is already running.");
    const before = await this.readStatus();
    if (!before.upgradeAvailable) return before;
    this.installing = true;
    try {
      const { file: msi, sha256 } = await this.bundledRuntime();
      const root = this.scriptRoot();
      const code = await this.privileged(path.join(root, "upgrade-runtime.ps1"), [], [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "upgrade-runtime.ps1"),
        "-Msi", msi, "-ExpectedSha256", sha256,
      ]);
      if (code !== 0) throw new Error(code === 1223 ? "The update was cancelled." : "The runtime update did not complete. The previous runtime was kept.");
      const result = await this.readStatus();
      if (!result.installed || !result.enrolled || result.upgradeAvailable) throw new Error("The runtime update has not been confirmed.");
      return { ...result, installing: false };
    } finally {
      this.installing = false;
    }
  }

  private async pinnedManifest() {
    const linux = this.options.platform === "linux";
    const mac = this.options.platform === "darwin";
    const expectedFile = mac ? "mycellios-runtime.pkg" : linux ? "mycellios-runtime.deb" : "mycellios-runtime.msi";
    const manifest = JSON.parse(await readFile(this.manifestPath(), "utf8"));
    if (!["mycellios-desktop-runtime/1", "mycellios-desktop-runtime/2"].includes(manifest?.schema) ||
      manifest.file !== expectedFile || typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256))
      throw new Error("The bundled runtime could not be verified.");
    return { manifest, expectedFile, sha256: manifest.sha256 as string };
  }

  /** The pinned runtime package, downloaded if needed and verified against its hash. */
  private async bundledRuntime(reportStages = false) {
    const { manifest, expectedFile, sha256 } = await this.pinnedManifest();
    const file = manifest.schema === "mycellios-desktop-runtime/2"
      ? await contributionComponent(manifest, expectedFile, path.join(this.options.userData, "runtime-components"), this.options.fetch,
        reportStages ? (received, total) => this.setStage("downloading-runtime", total > 0 ? (received / total) * 100 : undefined) : undefined)
      : path.join(path.dirname(this.manifestPath()), manifest.file);
    if (reportStages) this.setStage("verifying");
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("The bundled runtime could not be verified.");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest("hex") !== sha256) throw new Error("The bundled runtime could not be verified.");
    return { file, sha256 };
  }

  /** True when the pinned package can perform the one-time hop to signed component updates. */
  private async pinnedRuntimeUpgrades() {
    try { return !LEGACY_RUNTIME_SHA256.has((await this.pinnedManifest()).sha256); }
    catch { return false; }
  }
}

/**
 * Pinned runtime packages built before signed component updates. Desktop never
 * offers them as an upgrade: installing one would not add the updater.
 */
export const LEGACY_RUNTIME_SHA256: ReadonlySet<string> = new Set([
  "c0972d061e9f0cebea428e65536bc7e8c6013135f176a0c530181aa12a6734fc",
]);

/** Written by the node installer since signed component updates (scripts/stage-node-installer.mjs). */
export const RUNTIME_COMPONENT_TRUST_FILE = "component-update-trust.json";

/**
 * Removes one setup's pairing grant (when asked), result code, progress file and any temporary
 * progress file an interrupted elevated writer left behind.
 */
async function removeSetupFiles(directory: string, enrollmentId: string, includeGrant: boolean) {
  const grant = `${enrollmentId}.json`;
  let names: string[] = [];
  try { names = await readdir(directory); } catch { /* nothing to remove */ }
  const leftovers = names.filter(name => name.startsWith(`${grant}.progress.`) && name.endsWith(".tmp"));
  await Promise.all([
    // The account grant must not survive the setup; a failure to remove it is not hidden.
    ...(includeGrant ? [rm(path.join(directory, grant), { force: true })] : []),
    ...[`${grant}.result`, `${grant}.progress`, ...leftovers].map(name => rm(path.join(directory, name), { force: true }).catch(() => undefined)),
  ]);
}

function shellQuote(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error("Invalid installer path.");
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/**
 * Upper bound for one privileged setup run (elevation prompt, MSI and node bootstrap).
 * Runtime MSIs built since afterInstallExecute (scripts/build-node-msi.mjs) upgrade in place:
 * only changed files are written and nothing is removed first, so an upgrade costs a fraction of
 * a fresh install, and a fresh install writes the ~34,000 files once (about half of the old
 * remove-then-reinstall upgrade that took over 25 minutes on an ordinary disk). 45 minutes keeps
 * that old upgrade (still what a runtime pinned before the change performs, ~30 minutes) with
 * margin, and is several times a fresh install, instead of leaving a stuck setup for 90 minutes.
 */
export const INSTALL_TIMEOUT_MS = 45 * 60_000;

/** Windows service presence; any answer other than "does not exist" (1060) counts as present. */
function windowsServiceRegistered(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("sc.exe", ["query", "MycelliosNode"], { windowsHide: true, shell: false, stdio: "ignore" });
    const timeout = setTimeout(() => { child.kill(); resolve(true); }, 10_000);
    child.once("error", () => { clearTimeout(timeout); resolve(true); });
    child.once("exit", (code) => { clearTimeout(timeout); resolve(code !== 1060); });
  });
}

/** launchd daemon presence; only "could not find service" (113) counts as absent. */
function macServiceRegistered(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("/bin/launchctl", ["print", "system/io.mycellios.node"], { shell: false, stdio: "ignore" });
    const timeout = setTimeout(() => { child.kill(); resolve(true); }, 10_000);
    child.once("error", () => { clearTimeout(timeout); resolve(true); });
    child.once("exit", (code) => { clearTimeout(timeout); resolve(code !== 113); });
  });
}

function runInstaller(executable: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, shell: false, stdio: "ignore" });
    // See INSTALL_TIMEOUT_MS: an old-style upgrade replaced ~34,000 files in one Windows
    // Installer transaction; incremental upgrades write only the changed ones.
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Contribution setup timed out.")); }, INSTALL_TIMEOUT_MS);
    child.once("error", () => { clearTimeout(timeout); reject(new Error("Could not start contribution setup.")); });
    child.once("exit", (code) => { clearTimeout(timeout); resolve(code ?? -1); });
  });
}
