// Pinned engines and GGUFs downloaded on request, served only on loopback with a
// per-start key. Magnitude Auto is opt-in, separate from the llama.cpp recommendations.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { freemem, totalmem } from "node:os";
import { join, toNamespacedPath } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  MAGNITUDE_AUTO_MODEL_ID, type LocalModelFit, type LocalModelInfo, type LocalModelJobPhase, type LocalModelSpeed, type LocalModelsStatus,
} from "@mycellios/contracts";
import { windowsProcessTree, type NativeProcessTree } from "../../../packages/adapters/src/desktop-process-tree.js";

import { localDiskBytes, selectMagnitude } from "./magnitude-selection.js";
import { magnitudeEndpoint, magnitudeLaunch, magnitudeTarget, measureMagnitude } from "./magnitude-service.js";
import manifest from "./local-models.json" with { type: "json" };

export type LocalModelSpec = (typeof manifest.models)[number];
type EngineTarget = { url: string; bytes: number; sha256: string; binary: string; nativeBuild?: string };
type Hardware = LocalModelsStatus["hardware"];
type Device = NonNullable<Hardware["gpu"]>;

/** The default model must write at least this fast on the PC (tokens per second). */
export const SPEED_FLOOR = 20;
const SLOW_FLOOR = 10;
const IDLE_UNLOAD_MS = 10 * 60_000;
const START_TIMEOUT_MS = 180_000;
/** Save the model's read prompt this long after a turn started (and again while it works). */
const SAVE_AFTER_USE_MS = 45_000;

export function engineTarget(platform = process.platform, arch = process.arch): EngineTarget | undefined {
  return (manifest.engine.targets as Record<string, EngineTarget>)[`${platform}-${arch}`];
}

function engineVersion(model?: LocalModelSpec) {
  return model?.engine === "magnitude" ? `magnitude-${manifest.magnitude.version}` : manifest.engine.version;
}

function targetFor(model?: LocalModelSpec): EngineTarget | undefined {
  return model?.engine === "magnitude" ? magnitudeTarget() : engineTarget();
}

export function localModelSpec(id: unknown): LocalModelSpec {
  const model = manifest.models.find((candidate) => candidate.id === id);
  if (!model) throw new Error("Unknown local model");
  return model;
}

/** Devices from `llama-server --list-devices`, e.g. `Vulkan0: AMD Radeon(TM) 890M Graphics (16444 MiB, 15622 MiB free)`. */
export function parseDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(?:Vulkan|CUDA|MTL|Metal|ROCm|SYCL)\d*:\s*(.+?)\s*\((\d+)\s*MiB,\s*(\d+)\s*MiB free\)/.exec(line);
    if (!match) continue;
    const name = match[1]!;
    const kind = /apple/i.test(name) ? "apple"
      : /nvidia|geforce|rtx|gtx|quadro|radeon\s+(rx|pro)|\brx\s?\d|arc\s+a\d|arc\s+b\d/i.test(name) ? "discrete"
        : "integrated";
    devices.push({ name, memoryMiB: Number(match[2]), freeMiB: Number(match[3]), kind });
  }
  return devices;
}

export function hardwareProfile(devices: Device[], memoryBytes: number): Hardware {
  const memoryMiB = Math.round(memoryBytes / 1048576);
  const gpu = [...devices].sort((a, b) => b.memoryMiB - a.memoryMiB)[0];
  const tier = gpu?.kind === "discrete" && gpu.memoryMiB >= 7_500 ? "strong"
    : gpu && memoryMiB >= 15_000 ? "integrated"
      : "weak";
  return { ...(gpu ? { gpu } : {}), memoryMiB, tier };
}

/** Memory a model may use here: the discrete card's own memory, else a share of system memory. */
function memoryBudgetBytes(hardware: Hardware) {
  if (hardware.gpu?.kind === "discrete") return hardware.gpu.memoryMiB * 1048576 * 0.9;
  return hardware.memoryMiB * 1048576 * (hardware.gpu ? 0.6 : 0.5);
}

