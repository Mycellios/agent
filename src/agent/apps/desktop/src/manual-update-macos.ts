import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writePrivateFile } from "./setup-store.js";
import { ManualUpdatePreflightError, type ManualRelease, type ManualUpdateHandoff } from "./manual-update.js";
import { manualUpdatePhase } from "./manual-update-handoff.js";

const BUNDLE_ID = "com.mycellios.agent.desktop";

/**
 * The .app this process runs from, when the owner can replace it in place.
 * A translocated or read-only app (for example a standard user in /Applications)
 * keeps the disk-image installer instead.
 */
export function macosSelfUpdateBundle(executable: string, canWrite = (file: string) => {
  try { accessSync(file, constants.W_OK); return true; } catch { return false; }
}): string | null {
  const macos = path.posix.dirname(executable);
  const contents = path.posix.dirname(macos);
  const bundle = path.posix.dirname(contents);
  if (path.posix.basename(macos) !== "MacOS" || path.posix.basename(contents) !== "Contents" ||
      !bundle.endsWith(".app") || !path.posix.isAbsolute(bundle) || bundle.includes("/AppTranslocation/")) return null;
  return canWrite(path.posix.dirname(bundle)) && canWrite(bundle) ? bundle : null;
}

/** Start the helper and return once it is waiting for this process to quit. */
export async function launchMacosUpdate(options: {
  profile: string; executable: string; bundle: string; dmg: string; release: ManualRelease; oldPid: number;
  attempt: ManualUpdateHandoff;
  prepareToQuit(): Promise<void>;
}): Promise<void> {
  const job = path.join(options.profile, "updates", randomUUID());
  await mkdir(job, { recursive: true, mode: 0o700 });
  const helper = path.join(job, "manual-update-macos.sh");
  const { signal } = options.attempt;
  await writePrivateFile(helper, await readFile(new URL("./manual-update-macos.sh", import.meta.url), "utf8"));
  await writePrivateFile(path.join(job, "request.json"), JSON.stringify({
    schema: "mycellios-manual-update/1", executable: options.executable, version: options.release.version,
  }));
  const log = await open(path.join(job, "helper.log"), "wx", 0o600);
  const child = (() => {
    try {
      return spawn("/bin/bash", [helper, job, String(options.oldPid), options.dmg, options.bundle,
        options.release.version, BUNDLE_ID], { detached: true, stdio: ["ignore", log.fd, log.fd], cwd: job });
    } finally { void log.close().catch(() => undefined); }
  })();
  await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  child.unref();
  let phase: string | null = null;
  const deadline = Date.now() + 8 * 60_000;
  try {
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      phase = await readFile(path.join(job, "progress.json"), "utf8").then(manualUpdatePhase).catch(() => phase);
      if (child.exitCode !== null || child.signalCode !== null) break;
      if (phase === "waiting-for-app") {
        await options.prepareToQuit();
        signal.throwIfAborted();
        await writePrivateFile(path.join(job, "commit.json"), '{"approved":true}');
        return;
      }
      await delay(100, undefined, { signal });
    }
    throw new ManualUpdatePreflightError("verification", "The macOS installer did not finish preparing");
  } catch (error) {
    await writePrivateFile(path.join(job, "cancel.json"), "{}").catch(() => undefined);
    throw error;
  }
}
