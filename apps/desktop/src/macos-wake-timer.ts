import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import type { WakeTimer } from "./routine-wake.js";

/**
 * macOS wake timers for routines (specs/pc-away-work/spec.md §7). `pmset schedule wake` needs
 * root, so turning the setting on asks once for an administrator password and installs a small
 * root-owned helper plus a sudoers rule that lets only this user run that helper without a
 * password. The helper accepts nothing but `check`, or `set`/`cancel` with one pmset date, and
 * always schedules under the Mycellios owner name, so the rule grants no other root action.
 */
export const MAC_WAKE_HELPER = "/Library/PrivilegedHelperTools/com.mycellios.wake";
export const MAC_WAKE_SUDOERS = "/private/etc/sudoers.d/mycellios-wake";

export const MAC_WAKE_HELPER_SOURCE = `#!/bin/sh
# Mycellios: schedules or cancels the one wake it sets for routines. Installed by Mycellios Desktop.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
if [ "$#" -eq 1 ] && [ "$1" = check ]; then exit 0; fi
if [ "$#" -ne 2 ]; then echo "usage: check | set|cancel 'MM/dd/yy HH:mm:ss'" >&2; exit 64; fi
case "$2" in
  [01][0-9]/[0-3][0-9]/[0-9][0-9]\\ [0-2][0-9]:[0-5][0-9]:[0-5][0-9]) ;;
  *) echo "invalid date" >&2; exit 64 ;;
esac
case "$1" in
  set) exec /usr/bin/pmset schedule wake "$2" Mycellios ;;
  cancel) exec /usr/bin/pmset schedule cancel wake "$2" Mycellios ;;
  *) echo "invalid action" >&2; exit 64 ;;
esac
`;

const PMSET_DATE = /^(0[1-9]|1[0-2])\/(0[1-9]|[12][0-9]|3[01])\/[0-9]{2} ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$/;

/** pmset's local-time date: MM/dd/yy HH:mm:ss. */
export function pmsetDate(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getMonth() + 1)}/${two(date.getDate())}/${two(date.getFullYear() % 100)} ` +
    `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}
export function validPmsetDate(value: unknown): value is string {
  return typeof value === "string" && PMSET_DATE.test(value);
}

/** The sudoers rule: this user (by uid, so no name needs escaping) may run only the helper. */
export function macWakeSudoers(uid: number): string {
  if (!Number.isInteger(uid) || uid <= 0) throw new Error("Invalid user");
  return `# Mycellios Desktop: lets this user schedule its routine wakes.\n#${uid} ALL=(root) NOPASSWD: ${MAC_WAKE_HELPER}\n`;
}

const HELPER_NEW = "/Library/PrivilegedHelperTools/.com.mycellios.wake.new";
// sudo ignores sudoers.d files whose name contains a dot, so the draft is never active.
const SUDOERS_NEW = "/private/etc/sudoers.d/.mycellios-wake.new";

/**
 * The root script that installs both files. Their contents travel inside the script as base64,
 * never through a file another process could swap, and the rule is checked by visudo before it
 * takes effect.
 */
export function macWakeInstallScript(uid: number): string {
  const helper = Buffer.from(MAC_WAKE_HELPER_SOURCE).toString("base64");
  const sudoers = Buffer.from(macWakeSudoers(uid)).toString("base64");
  return [
    "set -e",
    "umask 022",
    `trap '/bin/rm -f ${HELPER_NEW} ${SUDOERS_NEW}' EXIT`,
    "/bin/mkdir -p /Library/PrivilegedHelperTools /private/etc/sudoers.d",
    `/usr/bin/printf '%s' '${helper}' | /usr/bin/base64 -D > ${HELPER_NEW}`,
    `/usr/sbin/chown root:wheel ${HELPER_NEW}`,
    `/bin/chmod 0755 ${HELPER_NEW}`,
    `/bin/mv -f ${HELPER_NEW} ${MAC_WAKE_HELPER}`,
    `/usr/bin/printf '%s' '${sudoers}' | /usr/bin/base64 -D > ${SUDOERS_NEW}`,
    `/usr/sbin/chown root:wheel ${SUDOERS_NEW}`,
    `/bin/chmod 0440 ${SUDOERS_NEW}`,
    `/usr/sbin/visudo -cf ${SUDOERS_NEW} > /dev/null`,
    `/bin/mv -f ${SUDOERS_NEW} ${MAC_WAKE_SUDOERS}`,
  ].join("; ");
}
export function macWakeRemoveScript(): string {
  return `/bin/rm -f ${MAC_WAKE_SUDOERS} ${MAC_WAKE_HELPER}`;
}
/** osascript's administrator prompt around a root script, as the contribution installer does. */
export function adminAppleScript(script: string): string {
  return `do shell script "${script.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}" with administrator privileges`;
}

export type MacWakeRun = (file: string, args: readonly string[]) => Promise<void>;