/**
 * Generation is bounded by memory bandwidth over the bytes read per token (active
 * parameters for mixture-of-experts models). The factors are calibrated on measured
 * runs (an integrated Radeon 890M wrote 22-28 t/s with a 1.3 GB model) and are replaced
 * by this PC's own measurement once a model has run.
 */
export function estimatedSpeed(model: LocalModelSpec, hardware: Hardware): LocalModelSpeed {
  const bandwidth = hardware.gpu?.kind === "discrete" ? 300 : hardware.gpu?.kind === "apple" ? 110 : hardware.gpu ? 95 : 60;
  const generation = (bandwidth * 0.34 * 1e9) / model.activeBytes;
  const prefill = generation * (hardware.gpu ? 12 : 6);
  return { prefill: Math.round(prefill), generation: Math.round(generation * 10) / 10, measured: false };
}

export function modelFit(model: LocalModelSpec, hardware: Hardware, speed: LocalModelSpeed): LocalModelFit {
  if (model.bytes * 1.2 > memoryBudgetBytes(hardware)) return "too-large";
  if (speed.generation >= SPEED_FLOOR) return "fast";
  return speed.generation >= SLOW_FLOOR ? "slower" : "very-slow";
}

const magnitudeModelIds = new Set(manifest.models.filter((model) => model.engine === "magnitude").map((model) => model.id));

/** Fast default: the largest model meeting the floor. Smarter: the largest that still runs acceptably. */
export function recommendModels(models: Pick<LocalModelInfo, "id" | "bytes" | "fit">[]) {
  const bySize = models.filter(({ id }) => !magnitudeModelIds.has(id)).sort((a, b) => b.bytes - a.bytes);
  const recommended = bySize.find((model) => model.fit === "fast")?.id;
  const smarter = bySize.find((model) => model.fit === "slower" && model.id !== recommended)?.id;
  return { recommended, smarter };
}

async function verifiedFile(path: string, file: { bytes: number; sha256: string }) {
  try {
    if ((await stat(path)).size !== file.bytes) return false;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest("hex") === file.sha256;
  } catch { return false; }
}

const slotFile = (modelId: string) => `${modelId}.bin`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => typeof address === "object" && address ? resolve(address.port) : reject(new Error("No free port")));
    });
  });
}

function systemTar() {
  return process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
}

function run(command: string, args: string[], options: { cwd?: string; timeoutMs?: number } = {}) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: minimalEnv() });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk; });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk; });
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 60_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (code) => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(`${command} exited with ${code}`)); });
  });
}

function minimalEnv() {
  return Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|LANG|LC_.*|LD_LIBRARY_PATH|XDG_RUNTIME_DIR)$/i.test(key)));
}

export type LocalModelEndpoint = { modelId: string; servedModelId?: string; baseUrl: string; apiKey: string; contextWindow: number };
type Loaded = LocalModelEndpoint & { process: ChildProcess; tree?: NativeProcessTree; server: string };
type Store = { speeds: Record<string, { prefill: number; generation: number; at: string }> };

export class LocalModels {
  private job?: { modelId: string; phase: LocalModelJobPhase; downloaded: number; total: number; error?: string; abort: AbortController };
  private working?: Promise<void>;
  private loaded?: Loaded;
  private loading?: Promise<LocalModelEndpoint>;
  private unloading?: Promise<void>;
  private readonly closing = new AbortController();
  private idleTimer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private hardware?: Promise<Hardware>;
  private hardwareCheckedAt = 0;
  private inspecting?: Promise<void>;
  private store?: Store;

  constructor(private readonly directory: string, private readonly fetcher: typeof fetch = fetch) {}

  private engineDirectory(model?: LocalModelSpec) { return join(this.directory, "engine", engineVersion(model)); }
  private get slotDirectory() { return join(this.directory, "slots"); }
  private modelPath(model: LocalModelSpec) { return join(this.directory, "models", `${model.id}-${model.sha256.slice(0, 12)}.gguf`); }

