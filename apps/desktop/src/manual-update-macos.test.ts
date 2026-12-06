import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { macosSelfUpdateBundle } from "./manual-update-macos";

const helper = path.join(import.meta.dirname, "manual-update-macos.sh");
const run = promisify(execFile);

it("replaces only a writable, non-translocated app bundle", () => {
  const exe = "/Applications/Mycellios Desktop.app/Contents/MacOS/Mycellios Desktop";
  expect(macosSelfUpdateBundle(exe, () => true)).toBe("/Applications/Mycellios Desktop.app");
  expect(macosSelfUpdateBundle(exe, file => file !== "/Applications")).toBeNull();
  expect(macosSelfUpdateBundle(exe, file => file !== "/Applications/Mycellios Desktop.app")).toBeNull();
  expect(macosSelfUpdateBundle("/private/var/folders/x/AppTranslocation/1/d/Mycellios Desktop.app/Contents/MacOS/Mycellios Desktop", () => true)).toBeNull();
  expect(macosSelfUpdateBundle("/usr/local/bin/mycellios", () => true)).toBeNull();
});

it("verifies the disk image and keeps the previous app until the new one opens", async () => {
  const text = await readFile(helper, "utf8");
  expect(text).not.toMatch(/xattr|com.apple.quarantine|spctl|sudo/);
  expect(text).toContain("codesign --verify --deep --strict");
  expect(text).toContain("CFBundleIdentifier");
  expect(text).toContain("CFBundleShortVersionString");
  expect(text.indexOf('codesign --verify --deep --strict "$staged"')).toBeLessThan(text.indexOf("progress waiting-for-app"));
  expect(text.indexOf('[ "$committed" = 1 ] || fail')).toBeLessThan(text.indexOf('mv "$bundle" "$previous"'));
  expect(text.indexOf('mv "$bundle" "$previous"')).toBeLessThan(text.indexOf('mv "$staged" "$bundle"'));
  expect(text).toContain('/usr/bin/open -n -W "$bundle" --args "--manual-update-job=$(basename "$job")"');
  expect(text.indexOf('kill -0 "$launched_pid"')).toBeLessThan(text.indexOf('rm -rf "$previous"'));
  expect(text).toContain('The new app exited before confirming startup');
  await run("bash", ["-n", helper]);
});

it.skipIf(process.platform === "win32")("refuses a missing disk image without reopening or touching the app", async () => {
  const job = await mkdtemp(path.join(os.tmpdir(), "macos-update-"));
  try {
    await expect(run("bash", [helper, job, "1", path.join(job, "missing.dmg"), "/Applications/Example.app", "1.2.3", "com.example"]))
      .rejects.toMatchObject({ code: 1 });
    expect(JSON.parse(await readFile(path.join(job, "result.json"), "utf8"))).toEqual({
      installed: false, phase: "preflight", error: "Missing disk image" });
  } finally { await rm(job, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32").each([true, false])(
  "keeps the signed-bundle replacement only if startup is acknowledged (%s)",
  async acknowledge => {
    const job = await mkdtemp(path.join(os.tmpdir(), "macos-update-launch-"));
    try {
      const bundle = path.join(job, "Desktop.app");
      const dmg = path.join(job, "Desktop.dmg");
      await mkdir(bundle);
      await writeFile(path.join(bundle, "version"), "1.2.2");
      await writeFile(path.join(job, "commit.json"), '{"approved":true}');
      await writeFile(dmg, "");
      const scripts = {
        hdiutil: `[ "$1" = attach ] || exit 0
while [ "$1" != -mountpoint ]; do shift; done
mkdir -p "$2/Desktop.app/Contents"
printf 1.2.3 > "$2/Desktop.app/version"`,
        PlistBuddy: `case "$2" in *Identifier) printf com.example ;; *) printf 1.2.3 ;; esac`,
        codesign: "exit 0",
        ditto: 'cp -R "$1" "$2"',
        open: `[ "$1" = -n ] || exit 0
[ -d "$FIXTURE_JOB/Desktop.app.previous" ] || exit 2
[ "$5" = "--manual-update-job=$(basename "$FIXTURE_JOB")" ] || exit 2
[ "$ACKNOWLEDGE" = true ] || exit 1
printf '{"version":"1.2.3","pid":%s}' "$$" > "$FIXTURE_JOB/launch.json"
exec sleep 10`,
        plutil: `case "$2" in version) printf 1.2.3 ;; pid) sed -E 's/.*"pid":([0-9]+).*/\\1/' "$6" ;; esac`,
      };
      // Stub only the macOS utilities. The shipped shell's file swaps, commit
      // check, startup wait and recovery run against real files in the fixture.
      let source = await readFile(helper, "utf8");
      for (const [name, script] of Object.entries(scripts)) {
        const command = path.join(job, name);
        await writeFile(command, "#!/bin/bash\n" + script, { mode: 0o700 });
        source = source.replaceAll(new RegExp(`/usr/(bin|libexec)/${name}\\b`, "g"), `"${command}"`);
      }
      const stagedHelper = path.join(job, "helper.sh");
      await writeFile(stagedHelper, source);
      const runUpdate = run("bash", [stagedHelper, job, "2147483647", dmg, bundle, "1.2.3", "com.example"], {
        env: { ...process.env, FIXTURE_JOB: job, ACKNOWLEDGE: String(acknowledge) },
      });
      if (acknowledge) await runUpdate;
      else await expect(runUpdate).rejects.toMatchObject({ code: 1 });
      const receipt = JSON.parse(await readFile(path.join(job, "result.json"), "utf8"));
      expect(receipt.installed).toBe(acknowledge);
      if (acknowledge) expect(receipt).toMatchObject({ version: "1.2.3", reopened: true });
      else expect(receipt).toMatchObject({ phase: "reopening", error: "The new app exited before confirming startup" });
      expect(await readFile(path.join(bundle, "version"), "utf8")).toBe(acknowledge ? "1.2.3" : "1.2.2");
      await expect(readFile(path.join(`${bundle}.previous`, "version"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(job, { recursive: true, force: true });
    }
  },
);
