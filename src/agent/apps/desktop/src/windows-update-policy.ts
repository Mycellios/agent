import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

type SignedPolicy = { mode: "authenticode"; publisher: string; idleUpdates: boolean;
  control: { sourceSha256: string; signedSha256: string } };
export type WindowsUpdatePolicy = SignedPolicy | { mode: "unsigned-preview" } | { mode: "blocked" };

const verificationSource = () => readFile(new URL("./windows-publisher.ps1", import.meta.url), "utf8");
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

async function verifyWindowsFiles(publisher: string, installer?: string) {
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const source = await verificationSource();
  const command = "$ErrorActionPreference='Stop'\n" + source +
    "\n$app=Get-VerifiedWindowsPublisher -File $env:MYCELLIOS_APP_EXE -Publisher $env:MYCELLIOS_EXPECTED_PUBLISHER" +
    (installer ? "\n$null=Get-VerifiedWindowsPublisher -File $env:MYCELLIOS_INSTALLER -Publisher $env:MYCELLIOS_EXPECTED_PUBLISHER -ExpectedSubject $app.subject" : "") +
    "\n'OK'";
  const { stdout } = await promisify(execFile)(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true, timeout: 15_000, maxBuffer: 4096,
    env: { ...process.env, MYCELLIOS_APP_EXE: process.execPath, MYCELLIOS_EXPECTED_PUBLISHER: publisher, MYCELLIOS_INSTALLER: installer },
  });
  if (stdout.trim() !== "OK") throw Error("Could not confirm the installed publisher");
}

/** Only the installed package supplies this policy. Never use a feed or renderer value.
 * A broken signed install cannot silently turn itself into a manual preview. */
export async function windowsUpdatePolicy(appPath: string, verify = verifyWindowsFiles): Promise<WindowsUpdatePolicy> {
  try {
    const policy = JSON.parse(await readFile(path.join(appPath, "package.json"), "utf8")).mycelliosWindows;
    if (policy?.mode === "unsigned-preview" && Object.keys(policy).length === 1) return { mode: "unsigned-preview" };
    if (policy?.mode !== "authenticode" || typeof policy.idleUpdates !== "boolean" ||
        typeof policy.publisher !== "string" || !policy.publisher.trim() || policy.publisher.length > 256 ||
        /[\r\n\0]/.test(policy.publisher) || !digest(policy.control?.sourceSha256) || !digest(policy.control?.signedSha256))
      return { mode: "blocked" };
    await verify(policy.publisher);
    return policy;
  } catch { return { mode: "blocked" }; }
}

export function controlDigest(policy: WindowsUpdatePolicy, sourceSha256: string): string | undefined {
  if (policy.mode === "unsigned-preview") return sourceSha256;
  if (policy.mode === "authenticode" && policy.control.sourceSha256 === sourceSha256) return policy.control.signedSha256;
  return undefined;
}

export function installationPublisher(policy: WindowsUpdatePolicy) {
  if (policy.mode === "blocked") throw Error("Windows could not verify this installation. Download the official installer.");
  return policy.mode === "authenticode" ? policy.publisher : null;
}

/** Gate both fresh and cached downloads before making them eligible for an idle restart.
 * The worker independently verifies the exact bytes again under its lock. */
export async function verifyStagedPublisher(policy: WindowsUpdatePolicy, installer: string, verify = verifyWindowsFiles) {
  const publisher = installationPublisher(policy);
  if (publisher !== null) await verify(publisher, installer);
}

// Embed the installed publisher in the worker, outside its mutable request JSON.
// Base64 keeps quotes, Unicode and punctuation out of the PowerShell source.
export async function bindWindowsPublisher(helper: string, publisher: string | null) {
  if (publisher === null) return helper;
  const marker = "$pinnedPublisher=$null";
  if (!publisher.trim() || helper.split(marker).length !== 2) throw Error("Could not bind the Windows publisher");
  const encoded = Buffer.from(publisher, "utf8").toString("base64");
  const source = await verificationSource();
  return helper.replace(marker, () => source + "\n$pinnedPublisher=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "'))");
}