  private async readStore(): Promise<Store> {
    if (this.store) return this.store;
    try {
      const parsed = JSON.parse(await readFile(join(this.directory, "state.json"), "utf8")) as Store;
      this.store = { speeds: typeof parsed?.speeds === "object" && parsed.speeds ? parsed.speeds : {} };
    } catch { this.store = { speeds: {} }; }
    return this.store;
  }

  private async saveSpeed(modelId: string, speed: { prefill: number; generation: number }) {
    const store = await this.readStore();
    // Magnitude Auto uses the latest benchmark, so a slower remeasurement can
    // demote a model. Keep the existing peak policy for llama.cpp.
    const previous = magnitudeModelIds.has(modelId) ? undefined : store.speeds[modelId];
    store.speeds[modelId] = {
      prefill: Math.max(speed.prefill, previous?.prefill ?? 0),
      generation: Math.max(speed.generation, previous?.generation ?? 0),
      at: new Date().toISOString(),
    };
    await mkdir(this.directory, { recursive: true });
    const temporary = join(this.directory, `state.json.${process.pid}.tmp`);
    await writeFile(temporary, JSON.stringify(store));
    await rename(temporary, join(this.directory, "state.json"));
  }

  private engineBinary(model?: LocalModelSpec) {
    const target = targetFor(model);
    return target ? join(this.engineDirectory(model), target.binary) : undefined;
  }

  private async engineInstalled(model?: LocalModelSpec, verify = false) {
    const binary = this.engineBinary(model);
    if (!binary) return false;
    if (verify && model?.engine === "magnitude") return verifiedFile(binary, magnitudeTarget()!.executable);
    return stat(binary).then((info) => info.isFile(), () => false);
  }

  /** Refresh free VRAM without spawning a probe for every status poll. */
  private detectHardware(): Promise<Hardware> {
    if (this.hardware && Date.now() - this.hardwareCheckedAt < 60_000) return this.hardware;
    this.hardwareCheckedAt = Date.now();
    this.hardware = (async () => {
      let devices: Device[] = [];
      if (await this.engineInstalled()) {
        devices = parseDevices(await run(this.engineBinary()!, ["--list-devices"], { cwd: this.engineDirectory(), timeoutMs: 30_000 }).catch(() => ""));
      } else if (process.platform === "darwin" && process.arch === "arm64") {
        devices = [{ name: "Apple GPU", memoryMiB: Math.round(totalmem() / 1048576 * 0.7), kind: "apple" }];
      }
      return hardwareProfile(devices, totalmem());
    })().catch((error) => { this.hardware = undefined; throw error; });
    return this.hardware;
  }

  async status(): Promise<LocalModelsStatus> {
    const supported = Boolean(engineTarget());
    const hardware = await this.detectHardware();
    const store = await this.readStore();
    const target = magnitudeTarget();
    const catalog = manifest.models.filter((model) => model.engine !== "magnitude" || target);
    const magnitude = catalog.find((model) => model.engine === "magnitude");
    const hasMagnitude = !!magnitude && await this.engineInstalled(magnitude);
    const models: LocalModelInfo[] = await Promise.all(catalog.map(async (model) => {
      const sample = store.speeds[model.id];
      const saved = sample && Number.isFinite(sample.generation) && sample.generation > 0 &&
        Number.isFinite(sample.prefill) && sample.prefill >= 0 ? sample : undefined;
      const speed: LocalModelSpeed = saved ? { prefill: saved.prefill, generation: saved.generation, measured: true } : estimatedSpeed(model, hardware);
      return {
        id: model.id, name: model.name, publisher: model.publisher, license: model.license, source: model.source,
        bytes: model.bytes, contextWindow: model.contextWindow,
        ...(model.engine === "magnitude" ? { engine: "magnitude" as const } : {}),
        installed: (model.engine !== "magnitude" || Boolean(saved) && hasMagnitude) &&
          await stat(this.modelPath(model)).then((info) => info.size === model.bytes, () => false),
        fit: modelFit(model, hardware, speed), speed,
      };
    }));
    const { recommended, smarter } = supported ? recommendModels(models) : {};
    const loaded = this.loaded?.modelId;
    // macOS reports only unused pages, excluding the reclaimable cache. There
    // the physical/unified budget is a better bound than the instantaneous value.
    const availableRam = process.platform === "darwin" ? totalmem() : process.availableMemory?.() ?? freemem();
    const magnitudeAuto = target ? selectMagnitude({ hardware, models, loaded }, {
      availableRam, availableDisk: await localDiskBytes(this.directory), engine: hasMagnitude ? undefined : target,
    }) : undefined;
    const job = this.job && { modelId: this.job.modelId, phase: this.job.phase, downloaded: this.job.downloaded, total: this.job.total, ...(this.job.error ? { error: this.job.error } : {}) };
    return {
      supported, inspected: await this.engineInstalled() || (process.platform === "darwin" && process.arch === "arm64"), hardware, models,
      ...(target ? { magnitudeAuto } : {}),
      ...(recommended ? { recommended } : {}), ...(smarter ? { smarter } : {}),
      ...(job ? { job } : {}), ...(this.loaded ? { loaded: this.loaded.modelId } : {}),
    };
  }

