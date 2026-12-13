import { execFile } from "node:child_process";
import { win32 as path } from "node:path";

const service = "$service = Get-Service -Name 'MycelliosNode'";
const stopped = "$service.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Stopped";
const query = `$ErrorActionPreference = 'Stop'
try { ${service} } catch {
  if ($_.FullyQualifiedErrorId -like 'NoServiceFoundForGivenName,*') { exit 0 }
  exit 2
}
if (${stopped}) { exit 0 }
exit 1`;
const stop = `$ErrorActionPreference = 'Stop'
${service}
if (-not (${stopped})) {
  if ($service.Status -ne [System.ServiceProcess.ServiceControllerStatus]::StopPending) {
    Stop-Service -InputObject $service -ErrorAction Stop
  }
  $service.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(30))
}`;

function runPowerShell(script: string, timeout: number): Promise<number> {
  const executable = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeout, windowsHide: true }, error => {
      if (!error) resolve(0);
      else if (typeof error.code === "number") resolve(error.code);
      else reject(error);
    });
  });
}

/** A status query stays unprivileged. Only a running service needs a stop request. */
export async function stopWindowsNodeService(
  run: (script: string, timeout: number) => Promise<number> = runPowerShell,
) {
  const status = await run(query, 10_000);
  if (status === 0) return;
  if (status !== 1) throw new Error("Could not read the Mycellios Node service status.");

  const encoded = Buffer.from(stop, "utf16le").toString("base64");
  // The elevated child receives fixed source, with no paths or arguments from a renderer or profile.
  // Even if elevation fails or is cancelled, the final query is the source of truth.
  await run(`$ErrorActionPreference = 'Stop'
$powershell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe'
$child = Start-Process -FilePath $powershell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}'
exit $child.ExitCode`, 120_000).catch(() => undefined);
  if (await run(query, 10_000) !== 0) throw new Error("Mycellios Node is still running.");
}
