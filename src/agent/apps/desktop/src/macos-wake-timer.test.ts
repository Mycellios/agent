import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  MAC_WAKE_HELPER, MAC_WAKE_HELPER_SOURCE, MacWakePermission, adminAppleScript, macRoutineWake, macWakeInstallScript,
  macWakeSudoers, macWakeTimer, pmsetDate, validPmsetDate,
} from "./macos-wake-timer.js";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

it("formats pmset's local date and accepts only that shape", () => {
  const at = new Date(2026, 11, 6, 7, 58, 0).getTime();
  expect(pmsetDate(at)).toBe("12/06/26 07:58:00");
  expect(validPmsetDate("12/06/26 07:58:00")).toBe(true);
  for (const value of ["13/06/26 07:58:00", "12/06/26 07:58", "12/06/26 07:58:00; rm -rf /", 5, null]) expect(validPmsetDate(value)).toBe(false);
});

it("lets only this user run only the helper, which accepts only a date and the Mycellios owner", () => {
  expect(macWakeSudoers(501)).toContain(`#501 ALL=(root) NOPASSWD: ${MAC_WAKE_HELPER}\n`);
  expect(() => macWakeSudoers(0)).toThrow();
  expect(() => macWakeSudoers(Number.NaN)).toThrow();
  expect(MAC_WAKE_HELPER_SOURCE).toContain('exec /usr/bin/pmset schedule wake "$2" Mycellios');
  expect(MAC_WAKE_HELPER_SOURCE).toContain('exec /usr/bin/pmset schedule cancel wake "$2" Mycellios');
  expect(MAC_WAKE_HELPER_SOURCE).toContain("[01][0-9]/[0-3][0-9]/[0-9][0-9]\\ [0-2][0-9]:[0-5][0-9]:[0-5][0-9]");
  const script = macWakeInstallScript(501);
  const encoded = [...script.matchAll(/printf '%s' '([A-Za-z0-9+/=]+)'/g)].map(match => Buffer.from(match[1]!, "base64").toString());
  expect(encoded).toEqual([MAC_WAKE_HELPER_SOURCE, macWakeSudoers(501)]);
  // The rule is checked by visudo before it moves into place, and nothing is read from a user file.
  expect(script.indexOf("visudo -cf")).toBeLessThan(script.indexOf("/bin/mv -f /private/etc/sudoers.d/.mycellios-wake.new"));
  expect(adminAppleScript('a "b" \\c')).toBe('do shell script "a \\"b\\" \\\\c" with administrator privileges');
});

it("installs once through the administrator prompt and reports a cancelled prompt plainly", async () => {
  let helper: string | null = null;
  let rule = false;
  const run = vi.fn(async (file: string, _args: readonly string[]) => {
    if (file === "/usr/bin/sudo") { if (!rule) throw new Error("a password is required"); return; }
    helper = MAC_WAKE_HELPER_SOURCE; rule = true;
  });
  const permission = new MacWakePermission({ run, uid: 501, readHelper: async () => helper });
  expect(await permission.installed()).toBe(false);
  await permission.install();
  expect(run.mock.calls.filter(([file]) => file === "/usr/bin/osascript")).toHaveLength(1);
  expect(await permission.installed()).toBe(true);
  await permission.install();
  expect(run.mock.calls.filter(([file]) => file === "/usr/bin/osascript")).toHaveLength(1);
  // An outdated helper is not trusted.
  helper = "#!/bin/sh\nexit 0\n";
  expect(await permission.installed()).toBe(false);
  const refused = new MacWakePermission({ uid: 501, readHelper: async () => null,
    run: async () => { throw new Error("execution error: User canceled. (-128)"); } });
  await expect(refused.install()).rejects.toThrow("Administrator permission was not given");
});

function timerFixture(saved: string | null = null) {
  const calls: string[] = [];
  let permitted = true;
  let refuse = false;
  const save = vi.fn();
  const failed = vi.fn();
  const timer = macWakeTimer({
    saved, save, failed, permitted: () => permitted,
    run: async (_file, args) => { if (refuse && args[2] === "set") throw new Error("refused"); calls.push(`${args[2]} ${args[3]}`); },
    runSync: (_file, args) => { calls.push(`sync ${args[2]} ${args[3]}`); },
  });
  return { timer, calls, save, failed, permit: (value: boolean) => { permitted = value; }, refuse: (value: boolean) => { refuse = value; } };
}

it("keeps one Mycellios wake: cancels the earlier one first, and cancels on quit", async () => {
  const first = new Date(2026, 11, 6, 7, 58).getTime();
  const second = new Date(2026, 11, 6, 9, 28).getTime();
  const f = timerFixture("12/05/26 23:00:00");
  expect(f.timer.set(first)).toBe(true);
  expect(f.timer.set(second)).toBe(true);
  await f.timer.settle();
  expect(f.calls).toEqual(["cancel 12/05/26 23:00:00", "set 12/06/26 07:58:00", "cancel 12/06/26 07:58:00", "set 12/06/26 09:28:00"]);
  expect(f.save).toHaveBeenLastCalledWith("12/06/26 09:28:00");
  f.timer.close();
  expect(f.calls.at(-1)).toBe("sync cancel 12/06/26 09:28:00");
  expect(f.save).toHaveBeenLastCalledWith(null);
  expect(f.timer.set(first)).toBe(false);
});

it("refuses without the permission and reports a refusal it learns later", async () => {
  const f = timerFixture();
  f.permit(false);
  expect(f.timer.set(Date.now() + 3_600_000)).toBe(false);
  f.permit(true); f.refuse(true);
  expect(f.timer.set(Date.now() + 3_600_000)).toBe(true);
  await f.timer.settle();
  expect(f.failed).toHaveBeenCalledTimes(1);
  expect(f.save).not.toHaveBeenCalled();
});

it("installs when turned on, and on off cancels the wake before offering to remove the permission", async () => {
  const profile = mkdtempSync(path.join(tmpdir(), "mac-wake-"));
  folders.push(profile);
  let helper: string | null = null;
  let rule = false;
  const calls: string[] = [];
  const ask = vi.fn(async () => true);
  const wake = macRoutineWake({
    profile, ask, failed: vi.fn(), uid: 501, readHelper: async () => helper,
    run: async (file, args) => {
      if (file === "/usr/bin/sudo") { if (!rule) throw new Error("a password is required"); calls.push(`${args[2]} ${args[3] ?? ""}`.trim()); return; }
      if (args[1]!.startsWith('do shell script "/bin/rm -f')) { calls.push("remove"); helper = null; rule = false; return; }
      calls.push("install"); helper = MAC_WAKE_HELPER_SOURCE; rule = true;
    },
  });
  await wake.start();
  expect(wake.timer.set(new Date(2026, 11, 6, 7, 58).getTime())).toBe(false);
  await wake.prepare(true);
  expect(wake.timer.set(new Date(2026, 11, 6, 7, 58).getTime())).toBe(true);
  await wake.timer.settle();
  expect(JSON.parse(readFileSync(path.join(profile, "routine-wake-macos.json"), "utf8"))).toEqual({ scheduled: "12/06/26 07:58:00" });
  await wake.prepare(false);
  expect(calls.filter(call => call !== "check")).toEqual(["install", "set 12/06/26 07:58:00", "cancel 12/06/26 07:58:00", "remove"]);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(wake.timer.set(new Date(2026, 11, 6, 9, 0).getTime())).toBe(false);
});