  /** Install only the engine so its device list replaces the guess. */
  inspect(): Promise<void> {
    if (!engineTarget()) return Promise.resolve();
    if (this.working) return this.working;
    this.inspecting ??= this.installEngine(AbortSignal.timeout(300_000)).finally(() => { this.inspecting = undefined; });
    return this.inspecting;
  }

  /** Download, verify, load and measure a model. One install at a time. */
  install(modelId: unknown): Promise<void> {
    const model = localModelSpec(modelId);
    const target = targetFor(model);
    if (!target) return Promise.reject(new Error("Local models are not available on this PC"));
    if (this.working) {
      if (this.job?.modelId === model.id) return this.working;
      return Promise.reject(new Error("Another local model is being installed"));
    }
    const abort = new AbortController();
    this.job = { modelId: model.id, phase: "engine", downloaded: 0, total: target.bytes, abort };
    this.working = (async () => {
      await this.inspecting?.catch(() => undefined);
      await this.installEngine(abort.signal, model);
      abort.signal.throwIfAborted();
      this.setPhase("download", 0, model.bytes);
      await this.download(model.url, this.modelPath(model), model, abort.signal);
      abort.signal.throwIfAborted();
      this.setPhase("load", model.bytes, model.bytes);
      // A cold Magnitude start can time out while preparing the device. The
      // failed engine has already stopped. Retry only the install-time probe,
      // rechecking the existing files and keeping cancellation effective.
      const endpoint = await this.endpoint(model.id, abort.signal).catch((error: unknown) => {
        if (model.engine !== "magnitude" || !(error instanceof Error) || error.name !== "TimeoutError") throw error;
        abort.signal.throwIfAborted();
        this.closing.signal.throwIfAborted();
        return this.endpoint(model.id, abort.signal);
      });
      abort.signal.throwIfAborted();
      this.setPhase("measure", model.bytes, model.bytes);
      await this.measure(endpoint, abort.signal);
      abort.signal.throwIfAborted();
      this.job = undefined;
    })().catch(async (error: unknown) => {
      if (model.engine === "magnitude" && this.loaded?.modelId === model.id) await this.unload();
      if (this.job) this.job.error = abort.signal.aborted ? "Cancelled" : "The model could not be installed. Try again to resume the download.";
      throw error;
    }).finally(() => { this.working = undefined; });
    return this.working;
  }

  async cancel() {
    this.job?.abort.abort();
    await this.working?.catch(() => undefined);
    this.job = undefined;
  }

