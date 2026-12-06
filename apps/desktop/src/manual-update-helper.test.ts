import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { acknowledgeManualUpdate, launchManualUpdate, manualUpdatePhase } from "./manual-update-handoff.js";

it("reads UTF-8 progress receipts with and without a BOM", () => {
  expect(manualUpdatePhase('\uFEFF{ "phase": "waiting-for-app" }')).toBe("waiting-for-app");
  expect(manualUpdatePhase('{ "phase": "waiting-for-app" }')).toBe("waiting-for-app");
  expect(manualUpdatePhase('{ "phase": "installing" }')).toBe("installing");
});

it("does not acknowledge malformed or unrelated receipts", () => {
  for (const value of ["null", "[]", "{}", '{"phase":true}']) expect(manualUpdatePhase(value)).toBeNull();
  expect(() => manualUpdatePhase("\uFEFF{partial")).toThrow();
});

it.runIf(process.platform === "win32")("writes a BOM-encoded progress receipt after a Windows sharing violation", async () => {
  const helper = path.join(import.meta.dirname, "manual-update-helper.ps1");
  const directory = await mkdtemp(path.join(os.tmpdir(), "manual-update-receipt-"));
  try {
    const receipt = path.join(directory, "progress.json");
    const script = path.join(directory, "write.ps1");
    await writeFile(script, `param([string]$Helper)
$ErrorActionPreference='Stop'
$tokens=$null
$issues=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($Helper,[ref]$tokens,[ref]$issues)
if($issues.Count){throw ($issues.Message -join '; ')}
$definition=$ast.Find({
 param($node)
 $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Progress'
},$true)
. ([scriptblock]::Create($definition.Extent.Text))
$job=$PSScriptRoot
$receipt=Join-Path $job 'progress.json'
[IO.File]::WriteAllText($receipt,'{}')
$lock=[IO.File]::Open($receipt,'Open','Read','Read')
$script:retried=$false
function Start-Sleep([int]$Milliseconds){
 $script:retried=$true
 $lock.Dispose()
}
try {
 Progress 'waiting-for-app'
 if(!$script:retried){throw 'Expected a retry while the receipt was open'}
} finally {$lock.Dispose()}`);
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, helper], { windowsHide: true, timeout: 30_000 });
    const bytes = await readFile(receipt);
    expect([...bytes.subarray(0, 3)]).toEqual([239, 187, 191]);
    expect(() => JSON.parse(bytes.toString("utf8"))).toThrow();
    expect(manualUpdatePhase(bytes.toString("utf8"))).toBe("waiting-for-app");
    const history = (await readFile(path.join(directory, "progress-history.jsonl"), "utf8")).trim();
    expect(manualUpdatePhase(history)).toBe("waiting-for-app");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")("parses the real helper and requires the app to exit normally", async () => {
  const source = path.join(import.meta.dirname, "manual-update-helper.ps1");
  const text = await readFile(source, "utf8");
  expect(text).not.toMatch(/Stop-Process|taskkill|ExecutionPolicy|RmShutdown|legacyShutdown/);
  expect(text).toContain("The previous app has not finished saving; update was not applied");
  expect(text).toContain("$start.UseShellExecute=$false");
  expect(text).toMatch(/\[MycelliosAttachment\]::Approve\(\$installer,\$source,\$owner,[^\n]+\n[\s\S]*Progress 'waiting-for-app'/);
  expect(text).toMatch(/ConfirmPolicy\(attachment,owner,false,progress\);[\s\S]*attachment\.SaveWithUI\(owner\);[\s\S]*ConfirmPolicy\(attachment,owner,confirmed,progress\);/);
  expect(text).toContain("GetWindowThreadProcessId(window,out owner)==0 || owner!=pid");
  expect(text).toContain("if(action!=2)throw new OperationCanceledException");
  expect(text).toContain("$window.Show();$window.Activate();[Windows.Forms.Application]::DoEvents()");
  expect(text).toContain("$installDeadline=(Get-Date).AddMinutes(10)");
  expect(text).toContain("while(!$setup.WaitForExit(250))");
  // Quit, install and reopen. No copies or profile scans in between;
  // NSIS keeps and restores the previous installation and never writes the profile.
  expect(text).not.toMatch(/robocopy|Copy-Safe|Copy-Item|icacls|Draft-Stores|Local Storage|IndexedDB/i);
  expect(text.indexOf("Show-Status ('Instalando")).toBeLessThan(text.indexOf("Progress 'starting-installer'"));
  const directory = await mkdtemp(path.join(os.tmpdir(), "manual-update-helper-"));
  try {
    const file = path.join(directory, "parse.ps1");
    await writeFile(file, `$ErrorActionPreference='Stop'\n$tokens=$null;$issues=$null\n[Management.Automation.Language.Parser]::ParseFile('${source.replaceAll("'", "''")}',[ref]$tokens,[ref]$issues)|Out-Null\nif($issues.Count){throw ($issues.Message -join '; ')}\nWrite-Output 'helper parsed'`);
    const result = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", file], { windowsHide: true, timeout: 30_000 });
    expect(result.stdout).toContain("helper parsed");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.runIf(process.platform === "win32")("starts the hidden helper and keeps a rejected handoff uncommitted", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "mycellios update "));
  try {
    const updates = path.join(profile, "updates");
    await mkdir(updates);
    const fileName = "Mycellios-Desktop-0.0.1-windows-x64-pilot.exe";
    const installer = path.join(updates, fileName);
    await writeFile(installer, "fixture, never executable");
    const executable = path.join(profile, "Mycellios Desktop.exe");
    await copyFile(process.execPath, executable);
    const failure = await launchManualUpdate({
      profile,
      executable,
      oldPid: process.pid,
      installer,
      release: { version: "0.0.1", fileName, bytes: 1, sha256: "a".repeat(64), url: "https://example.test/fixture" },
      reopenUrl: "https://example.test",
    }).catch((error: unknown) => error);
    const [job] = (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
    expect(job).toBeDefined();
    const files = await readdir(path.join(updates, job!.name));
    expect(files).toContain("helper.log");
    expect(files).not.toContain("commit.json");
    const log = await readFile(path.join(updates, job!.name, "helper.log"), "utf8");
    expect(files, log).toContain("result.json");
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("The update helper exited before handoff");
    const result = await readFile(path.join(updates, job!.name, "result.json"), "utf8");
    expect(JSON.parse(result.replace(/^\uFEFF/, ""))).toMatchObject({ installed: false, phase: "preflight" });
    const diagnostic = JSON.parse(await readFile(path.join(updates, job!.name, "handoff-error.json"), "utf8"));
    expect(diagnostic).toMatchObject({ schema: "mycellios-update-handoff-error/1", signal: null, hideConsole: true });
    expect(diagnostic.exitCode).not.toBeNull();
    expect(diagnostic.launchMode).toBe("hidden");
    expect(Object.keys(diagnostic).sort()).toEqual(["at", "exitCode", "hideConsole", "launchMode", "phase", "schema", "signal", "spawnErrorCode"]);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}, 60_000);

it.runIf(process.platform === "win32")("rejects an Internet-marked installer disguised as local before acknowledging app shutdown", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "mycellios update origin "));
  let app: ReturnType<typeof spawn> | undefined;
  try {
    const updates = path.join(profile, "updates");
    await mkdir(updates);
    const executable = path.join(profile, "Mycellios Desktop.exe");
    await copyFile(process.execPath, executable);
    const fileName = "Mycellios-Desktop-0.0.1-windows-x64-pilot.exe";
    const installer = path.join(updates, fileName);
    await copyFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe"), installer);
    const bytes = await readFile(installer);
    await writeFile(installer + ":Zone.Identifier", `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${pathToFileURL(installer).href}\r\n`);
    app = spawn(executable, ["-e", "setTimeout(() => {}, 60000)"], { windowsHide: true, stdio: "ignore" });
    await once(app, "spawn");
    await expect(launchManualUpdate({ profile, executable, installer, oldPid: app.pid!,
      release: { version: "0.0.1", fileName, bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"), url: "https://example.test/fixture" },
      reopenUrl: "https://example.test",
    })).rejects.toThrow("Invalid installer download origin");
    expect(app.exitCode).toBeNull();
    const [job] = (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
    await expect(readFile(path.join(updates, job!.name, "commit.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const receipt = JSON.parse((await readFile(path.join(updates, job!.name, "result.json"), "utf8")).replace(/^\uFEFF/, ""));
    expect(receipt).toMatchObject({ installed: false, reopened: false, phase: "checking-installer" });
  } finally {
    if (app && app.exitCode === null) { const exited = once(app, "exit"); app.kill(); await exited; }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

it.runIf(process.platform === "win32").each([false, true])("keeps approval bound to the prepared app (reject preparation: %s)", async rejectPreparation => {
  const profileRoot = await mkdtemp(path.join(os.tmpdir(), "mycellios update exit "));
  const aliasScript = path.join(profileRoot, "alias.ps1");
  await writeFile(aliasScript, "param([string]$Folder)\n(New-Object -ComObject Scripting.FileSystemObject).GetFolder($Folder).ShortPath\n");
  const alias = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", aliasScript, profileRoot], { windowsHide: true, timeout: 30_000, encoding: "utf8" });
  const profile = alias.stdout.trim();
  try {
    const updates = path.join(profile, "updates");
    const executable = path.join(profile, "Mycellios Desktop.exe");
    await mkdir(updates);
    await copyFile(process.execPath, executable);
    const fileName = "Mycellios-Desktop-0.0.1-windows-x64-pilot.exe";
    const installer = path.join(updates, fileName);
    await copyFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe"), installer);
    const bytes = await readFile(installer);
    // This fixture is created locally, never downloaded or executed.
    await writeFile(installer + ":Zone.Identifier", `[ZoneTransfer]\r\nZoneId=0\r\nHostUrl=${pathToFileURL(installer).href}\r\n`);
    const moduleUrl = pathToFileURL(path.join(import.meta.dirname, "manual-update-handoff.ts")).href;
    const request = {
      profile, executable, installer,
      release: {
        version: "0.0.1", fileName, bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        url: "https://example.test/fixture",
      },
      reopenUrl: "https://example.test",
    };
    const source = `
      import { readdir, readFile, writeFile } from "node:fs/promises";
      import path from "node:path";
      const { launchManualUpdate } = await import(process.argv[1]);
      const request = JSON.parse(process.argv[2]);
      const updates = path.join(request.profile, "updates");
      let prepared = false;
      const handoff = launchManualUpdate({ ...request, oldPid: process.pid, prepareToQuit: async () => {
        const [job] = (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
        const directory = path.join(updates, job.name);
        const progress = JSON.parse((await readFile(path.join(directory, "progress.json"), "utf8")).replace(/^\uFEFF/, ""));
        if (progress.phase !== "waiting-for-app") throw Error("Quit prepared before Windows approval");
        const files = await readdir(directory);
        if (files.includes("commit.json")) throw Error("Windows handoff committed before preparing to quit");
        prepared = true;
        if (request.rejectPreparation) throw Error("New unsaved work");
      }});
      if (request.rejectPreparation) {
        const error = await handoff.catch(error => error);
        if (!prepared || error?.message !== "New unsaved work") throw Error("The update did not stop at the quit guard");
      } else {
        await handoff;
        if (!prepared) throw Error("The app must prepare to quit before committing the update");
        const [job] = (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
        const commit = path.join(updates, job.name, "commit.json");
        if (JSON.parse(await readFile(commit, "utf8")).approved !== true) throw Error("Missing acknowledgement");
        // Exit normally but prevent the dummy installer from running.
        await writeFile(commit, '{"approved":false}');
      }
    `;
    await promisify(execFile)(executable, [
      "--import", "tsx", "--input-type=module", "-e", source, moduleUrl, JSON.stringify({ ...request, rejectPreparation }),
    ], { windowsHide: true, timeout: 50_000 });
    const [job] = (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
    if (rejectPreparation) {
      const jobDir = path.join(updates, job!.name);
      await expect(readFile(path.join(jobDir, "commit.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(path.join(jobDir, "cancel.json"), "utf8")).resolves.toBe("{}");
      return;
    }
    const result = path.join(updates, job!.name, "result.json");
    await expect.poll(async () => {
      const contents = await readFile(result, "utf8").catch(() => "");
      return contents ? JSON.parse(contents.replace(/^\uFEFF/, "")) : undefined;
    }, { timeout: 10_000, interval: 100 }).toMatchObject({
      installed: false,
      phase: "waiting-for-app",
      error: "The native install request was not committed",
    });
  } finally {
    // The worker writes its receipt immediately before closing the Windows log handles.
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 65_000);

it("only acknowledges the committed version and executable", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "mycellios update receipt "));
  const id = "b37dc114-849c-4e24-b002-17af4ad583c8";
  const job = path.join(profile, "updates", id);
  const args = [`--manual-update-job=${id}`];
  const executable = path.join(profile, "Mycellios Desktop.exe");
  const launch = path.join(job, "launch.json");
  try {
    await mkdir(job, { recursive: true });
    await writeFile(path.join(job, "request.json"), JSON.stringify({
      schema: "mycellios-manual-update/1", executable, version: "0.3.25",
    }));
    const commit = path.join(job, "commit.json");
    await writeFile(commit, '{"approved":false}');
    await acknowledgeManualUpdate(profile, executable, "0.3.25", 42, args);
    await writeFile(commit, '{"approved":true}');
    await acknowledgeManualUpdate(profile, executable, "0.3.24", 42, args);
    await acknowledgeManualUpdate(profile, process.execPath, "0.3.25", 42, args);
    await expect(readFile(launch, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await acknowledgeManualUpdate(profile, executable, "0.3.25", 42, args);
    expect(JSON.parse(await readFile(launch, "utf8"))).toEqual({ version: "0.3.25", pid: 42 });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")("verifies installation and confirms the restarted process on Windows", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mycellios update install "));
  try {
    const profile = path.join(root, "profile");
    const installation = path.join(root, "installation");
    const executable = path.join(installation, "Mycellios Desktop.exe");
    const job = path.join(profile, "updates", "d2bccda6-de54-4468-9de8-17a6d2d16683");
    const installer = path.join(profile, "updates", "Mycellios-Desktop-0.0.1-windows-x64-pilot.exe");
    const draft = path.join(profile, "Local Storage", "draft.txt");
    await mkdir(job, { recursive: true });
    await mkdir(installation);
    await mkdir(path.dirname(draft));
    await writeFile(draft, "draft from before the update");
    await copyFile(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe"), executable);
    const compile = path.join(root, "compile.ps1");
    await writeFile(compile, `param([string]$OutputFile)
$ErrorActionPreference='Stop'
Add-Type -OutputAssembly $OutputFile -OutputType WindowsApplication -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
[assembly: AssemblyVersion("0.0.1.0")]
[assembly: AssemblyFileVersion("0.0.1.0")]
public static class Fixture {
  public static int Main(string[] args) {
    if (args[0] == "/S") {
      File.Copy(Assembly.GetExecutingAssembly().Location, Environment.GetEnvironmentVariable("UPDATE_FIXTURE_EXE"), true);
      return 0;
    }
    if (!args[0].StartsWith("--manual-update-job=")) return 2;
    string receipt = Path.Combine(Environment.GetEnvironmentVariable("UPDATE_FIXTURE_JOB"), "launch.json");
    File.WriteAllText(receipt + ".tmp", "{\\"version\\":\\"0.0.1\\",\\"pid\\":" + Process.GetCurrentProcess().Id + "}");
    File.Move(receipt + ".tmp", receipt);
    Thread.Sleep(2000);
    return 0;
  }
}
'@
`);
    const exec = promisify(execFile);
    await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", compile, installer], { windowsHide: true, timeout: 30_000 });
    const signatureScript = path.join(root, "signature.ps1");
    // CI starts under PowerShell 7. Load the Windows PowerShell 5.1 security
    // module explicitly instead of inheriting an incompatible autoload path.
    await writeFile(signatureScript, 'param([string]$File)\n$ErrorActionPreference="Stop"\nImport-Module (Join-Path $PSHOME "Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1")\n[string](Get-AuthenticodeSignature -LiteralPath $File).Status');
    const signature = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", signatureScript, installer], { windowsHide: true, timeout: 30_000 });
    expect(signature.stdout.trim()).toBe("NotSigned");
    // Preserve truthful local-origin evidence for the locally compiled fixture.
    await writeFile(installer + ":Zone.Identifier", `[ZoneTransfer]\r\nZoneId=0\r\nHostUrl=${pathToFileURL(installer).href}\r\n`);
    const bytes = await readFile(installer);
    const request = path.join(job, "request.json");
    await writeFile(request, JSON.stringify({
      schema: "mycellios-manual-update/1", profile, executable, oldPid: 2147483647, installer,
      version: "0.0.1", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    }));
    await writeFile(path.join(job, "commit.json"), '{"approved":true}');
    const helper = path.join(import.meta.dirname, "manual-update-helper.ps1");
    const runner = path.join(root, "run-fixture.ps1");
    // This fixture copies only a few kilobytes. Simulate the disk capacity
    // check so the test does not depend on the runner having 6 GiB available.
    await writeFile(runner, `param([string]$Helper,[string]$Request)
function Get-PSDrive { [pscustomobject]@{Free=20GB} }
& $Helper -ConfigFile $Request
exit $LASTEXITCODE`);
    const resultFile = path.join(job, "result.json");
    // A storage file still held open (as by an app reopened by hand) must not stop the update.
    const holder = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `$f=[IO.File]::Open('${draft.replaceAll("'", "''")}','Open','ReadWrite','None');Write-Output held;Start-Sleep -Seconds 30;$f.Dispose()`],
    { windowsHide: true });
    await new Promise<void>((resolve, reject) => { holder.stdout!.once("data", () => resolve()); holder.once("error", reject); });
    await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", runner, helper, request], {
      env: { ...process.env, UPDATE_FIXTURE_EXE: executable, UPDATE_FIXTURE_JOB: job },
      windowsHide: true, timeout: 60_000,
    }).catch(async (cause: unknown) => {
      const receipt = await readFile(resultFile, "utf8").catch(() => "");
      const progress = await readFile(path.join(job, "progress.json"), "utf8").catch(() => "");
      throw new Error(`Windows helper failed: ${receipt || progress || "no receipt"}`, { cause });
    });
    const result = await readFile(resultFile, "utf8");
    expect(JSON.parse(result.replace(/^\uFEFF/, ""))).toMatchObject({
      installed: true, version: "0.0.1", reopened: true,
    });
    holder.kill();
    await once(holder, "close");
    expect(await readFile(draft, "utf8")).toBe("draft from before the update");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 95_000);

async function initFixture(label: string) {
  const profile = await mkdtemp(path.join(os.tmpdir(), `mycellios update ${label} `));
  const updates = path.join(profile, "updates");
  await mkdir(updates);
  const fileName = "Mycellios-Desktop-0.0.1-windows-x64-pilot.exe";
  const installer = path.join(updates, fileName);
  await writeFile(installer, "fixture, never executable");
  const jobs = async () => (await readdir(updates, { withFileTypes: true })).filter(entry => entry.isDirectory());
  const launch = (launcher: { executable: string; args(helper: string, config: string): string[] }, retryDelaysMs: number[],
    attempt?: Parameters<typeof launchManualUpdate>[0]["attempt"],
    openLauncherWithShell?: Parameters<typeof launchManualUpdate>[0]["openLauncherWithShell"],
    prepareToQuit?: () => Promise<void>) =>
    launchManualUpdate({ profile, executable: process.execPath, oldPid: process.pid, installer,
      release: { version: "0.0.1", fileName, bytes: 1, sha256: "a".repeat(64), url: "https://example.test/fixture" },
      reopenUrl: "https://example.test", retryDelaysMs, launcher, attempt, openLauncherWithShell, prepareToQuit });
  return { profile, updates, jobs, launch };
}

it("cancels a pending Windows consent before the launcher can commit", async () => {
  const fixture = await initFixture("approval-cancel");
  const abort = new AbortController();
  const script = `const fs=require("node:fs"),path=require("node:path");
const job=path.dirname(process.argv[1]), phase=path.join(job,"progress.json");
fs.writeFileSync(phase,'{"phase":"waiting-for-windows-approval"}');
const poll=setInterval(()=>{if(fs.existsSync(path.join(job,"cancel.json")))clearInterval(poll);},10);
setTimeout(()=>clearInterval(poll),2000).unref();`;
  try {
    const check = fixture.launch({ executable: process.execPath, args: (_helper, config) => ["-e", script, config] }, [],
      { signal: abort.signal, report: phase => { if (phase === "windows_approval") abort.abort(); }, commit: () => {} });
    await expect(check).rejects.toMatchObject({ name: "AbortError" });
    const [job] = await fixture.jobs();
    const files = await readdir(path.join(fixture.updates, job!.name));
    expect(files).toContain("cancel.json");
    expect(files).not.toContain("commit.json");
  } finally {
    await rm(fixture.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// Windows exit codes are 32-bit; POSIX truncates 0xC0000142 to 8 bits.
it.runIf(process.platform === "win32")("retries PowerShell initialization with a normal console in a fresh job folder", async () => {
  const fixture = await initFixture("init");
  try {
    const counter = path.join(fixture.profile, "attempts.txt");
    // Exits twice exactly like an uninitialized PowerShell, then acknowledges.
    const script = `const fs=require("fs"),path=require("path");const [counter,config]=process.argv.slice(1);
const n=Number(fs.existsSync(counter)?fs.readFileSync(counter,"utf8"):0)+1;fs.writeFileSync(counter,String(n));
if(n<3)process.exit(-1073741502);
fs.writeFileSync(path.join(path.dirname(config),"progress.json"),JSON.stringify({phase:"waiting-for-app"}));
setTimeout(()=>{},1000);`;
    await fixture.launch({ executable: process.execPath, args: (_helper, config) => ["-e", script, counter, config] }, [10, 10, 10]);
    expect(await readFile(counter, "utf8")).toBe("3");
    const jobs = await fixture.jobs();
    expect(jobs).toHaveLength(3);
    const files = await Promise.all(jobs.map(job => readdir(path.join(fixture.updates, job.name))));
    expect(files.filter(list => list.includes("handoff-error.json"))).toHaveLength(2);
    expect(files.filter(list => list.includes("commit.json"))).toHaveLength(1);
    const failures = await Promise.all(jobs.flatMap((job, index) =>
      files[index]?.includes("handoff-error.json")
        ? [readFile(path.join(fixture.updates, job.name, "handoff-error.json"), "utf8").then(contents => JSON.parse(contents))]
        : []));
    expect(failures).toEqual(expect.arrayContaining([
      expect.objectContaining({ exitCode: 0xc0000142, phase: null, hideConsole: true }),
      expect.objectContaining({ exitCode: 0xc0000142, phase: null, hideConsole: false }),
    ]));
  } finally {
    await rm(fixture.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.runIf(process.platform === "win32")("does not retry a launcher that failed after starting, and bounds init retries", async () => {
  const fixture = await initFixture("noretry");
  try {
    const exit = (code: number) => ({ executable: process.execPath, args: () => ["-e", `process.exit(${code})`] });
    const ordinary = await fixture.launch(exit(1), [10, 10]).catch((error: unknown) => error);
    expect((ordinary as Error).message).toContain("The update helper exited before handoff (1)");
    expect(await fixture.jobs()).toHaveLength(1);
    const exhausted = await fixture.launch(exit(-1073741502), [10]).catch((error: unknown) => error);
    expect((exhausted as Error).message).toContain("Windows did not initialize PowerShell");
    expect(await fixture.jobs()).toHaveLength(3);
  } finally {
    await rm(fixture.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}, 30_000);

it.runIf(process.platform === "win32")("waits for a shell-launched worker to authorize a fresh handoff", async () => {
  const fixture = await initFixture("shell");
  let prepared = false;
  try {
    const launcher = { executable: process.execPath, args: () => ["-e", "process.exit(-1073741502)"] };
    await fixture.launch(launcher, [], undefined, async directory => {
      expect(await fixture.jobs()).toHaveLength(2);
      expect(prepared).toBe(false);
      await writeFile(path.join(directory, "progress.json"), '{"phase":"waiting-for-app"}');
    }, async () => { prepared = true; });
    expect(prepared).toBe(true);
    const jobs = await Promise.all((await fixture.jobs()).map(job => readdir(path.join(fixture.updates, job.name))));
    expect(jobs.filter(files => files.includes("cancel.json"))).toHaveLength(1);
    expect(jobs.filter(files => files.includes("commit.json"))).toHaveLength(1);
  } finally {
    await rm(fixture.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

it.runIf(process.platform === "win32")("does not commit a shell handoff that fails before readiness", async () => {
  const fixture = await initFixture("shell-fail");
  try {
    const launcher = { executable: process.execPath, args: () => ["-e", "process.exit(-1073741502)"] };
    await expect(fixture.launch(launcher, [], undefined, async directory => {
      await writeFile(path.join(directory, "result.json"), '\uFEFF{"error":"Worker did not initialize"}');
    })).rejects.toThrow("Worker did not initialize");
    const jobs = await Promise.all((await fixture.jobs()).map(job => readdir(path.join(fixture.updates, job.name))));
    expect(jobs).toHaveLength(2);
    expect(jobs.every(files => files.includes("cancel.json") && !files.includes("commit.json"))).toBe(true);
  } finally {
    await rm(fixture.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