/** The one-time administrator step: install, check and remove the helper and its rule. */
export class MacWakePermission {
  constructor(private readonly ports: { run: MacWakeRun; readHelper: () => Promise<string | null>; uid: number }) {}
  /** True when the expected helper is in place and sudo lets this user run it without a password. */
  async installed(): Promise<boolean> {
    if ((await this.ports.readHelper().catch(() => null)) !== MAC_WAKE_HELPER_SOURCE) return false;
    try { await this.ports.run("/usr/bin/sudo", ["-n", MAC_WAKE_HELPER, "check"]); return true; }
    catch { return false; }
  }
  async install(): Promise<void> {
    if (await this.installed()) return;
    await this.admin(macWakeInstallScript(this.ports.uid));
    if (!(await this.installed())) throw new Error("The wake permission could not be installed");
  }
  remove(): Promise<void> {
    return this.admin(macWakeRemoveScript());
  }
  private async admin(script: string) {
    try { await this.ports.run("/usr/bin/osascript", ["-e", adminAppleScript(script)]); }
    catch (error) {
      if (/-128|User cancel/i.test(error instanceof Error ? error.message : String(error))) throw new Error("Administrator permission was not given");
      throw error;
    }
  }
}

export type MacWakeTimer = WakeTimer & {
  /** Resolves once every queued pmset call has finished. */
  settle(): Promise<void>;
};

/**
 * The wake timer through the helper. pmset events outlive the app, so the scheduled date is saved
 * and cancelled on quit, and a date left by an earlier run is cancelled before the next is set.
 * Calls are queued in order; set answers at once and reports a refusal through `failed`.
 */
export function macWakeTimer(ports: {
  run: MacWakeRun;
  /** Synchronous cancel for quitting, when queued work would not finish. */
  runSync: (file: string, args: readonly string[]) => void;
  permitted: () => boolean;
  saved: string | null;
  save: (date: string | null) => void;
  failed?: () => void;
}): MacWakeTimer {
  let scheduled = validPmsetDate(ports.saved) ? ports.saved : undefined;
  let queue = Promise.resolve();
  let open = true;
  const helper = (action: "set" | "cancel", date: string) => ["-n", MAC_WAKE_HELPER, action, date];
  const enqueue = (step: () => Promise<void>) => { queue = queue.then(step).catch(() => undefined); };
  async function cancelScheduled() {
    const date = scheduled;
    if (date === undefined || !ports.permitted()) return;
    // A wake already past or removed by hand cannot be cancelled; either way it is gone.
    await ports.run("/usr/bin/sudo", helper("cancel", date)).catch(() => undefined);
    if (scheduled === date) { scheduled = undefined; ports.save(null); }
  }
  return {
    set(at) {
      if (!open || !ports.permitted()) return false;
      const date = pmsetDate(at);
      enqueue(async () => {
        if (!open || date === scheduled) return;
        await cancelScheduled();
        try {
          await ports.run("/usr/bin/sudo", helper("set", date));
          scheduled = date; ports.save(date);
        } catch {
          ports.failed?.();
        }
      });
      return true;
    },
    cancel() { enqueue(cancelScheduled); },
    close() {
      if (!open) return;
      open = false;
      if (scheduled === undefined || !ports.permitted()) return;
      try { ports.runSync("/usr/bin/sudo", helper("cancel", scheduled)); scheduled = undefined; ports.save(null); }
      catch { /* the saved date is cancelled on the next start */ }
    },
    settle() { return queue; },
  };
}

/** Runs a fixed system program; the error carries only a short part of its error output. */
export const runMacWake: MacWakeRun = (file, args) => new Promise((resolve, reject) => {
  // The administrator prompt waits for the person; pmset calls are quick.
  execFile(file, [...args], { timeout: file === "/usr/bin/osascript" ? 300_000 : 15_000 }, (error, _stdout, stderr) => {
    if (!error) return resolve();
    reject(new Error(String(stderr ?? "").trim().slice(0, 200) || `${path.basename(file)} failed`));
  });
});

/**
 * Desktop's macOS wake: the timer, the permission and the hook AppBehavior runs before the
 * setting changes. `ask` offers removing the permission when the setting is turned off.
 */
export function macRoutineWake(options: {
  profile: string; ask: () => Promise<boolean>; failed: () => void;
  run?: MacWakeRun; uid?: number; readHelper?: () => Promise<string | null>;
}) {
  const run = options.run ?? runMacWake;
  const file = path.join(options.profile, "routine-wake-macos.json");
  const permission = new MacWakePermission({
    run, uid: options.uid ?? userInfo().uid, readHelper: options.readHelper ?? (() => readFile(MAC_WAKE_HELPER, "utf8")),
  });
  let permitted = false;
  let saved: string | null = null;
  try { saved = JSON.parse(readFileSync(file, "utf8"))?.scheduled ?? null; } catch { /* nothing left scheduled */ }
  const timer = macWakeTimer({
    run, saved,
    runSync: (program, args) => { execFileSync(program, [...args], { timeout: 5_000, stdio: "ignore" }); },
    permitted: () => permitted,
    save: date => { try { writeFileSync(file, JSON.stringify({ scheduled: date }), { mode: 0o600 }); } catch { /* best effort */ } },
    failed: () => { void permission.installed().then(ok => { permitted = ok; }); options.failed(); },
  });
  return {
    timer,
    /** Reads whether the permission is in place and cancels a wake an earlier run left behind. */
    async start() {
      permitted = await permission.installed();
      if (permitted) { timer.cancel(); await timer.settle(); }
    },
    /** AppBehavior's hook: install on, and on off cancel the wake and offer removing the permission. */
    async prepare(enabled: boolean) {
      if (enabled) { await permission.install(); permitted = true; return; }
      if (!permitted) return;
      timer.cancel();
      await timer.settle();
      if (!(await options.ask())) return;
      try { await permission.remove(); permitted = false; } catch { /* the setting still turns off */ }
    },
  };
}