  async remove(modelId: unknown) {
    const model = localModelSpec(modelId);
    if (this.job?.modelId === model.id && this.working) throw new Error("Wait for the installation to finish");
    if (this.loaded?.modelId === model.id) await this.unload();
    await rm(this.modelPath(model), { force: true });
    await rm(join(this.slotDirectory, slotFile(model.id)), { force: true });
    const store = await this.readStore();
    if (store.speeds[model.id]) {
      delete store.speeds[model.id];
      await writeFile(join(this.directory, "state.json"), JSON.stringify(store));
    }
  }

  private setPhase(phase: LocalModelJobPhase, downloaded: number, total: number) {
    if (this.job) Object.assign(this.job, { phase, downloaded, total });
  }

  private async installEngine(signal: AbortSignal, model?: LocalModelSpec) {
    if (await this.engineInstalled(model, true)) return;
    const target = targetFor(model)!;
    const version = engineVersion(model);
    const directory = this.engineDirectory(model);
    const root = join(this.directory, "engine");
    const archive = join(root, `${version}${target.url.endsWith(".zip") ? ".zip" : ".tar.gz"}`);
    this.setPhase("engine", 0, target.bytes);
    await this.download(target.url, archive, target, signal);
    const staging = join(root, `${version}.staging-${process.pid}`);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    try {
      await run(systemTar(), ["-xf", archive, "-C", staging], { timeoutMs: 120_000 });
      const binary = join(staging, target.binary);
      if (!(await stat(binary).then((info) => info.isFile(), () => false))) throw new Error("Engine archive is missing its executable");
      if (process.platform !== "win32") await chmod(binary, 0o755);
      if (target.nativeBuild) {
        await writeFile(join(staging, "installation.json"), JSON.stringify({ schemaVersion: 1, nativeBuild: target.nativeBuild }));
      }
      signal.throwIfAborted();
      await rm(directory, { recursive: true, force: true });
      await rename(staging, directory);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    } finally {
      await rm(archive, { force: true });
    }
    if (!target.nativeBuild) this.hardware = undefined;
  }

  /** Resumable download into `<target>.partial`, then size and SHA-256 checks before the rename. */
  private async download(url: string, target: string, file: { bytes: number; sha256: string }, signal: AbortSignal) {
    if (await verifiedFile(target, file)) { this.setPhase(this.job?.phase ?? "download", file.bytes, file.bytes); return; }
    await mkdir(join(target, ".."), { recursive: true });
    const partial = `${target}.partial`;
    let offset = await stat(partial).then((info) => info.size, () => 0);
    if (offset > file.bytes) { await rm(partial, { force: true }); offset = 0; }
    if (offset < file.bytes) {
      const response = await this.fetcher(url, { signal, headers: offset ? { range: `bytes=${offset}-` } : {} });
      if (!response.ok || !response.body) throw new Error("Download failed");
      if (response.status !== 206) offset = 0;
      let count = offset;
      if (this.job) this.job.downloaded = count;
      const stream = Readable.fromWeb(response.body as never);
      stream.on("data", (bytes: Buffer) => {
        count += bytes.length;
        if (this.job) this.job.downloaded = Math.min(count, file.bytes);
        if (count > file.bytes) stream.destroy(new Error("Download exceeds the pinned size"));
      });
      await pipeline(stream, createWriteStream(partial, { flags: offset ? "a" : "w" }), { signal });
    }
    if (this.job?.phase === "download") this.job.phase = "verify";
    if (!(await verifiedFile(partial, file))) {
      await rm(partial, { force: true });
      throw new Error("Downloaded file failed verification");
    }
    await rename(partial, target);
  }

  /** Resolve only an already installed model. The chat picker owns download consent. */
  private async resolveAuto() {
    const { magnitudeAuto, models } = await this.status();
    const chosen = models.find((model) => model.id === magnitudeAuto?.modelId);
    if (!chosen?.installed || chosen.engine !== "magnitude") {
      throw new Error("No installed Magnitude model fits this PC right now. Choose a model under On your PC.");
    }
    return chosen.id;
  }

