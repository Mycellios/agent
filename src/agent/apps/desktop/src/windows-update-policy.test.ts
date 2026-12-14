import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindWindowsPublisher, controlDigest, installationPublisher, verifyStagedPublisher, windowsUpdatePolicy } from "./windows-update-policy.js";

const publisher = "O'Neill & Co. $() Ñ";
const signed = { mode: "authenticode", publisher, idleUpdates: true,
  control: { sourceSha256: "1".repeat(64), signedSha256: "2".repeat(64) } };
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "windows-publisher-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const pack = (policy: unknown) => writeFile(path.join(root, "package.json"), JSON.stringify({ mycelliosWindows: policy }));

it("requires both a verified running executable and the explicit idle qualification", async () => {
  for (const idleUpdates of [false, true]) {
    const verify = vi.fn(async () => {});
    await pack({ ...signed, idleUpdates });
    const policy = await windowsUpdatePolicy(root, verify);
    expect(verify).toHaveBeenCalledExactlyOnceWith(publisher);
    expect(policy).toEqual({ ...signed, idleUpdates });
    expect(installationPublisher(policy)).toBe(publisher);
    await verifyStagedPublisher(policy, "new.exe", verify);
    expect(verify).toHaveBeenLastCalledWith(publisher, "new.exe");
    expect(controlDigest(policy, signed.control.sourceSha256)).toBe(signed.control.signedSha256);
    expect(controlDigest(policy, "0".repeat(64))).toBeUndefined();
  }
});

it("blocks a broken installation or a failed trust check even for explicit restarts", async () => {
  const verify = vi.fn(async () => { throw Error("Signature invalid"); });
  expect(await windowsUpdatePolicy(root, verify)).toEqual({ mode: "blocked" });
  for (const bad of [null, {}, { mode: "unsigned-preview", idleUpdates: true }, { ...signed, mode: "other" },
    { ...signed, idleUpdates: "true" }, { ...signed, publisher: "\n" }, { ...signed, control: { ...signed.control, signedSha256: "123" } },
    signed]) {
    await pack(bad);
    const policy = await windowsUpdatePolicy(root, verify);
    expect(policy).toEqual({ mode: "blocked" });
    expect(() => installationPublisher(policy)).toThrow(/verify/);
    expect(controlDigest(policy, signed.control.sourceSha256)).toBeUndefined();
  }
  expect(verify).toHaveBeenCalledOnce();
});

it("retains the manual preview, original digest and the unsigned-to-signed migration", async () => {
  await pack({ mode: "unsigned-preview" });
  const verify = vi.fn(async () => {});
  const preview = await windowsUpdatePolicy(root, verify);
  expect(verify).not.toHaveBeenCalled();
  expect(installationPublisher(preview)).toBeNull();
  await verifyStagedPublisher(preview, "transition.exe", verify);
  expect(verify).not.toHaveBeenCalled();
  expect(controlDigest(preview, signed.control.sourceSha256)).toBe(signed.control.sourceSha256);
  expect(await bindWindowsPublisher("original", null)).toBe("original");
});

it("binds the installed publisher outside request JSON and rechecks under both file locks before quit", async () => {
  const template = await readFile(new URL("./manual-update-helper.ps1", import.meta.url), "utf8");
  const script = await bindWindowsPublisher(template, publisher);
  expect(script).not.toContain(publisher);
  expect(script).toContain(Buffer.from(publisher).toString("base64"));
  expect(script).not.toMatch(/\$config\.publisher/i);
  expect(script).toContain("Get-VerifiedWindowsPublisher -File $installer -Publisher $pinnedPublisher -ExpectedSubject $installedSubject");
  expect(script).toContain("Get-VerifiedWindowsPublisher -File $executable -Publisher $pinnedPublisher -ExpectedSubject $installedSubject");
  expect(script).toMatch(/if\(\$digest -ne \$config\.sha256\)[\s\S]+?Get-VerifiedWindowsPublisher -File \$installer/);
  expect(script).toMatch(/\n Installer-Valid\r?\n[\s\S]+?MycelliosAttachment\]::Approve[\s\S]+?FileShare\]::Read\)\r?\n Installer-Valid[\s\S]+?Progress 'waiting-for-app'/);
  await expect(bindWindowsPublisher("missing pin", publisher)).rejects.toThrow(/bind/);
});

const powershell = process.platform === "win32" ? "powershell.exe" : process.env.MYCELLIOS_TEST_PWSH;
it.runIf(Boolean(powershell))("parses the assembled worker and exercises the real PowerShell decisions with fixture certificates", async () => {
  const template = await readFile(new URL("./manual-update-helper.ps1", import.meta.url), "utf8");
  const worker = path.join(root, "worker.ps1");
  await writeFile(worker, await bindWindowsPublisher(template, publisher));
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", path.join(import.meta.dirname, "../scripts/fixtures/windows-publisher.ps1"), worker];
  const result = await promisify(execFile)(powershell!, args, { windowsHide: true, timeout: 30_000 });
  expect(result.stdout).toContain("Publisher checks passed");
}, 35_000);
