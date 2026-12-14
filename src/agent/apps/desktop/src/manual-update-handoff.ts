import { bindWindowsPublisher } from "./windows-update-policy.js";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writePrivateFile } from "./setup-store.js";
import { ManualUpdatePreflightError, type ManualRelease, type ManualUpdateHandoff } from "./manual-update.js";
import { requireNoManualUpdate } from "./manual-update-lock.js";

const UPDATE_JOB = /^--manual-update-job=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;

/** Acknowledge the running package, after acquiring the profile's instance lock. */
export async function acknowledgeManualUpdate(
  profile: string, executable: string, version: string, pid: number, args: readonly string[],
): Promise<void> {
  const job = args.map(arg => UPDATE_JOB.exec(arg)?.[1]).find(Boolean);
  if (!job) return;
  const directory = path.join(profile, "updates", job);
  const request = JSON.parse((await readFile(path.join(directory, "request.json"), "utf8")).replace(/^\uFEFF/, ""));
  const commit = JSON.parse(await readFile(path.join(directory, "commit.json"), "utf8"));
  if (request?.schema !== "mycellios-manual-update/1" || request.version !== version ||
      typeof request.executable !== "string" || request.executable.toLowerCase() !== executable.toLowerCase() ||
      commit?.approved !== true) return;
  await writePrivateFile(path.join(directory, "launch.json"), JSON.stringify({ version, pid }));
}

/** Windows PowerShell 5.1 writes UTF-8 receipts with a byte-order mark. */
export function manualUpdatePhase(contents: string): string | null {
  const state: unknown = JSON.parse(contents.replace(/^\uFEFF/, ""));
  return state !== null && typeof state === "object" && "phase" in state && typeof state.phase === "string"
    ? state.phase : null;
}

export async function openManualUpdateLauncher(
  shell: Pick<typeof import("electron").shell, "writeShortcutLink" | "openPath">,
  directory: string, target: string, args: string[],
): Promise<void> {
  const shortcut = path.join(directory, "update-launcher.lnk");
  // The arguments are fixed PowerShell flags and the private job's local paths.
  // The downloaded installer never becomes the shell shortcut's target.
  if (!shell.writeShortcutLink(shortcut, "create", {
    target,
    cwd: directory,
    args: ["-WindowStyle", "Hidden", ...args.map(arg => `"${arg}"`)].join(" "),
  })) throw Error("Windows could not create the update launcher");
  try {
    const error = await shell.openPath(shortcut);
    if (error) throw Error(`Windows could not open the update launcher: ${error}`);
  } finally {
    await unlink(shortcut).catch(() => undefined);
  }
}

export async function launchManualUpdate(options: {
  profile: string; executable: string; oldPid: number; installer: string;
  release: ManualRelease; reopenUrl: string;
  ownerWindow?: string;
  publisher?: string | null;
  prepareToQuit?(): Promise<void>;
  attempt?: ManualUpdateHandoff;
  /** Test seam: the launcher command. Defaults to Windows PowerShell 5.1. */
  launcher?: { executable: string; args(helper: string, config: string): string[] };
  openLauncherWithShell?(directory: string, executable: string, args: string[]): Promise<void>;
  retryDelaysMs?: readonly number[];
}): Promise<void> {
  // Windows process APIs report long paths, while TEMP/profile inputs can use
  // 8.3 aliases. Resolve the same files before the worker checks process identity.
  const profile = await realpath(options.profile);
  const appExecutable = await realpath(options.executable);
  const installer = await realpath(options.installer);
  const delays = options.retryDelaysMs ?? LAUNCHER_INIT_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt++) {
    options.attempt?.signal.throwIfAborted();
    try {
      return await launchManualUpdateOnce(options, profile, appExecutable, installer, attempt === 0 ? "hidden" : "console");
    } catch (error) {
      if (!(error instanceof LauncherInitFailure)) throw error;
      // Repeating CreateProcess from Electron can fail every time. Let the
      // Windows shell open the same launcher, in a fresh job with the same gates.
      if (options.openLauncherWithShell) {
        options.attempt?.signal.throwIfAborted();
        return await launchManualUpdateOnce(options, profile, appExecutable, installer, "shell");
      }
      if (attempt >= delays.length) throw error;
      await delay(delays[attempt], undefined, { signal: options.attempt?.signal });
    }
  }
}

/** Windows STATUS_DLL_INIT_FAILED (0xC0000142), as Node reports the exit code. */
export const STATUS_DLL_INIT_FAILED = 0xC0000142;
const LAUNCHER_INIT_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

class LauncherInitFailure extends Error {}