  /** The loaded model's loopback endpoint, loading it (and unloading another) when needed. */
  async endpoint(modelId: string, cancel?: AbortSignal): Promise<LocalModelEndpoint> {
    const model = localModelSpec(modelId === MAGNITUDE_AUTO_MODEL_ID ? await this.resolveAuto() : modelId);
    const signal = cancel ? AbortSignal.any([this.closing.signal, cancel]) : this.closing.signal;
    signal.throwIfAborted();
    if (this.loaded?.modelId === model.id && this.loaded.process.exitCode === null) {
      this.touch();
      return this.loaded;
    }
    while (this.loading) {
      const pending = await this.loading.catch(() => undefined);
      signal.throwIfAborted();
      if (pending?.modelId === model.id) return pending;
    }
    this.loading = this.start(model, signal).then((loaded) => {
      this.touch();
      return loaded;
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async start(model: LocalModelSpec, signal: AbortSignal): Promise<LocalModelEndpoint> {
    await this.unload();
    if (!(await this.engineInstalled(model, true))) throw new Error("The local model engine is missing or failed verification");
    const path = this.modelPath(model);
    if (!(await stat(path).then((info) => info.size === model.bytes, () => false))) throw new Error("This local model is not installed");
    if (model.engine === "magnitude") {
      signal.throwIfAborted();
      if (!(await verifiedFile(path, model))) throw new Error("Magnitude model failed verification");
      return this.startMagnitude(model, path, signal);
    }
    const port = await freePort();
    const apiKey = randomBytes(24).toString("base64url");
    // Keys of earlier starts that ended abruptly are useless; remove them too.
    for (const name of await readdir(this.directory).catch(() => [] as string[])) {
      if (/^key-\d+\.txt$/.test(name)) await rm(join(this.directory, name), { force: true });
    }
    const keyFile = join(this.directory, `key-${process.pid}.txt`);
    await mkdir(this.slotDirectory, { recursive: true });
    signal.throwIfAborted();
    await writeFile(keyFile, apiKey, { mode: 0o600 });
    const args = [
      "-m", path, "--host", "127.0.0.1", "--port", String(port), "--api-key-file", keyFile,
      "-ngl", "99", "-fa", "on", "-c", String(model.contextWindow), "-np", "1", "--jinja",
      "--reasoning", "off", "--no-webui", "--offline", "--cache-ram", "2048",
      // The prompt a model has already read survives an unload (saveSlot / prime).
      "--slot-save-path", this.slotDirectory,    ];
    if (signal.aborted) {
      await rm(keyFile, { force: true });
      signal.throwIfAborted();
    }
    const child = spawn(this.engineBinary()!, args, { cwd: this.engineDirectory(), windowsHide: true, stdio: ["ignore", "ignore", "ignore"], env: minimalEnv() });
    let tree: NativeProcessTree | undefined;
    child.once("exit", () => {
      tree?.close();
      void rm(keyFile, { force: true });
      if (this.loaded?.process === child) this.loaded = undefined;
    });
    child.once("error", () => undefined);
    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + START_TIMEOUT_MS;
    try {
      if (process.platform === "win32" && child.pid) tree = windowsProcessTree(child.pid);
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (child.exitCode !== null || child.signalCode !== null) throw new Error("The local model engine stopped while loading");
        const ready = await this.fetcher(`${baseUrl}/health`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
        }).then((response) => response.ok, () => false);
        signal.throwIfAborted();
        if (ready) {
          // The server read the key at start; do not leave it on disk.
          await rm(keyFile, { force: true });
          const loaded: Loaded = { modelId: model.id, baseUrl: `${baseUrl}/v1`, server: baseUrl, apiKey, contextWindow: model.contextWindow, process: child, ...(tree ? { tree } : {}) };
          await this.prime(loaded, signal);
          signal.throwIfAborted();
          this.loaded = loaded;
          return loaded;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error("The local model took too long to load");
    } catch (error) {
      await this.stopEngine(child, tree);
      await rm(keyFile, { force: true });
      throw error;
    }
  }

  private async startMagnitude(model: LocalModelSpec, path: string, cancel: AbortSignal): Promise<Loaded> {
    const target = magnitudeTarget()!;
    const directory = this.engineDirectory(model);
    const apiKey = randomBytes(32).toString("base64url");
    const instanceId = randomBytes(16).toString("hex");
    const launch = await magnitudeLaunch(this.directory, directory, path, instanceId, apiKey, minimalEnv());
    cancel.throwIfAborted();
    const child = spawn(toNamespacedPath(this.engineBinary(model)!), launch.args, {
      // On Unix the stdin watchdog requires its own process group so it can also
      // reap the worker if Desktop disappears. Keep the parent channel open.
      cwd: directory, detached: process.platform !== "win32", windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"], env: launch.env,
    });
    child.stdin.on("error", () => undefined);
    let tree: NativeProcessTree | undefined;
    child.once("exit", () => {
      tree?.close();
      if (this.loaded?.process === child) this.loaded = undefined;
    });
    child.once("error", () => undefined);
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(300_000)]);
    try {
      if (process.platform === "win32" && child.pid) tree = windowsProcessTree(child.pid);
      const endpoint = await magnitudeEndpoint(child, instanceId, target.nativeBuild, apiKey, model.contextWindow, signal, this.fetcher);
      const loaded = { ...endpoint, modelId: model.id, process: child, tree };
      await this.prime(loaded, signal);
      signal.throwIfAborted();
      this.loaded = loaded;
      return loaded;
    } catch (error) {
      await this.stopEngine(child, tree);
      throw error;
    }
  }

  /**
   * Make the first real turn fast: one tiny request compiles the GPU kernels (the first
   * request after a load ran at a fifth of the speed), then the prompt this model had
   * already read before its last unload comes back from disk instead of being read again.
   */
  private async prime(loaded: Loaded, signal: AbortSignal) {
    const headers = { "content-type": "application/json", authorization: `Bearer ${loaded.apiKey}` };
    if (loaded.servedModelId) {
      const response = await this.fetcher(`${loaded.baseUrl}/chat/completions`, {
        method: "POST", headers, signal, redirect: "error",
        body: JSON.stringify({ model: loaded.servedModelId, messages: [{ role: "user", content: "Hi" }], max_tokens: 1, temperature: 0 }),
      });
      if (!response.ok || (await response.json() as { model: string }).model !== loaded.servedModelId) {
        throw new Error("Magnitude could not load this model");
      }
      return;
    }
    await this.fetcher(`${loaded.baseUrl}/chat/completions`, {
      method: "POST", headers, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }], max_tokens: 1, temperature: 0, cache_prompt: false }),
    }).then((response) => response.arrayBuffer(), () => undefined);
    signal.throwIfAborted();
    const file = slotFile(loaded.modelId);
    if (await stat(join(this.slotDirectory, file)).then((info) => info.isFile(), () => false)) {
      await this.fetcher(`${loaded.server}/slots/0?action=restore`, {
        method: "POST", headers, body: JSON.stringify({ filename: file }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      }).then((response) => response.arrayBuffer(), () => undefined);
    }
  }

  /** Keep the prompt the model has read, so the next load does not read it again. */
  private async saveSlot(loaded: Loaded) {
    if (loaded.servedModelId) return;
    await this.fetcher(`${loaded.server}/slots/0?action=save`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${loaded.apiKey}` },
      body: JSON.stringify({ filename: slotFile(loaded.modelId) }), signal: AbortSignal.timeout(10_000),
    }).then((response) => response.arrayBuffer(), () => undefined);
  }

  /** Load an installed model ahead of use (a chat with it opened), so its first answer starts at once. */
  async warm(modelId: unknown) {
    if (this.working) return;
    if (modelId === MAGNITUDE_AUTO_MODEL_ID) {
      await this.endpoint(modelId);
      return;
    }
    const model = localModelSpec(modelId);
    if (!(await stat(this.modelPath(model)).then((info) => info.size === model.bytes, () => false))) return;
    await this.endpoint(model.id);
  }

  /** Measure this PC's real speed with a short agent-like request and remember it. */
  private async measure(endpoint: LocalModelEndpoint, signal: AbortSignal) {
    const { modelId, servedModelId } = endpoint;
    const filler = "You help the person with files and the web. Keep answers short and check before changing anything. ";
    if (servedModelId) {
      const speed = await measureMagnitude({ ...endpoint, servedModelId }, filler.repeat(24),
        this.fetcher, AbortSignal.any([signal, AbortSignal.timeout(120_000)]));
      return this.saveSpeed(modelId, speed);
    }
    const ask = async (content: string, maxTokens: number) => {
      const response = await this.fetcher(`${endpoint.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.apiKey}` },
        body: JSON.stringify({ messages: [{ role: "system", content }, { role: "user", content: "Explain in two sentences what a file is." }], max_tokens: maxTokens, temperature: 0, cache_prompt: false }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      });
      if (!response.ok) throw new Error("The local model did not answer");
      return (await response.json() as { timings?: { prompt_per_second?: number; predicted_per_second?: number } }).timings;
    };
    // endpoint() already warmed the kernels (prime), so this measures the real speed.
    const timings = await ask(filler.repeat(24), 96);
    if (!timings?.predicted_per_second) return;
    await this.saveSpeed(modelId, { prefill: Math.round(timings.prompt_per_second ?? 0), generation: Math.round(timings.predicted_per_second * 10) / 10 });
  }

  private touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { void this.unload(); }, IDLE_UNLOAD_MS);
    this.idleTimer.unref?.();
    if (!this.loaded?.servedModelId) this.scheduleSave(SAVE_AFTER_USE_MS);
  }

  /**
   * Save what the model has read shortly after a turn, not only on a clean unload: a crash,
   * a forced quit or a power cut would otherwise lose it and the next first answer would
   * read the whole prompt again. Waits while the model is still working.
   */
  private scheduleSave(delay: number) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(async () => {
      const loaded = this.loaded;
      if (!loaded || loaded.servedModelId || loaded.process.exitCode !== null) return;
      const busy = await this.fetcher(`${loaded.server}/slots`, {
        headers: { authorization: `Bearer ${loaded.apiKey}` }, signal: AbortSignal.timeout(5_000),
      }).then(async (response) => ((await response.json()) as { is_processing?: boolean }[]).some((slot) => slot.is_processing), () => false);
      if (busy) this.scheduleSave(SAVE_AFTER_USE_MS);
      else if (this.loaded === loaded) await this.saveSlot(loaded);
    }, delay);
    this.saveTimer.unref?.();
  }

  async unload() {
    clearTimeout(this.idleTimer);
    clearTimeout(this.saveTimer);
    if (this.unloading) return this.unloading;
    const loaded = this.loaded;
    this.loaded = undefined;
    if (!loaded || loaded.process.exitCode !== null) return;
    this.unloading = this.saveSlot(loaded)
      .finally(() => this.stopEngine(loaded.process, loaded.tree))
      .finally(() => { this.unloading = undefined; });
    return this.unloading;
  }

  async shutdown() {
    this.closing.abort();
    this.job?.abort.abort();
    await this.loading?.catch(() => undefined);
    await this.unload();
  }

  private async stopEngine(child: ChildProcess, tree?: NativeProcessTree) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const exited = new Promise<true>(resolve => child.once("exit", () => resolve(true)));
    try {
      // Only Magnitude has a parent control channel. EOF is reserved for an abrupt exit.
      if (child.stdin?.writable) child.stdin.write('{"type":"shutdown"}\n');
      else if (tree) tree.kill();
      else child.kill();
      const stopped = await Promise.race([exited, new Promise<false>(resolve => { timeout = setTimeout(() => resolve(false), 5_000); })]);
      if (!stopped) {
        child.stdin?.destroy();
        if (tree) tree.close(); else child.kill("SIGKILL");
      }
    } finally {
      clearTimeout(timeout);
    }
  }
}
