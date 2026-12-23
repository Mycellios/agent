import { execFile, spawn } from "node:child_process";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { TurboGpuStatus } from "@mycellios/contracts";

const helper = "/usr/lib/mycellios/turbo";
const execute = promisify(execFile);
const unsupported: TurboGpuStatus = { state: "unsupported" };
type Probe = { state: TurboGpuStatus["state"]; bootId: string; activationBoot?: string };
type Sample = { ms: number; device: string };
type RecordV1 = { bootId: string; before: Sample; autoCompare?: boolean; after?: Sample };
type Action = "install-enable" | "enable" | "disable" | "measure";

async function probe(): Promise<Probe> {
  if (process.platform !== "linux") throw new Error("Linux only");
  for (const file of ["/usr", "/usr/lib", "/usr/lib/mycellios", helper]) {
    const info = await lstat(file);
    if (info.uid !== 0 || (info.mode & 0o022) || !(file === helper ? info.isFile() : info.isDirectory()))
      throw new Error("Invalid Turbo installation");
  }
  const { stdout } = await execute(helper, ["status"], { timeout: 8000, maxBuffer: 4096 });
  const result = JSON.parse(stdout);
  if (!["unsupported", "installable", "available", "pending", "active", "failed", "disabling"].includes(result.state)
      || typeof result.bootId !== "string" || !result.bootId.trim()) throw new Error("Invalid Turbo status");
  return result;
}

// Fixed workload, synchronized on both sides. Never run as administrator or on a status read.
const benchmark = `
import json, os, statistics, subprocess, torch, time
def require_idle():
    pids = subprocess.check_output(['/usr/bin/nvidia-smi', '--query-compute-apps=pid',
                                    '--format=csv,noheader,nounits'], timeout=5, text=True)
    if any(pid.strip() != str(os.getpid()) for pid in pids.splitlines() if pid.strip()):
        raise RuntimeError('GPU busy')
require_idle()
if torch.cuda.device_count() != 1 or torch.cuda.get_device_name(0) != 'NVIDIA GeForce RTX 3090':
    raise RuntimeError()
device = str(torch.cuda.get_device_properties(0).uuid)
x, y, z = [torch.ones((4096,4096), dtype=torch.bfloat16, device='cuda:0') for _ in range(3)]
times = []
for batch in range(8):
    torch.cuda.synchronize()
    start = time.perf_counter()
    for _ in range(50):
        torch.mm(x,y,out=z)
    torch.cuda.synchronize()
    if batch:
        times.append((time.perf_counter()-start)*20)
require_idle()
if z[0,0].item() != 4096:
    raise RuntimeError()
print(json.dumps(dict(ms=statistics.median(times), device=device)))
`;

function valid(sample?: Sample): sample is Sample {
  return !!sample && Number.isFinite(sample.ms) && sample.ms > 0 &&
    typeof sample.device === "string" && !!sample.device && sample.device !== "None";
}

async function measure(): Promise<Sample> {
  const { stdout } = await execute("/usr/bin/python3", ["-I", "-c", benchmark],
    { timeout: 45000, killSignal: "SIGKILL", maxBuffer: 8192, cwd: "/" });
  return JSON.parse(stdout);
}

async function change(action: Exclude<Action, "measure">) {
  if (action === "install-enable") {
    // Neither a timeout nor a full output buffer should interrupt package management.
    await new Promise<void>((resolve, reject) => {
      const child = spawn("/usr/bin/pkexec", [helper, action], { stdio: "ignore" });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve() : reject(new Error("Turbo installation failed")));
    });
    return;
  }
  await execute("/usr/bin/pkexec", [helper, action], { timeout: 900000, maxBuffer: 16384 });
}

export class TurboGpu {
  private busy = false;
  constructor(private file: string, private host = { probe, measure, change }) {}

  private async record(): Promise<RecordV1 | undefined> {
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8"));
      if (typeof saved.bootId === "string" && saved.bootId && valid(saved.before)) return saved;
    } catch { /* A missing baseline must never block rollback. */ }
    return undefined;
  }

  private async save(value: RecordV1) {
    await writeFile(this.file + ".tmp", JSON.stringify(value), { mode: 0o600 });
    await rename(this.file + ".tmp", this.file);
  }

  private async status(): Promise<TurboGpuStatus> {
    const { state, bootId, activationBoot } = await this.host.probe();
    if (state !== "active" && state !== "pending") return { state };
    const saved = await this.record();
    if (!saved || saved.bootId !== activationBoot) return { state };
    if (state === "pending" || saved.bootId === bootId) return { state: "pending", beforeMs: saved.before.ms };
    const after = saved.after;
    return { state, beforeMs: saved.before.ms,
      ...(valid(after) && after.device === saved.before.device ? { afterMs: after.ms } : {}) };
  }

  // The native activation prompt covers one comparison when Desktop next
  // starts after a verified reboot. Ordinary status reads never launch work.
  async compareOnStartup() {
    const saved = await this.record();
    if (!saved?.autoCompare || saved.after || this.busy) return;
    const current = await this.host.probe();
    if (current.state !== "active" || current.activationBoot !== saved.bootId ||
        current.bootId === saved.bootId || this.busy) return;
    await this.save({ ...saved, autoCompare: false });
    await this.run("measure", () => true, async () => true);
  }

  async run(action: unknown, trusted: () => boolean, confirm: (action: Action) => Promise<boolean>): Promise<TurboGpuStatus> {
    if (!trusted()) throw new Error("Untrusted Turbo request");
    if (action === "status") return this.status().catch(() => unsupported);
    if (this.busy || (action !== "enable" && action !== "disable" && action !== "measure"))
      throw new Error("Invalid Turbo request");
    this.busy = true;
    let error: TurboGpuStatus["error"] = "change";
    try {
      const initial = await this.host.probe();
      if (initial.state === "unsupported" || initial.state === "disabling" ||
          (action === "enable") !== (initial.state === "available" || initial.state === "installable") ||
          (action === "measure" && initial.state !== "active")) throw new Error("Invalid state");
      const operation = initial.state === "installable" ? "install-enable" : action;
      if (!trusted() || !await confirm(operation)) return await this.status();
      if (!trusted()) throw new Error("Navigation");
      if (operation !== "disable") {
        error = "measurement";
        const saved = action === "measure" ? await this.record() : undefined;
        if (action === "measure" && (!saved || saved.bootId !== initial.activationBoot || saved.bootId === initial.bootId)) throw new Error("Missing baseline");
        const sample = await this.host.measure();
        if (!valid(sample) || (saved && sample.device !== saved.before.device)) throw new Error("Invalid sample");
        const current = await this.host.probe();
        if (!trusted() || current.state !== initial.state || current.bootId !== initial.bootId) throw new Error("State changed");
        await this.save(saved ? { ...saved, after: sample } : { bootId: initial.bootId, before: sample });
        if (operation === "measure") return await this.status();
      }
      error = "change";
      if (!trusted()) throw new Error("Navigation");
      await this.host.change(operation);
      if (action === "enable") {
        const saved = await this.record();
        if (saved && saved.bootId === initial.bootId) await this.save({ ...saved, autoCompare: true });
      }
      return await this.status();
    } catch {
      return { ...await this.status().catch(() => unsupported), error };
    } finally { this.busy = false; }
  }
}