async function launchManualUpdateOnce(options: Parameters<typeof launchManualUpdate>[0],
  profile: string, appExecutable: string, installer: string, launchMode: "hidden" | "console" | "shell"): Promise<void> {
  await requireNoManualUpdate(profile);
  const directory = path.join(profile, "updates", randomUUID());
  const helper = path.join(directory, "manual-update-helper.ps1");
  const config = path.join(directory, "request.json");
  const commit = path.join(directory, "commit.json");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const worker = await readFile(new URL("./manual-update-helper.ps1", import.meta.url), "utf8");
  await writePrivateFile(helper, await bindWindowsPublisher(worker, options.publisher ?? null));
  await writePrivateFile(config, JSON.stringify({ schema: "mycellios-manual-update/1",
    profile, executable: appExecutable, oldPid: options.oldPid, ownerWindow: options.ownerWindow,
    installer, version: options.release.version, sha256: options.release.sha256,
    bytes: options.release.bytes, reopenUrl: options.reopenUrl }));
  const executable = options.launcher?.executable ??
    path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = options.launcher?.args(helper, config) ??
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", helper, "-ConfigFile", config, "-Launch"];
  const hideConsole = launchMode === "hidden";
  let child: ChildProcess | undefined;
  // A successful spawn is not a successful handoff: wait for the exact worker's acknowledgement.
  // Windows scans and any owner file confirmation happen while Desktop stays open.
  let phaseStarted = Date.now();
  let lastPhase: string | null = null;
  try {
    options.attempt?.signal.throwIfAborted();
    if (launchMode === "shell" && options.openLauncherWithShell) {
      await options.openLauncherWithShell(directory, executable, args);
    } else {
      // The launcher starts the worker outside Electron's direct-child job and
      // waits for its exit. Keep its process handle for early failure diagnosis.
      const output = await open(path.join(directory, "launcher.log"), "wx", 0o600);
      try {
        const process = spawn(executable, args, {
          windowsHide: hideConsole, cwd: tmpdir(), stdio: ["ignore", output.fd, output.fd],
        });
        child = process;
        await new Promise<void>((resolve, reject) => { process.once("spawn", resolve); process.once("error", reject); });
        process.unref();
      } finally {
        await output.close().catch(() => undefined);
      }
    }
    while (true) {
      const phase = await readFile(path.join(directory, "progress.json"), "utf8")
        .then(manualUpdatePhase).catch(() => null);
      if (phase && phase !== lastPhase) {
        lastPhase = phase;
        phaseStarted = Date.now();
        options.attempt?.report(phase === "waiting-for-windows-approval" ? "windows_approval" : "verifying");
      }
      options.attempt?.signal.throwIfAborted();
      const exited = child && (child.exitCode !== null || child.signalCode !== null);
      const failure = exited || !child
        ? await readFile(path.join(directory, "result.json"), "utf8")
          .then(contents => JSON.parse(contents.replace(/^\uFEFF/, "")) as { error?: unknown })
          .catch(() => null)
        : null;
      if (exited || failure) {
        const detail = typeof failure?.error === "string" ? `: ${failure.error.slice(0, 500)}` : "";
        // No progress, result or worker log: the launcher died before its first line.
        if (child?.exitCode === STATUS_DLL_INIT_FAILED && lastPhase === null && failure === null &&
            !await access(path.join(directory, "helper.log")).then(() => true, () => false)) {
          throw new LauncherInitFailure("The update helper could not start: Windows did not initialize PowerShell");
        }
        const status = child?.exitCode ?? child?.signalCode;
        const message = `The update helper exited before handoff${status === undefined ? "" : ` (${status})`}${detail}`;
        if (lastPhase === "waiting-for-windows-approval" || lastPhase === "scanning-installer" || lastPhase === "checking-installer") {
          throw new ManualUpdatePreflightError(lastPhase === "waiting-for-windows-approval" ? "windows_approval" : "verification", message);
        }
        throw Error(message);
      }
      if (phase === "waiting-for-app") {
        await options.prepareToQuit?.();
        options.attempt?.signal.throwIfAborted();
        await writePrivateFile(commit, JSON.stringify({ approved: true }));
        return;
      }
      const awaitingApproval = lastPhase === "waiting-for-windows-approval";
      const checkingWithWindows = awaitingApproval || lastPhase === "scanning-installer";
      if (Date.now() >= phaseStarted + (checkingWithWindows ? 8 * 60_000 : 120_000)) {
        throw new ManualUpdatePreflightError(awaitingApproval ? "windows_approval" : "verification",
          awaitingApproval ? "The Windows confirmation timed out" : "The installer check did not finish");
      }
      await delay(100, undefined, { signal: options.attempt?.signal });
    }
  } catch (error) {
    // The worker also checks this marker in case its launcher exited first.
    await writePrivateFile(path.join(directory, "cancel.json"), "{}").catch(() => undefined);
    // An early launcher failure can leave both PowerShell logs empty. Record
    // bounded process facts locally so it can be diagnosed without user content,
    // credentials, an installer retry or a forced application shutdown.
    const code = (error as NodeJS.ErrnoException | null)?.code;
    await writePrivateFile(path.join(directory, "handoff-error.json"), JSON.stringify({
      schema: "mycellios-update-handoff-error/1", at: new Date().toISOString(),
      phase: lastPhase, exitCode: child?.exitCode ?? null, signal: child?.signalCode ?? null,
      hideConsole, launchMode,
      spawnErrorCode: typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : null,
    })).catch(() => undefined);
    throw error;
  }
}
