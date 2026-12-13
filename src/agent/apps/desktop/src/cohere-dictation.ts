import { COHERE_DICTATION_LANGUAGES } from "../../../packages/contracts/src/desktop.js";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { readBoundedResponseBytes } from "../../../packages/core/src/response-bytes.js";
import { windowsProcessTree } from "../../../packages/adapters/src/desktop-process-tree.js";

const archive = "crispasr-windows-x86_64-vulkan.zip";
const weights = "cohere-transcribe-2-nano-q4_k.gguf";
const releaseDirectory = "crispasr-windows-x86_64-vulkan";
const runtimeFiles = {
  "crispasr.exe": "ad5560e67122875a9cb503ab4fa7e7050a5eb0fd476e22dfabbc89b37a7d6d22",
  "crispasr.dll": "f8db74a564ae5f1c596a8dca7de325bb89689ff98a6bc34c43803a10b46e4ca3",
  "ggml-base.dll": "8172c3a7eca9e322935e31f696218eefee83a8b86edda77c899429390b57a37e",
  "ggml-cpu.dll": "6fa732b5f295e4c70bc4af138b5d4a059e394cbce72fde4cae664a65b7036989",
  "ggml-vulkan.dll": "77ced60bb0c8f01c5e129fc628188e452fa99f4e2900d1835d633a5180040ae1",
  "ggml.dll": "a3912e00167d4e98c414e5ebccdfd8819ea7206583b1b9641902ff936a03bca6",
  "whisper.dll": "f8db74a564ae5f1c596a8dca7de325bb89689ff98a6bc34c43803a10b46e4ca3",
  LICENSE: "51b246c135c42131ec3bee3ed9a70284b2559f0516d76c9f617dcddb9e682869",
  "THIRD_PARTY_NOTICES.txt": "7ad088611f61730ea5bcd495db8ed74f3fb77d68653238f3197b480f04b20010",
};

export const cohereFiles = [
  {
    name: archive,
    bytes: 38_090_665,
    sha256: "71170db79c9d0e42f1d652a98eabca19198e5eaceb517201437c9d28a38db568",
    url: "https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.57/crispasr-windows-x86_64-vulkan.zip",
  },
  {
    name: weights,
    bytes: 283_641_920,
    sha256: "8371a9b6f043166d2775094de78bf070f949959abb5739be247c5300b8deb3b6",
    url: "https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/9a191d6b52e9f34aeb69411cb801c0ec4931f857/cohere-transcribe-2-nano-q4_k.gguf",
  },
];
export const cohereSupported = process.platform === "win32" && process.arch === "x64";

const execute = promisify(execFile);
const gpuReceipt = "vulkan-dictation-v1";
const gpuReceiptContents = cohereFiles.map(file => file.sha256).join("\n");

export function cohereLanguage(value: unknown): string {
  if (typeof value !== "string") return "auto";
  const code = value.toLowerCase().split("-")[0]!;
  return COHERE_DICTATION_LANGUAGES.includes(code) ? code : "auto";
}

export function pcmToWav(samples: Float32Array): ArrayBuffer {
  const bytes = new ArrayBuffer(44 + 2 * samples.length);
  const view = new DataView(bytes);
  view.setUint32(0, 0x52494646);
  view.setUint32(4, bytes.byteLength - 8, true);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, 2 * samples.length, true);
  for (const [index, sample] of samples.entries()) {
    const clamped = Math.min(1, Math.max(-1, sample));
    view.setInt16(44 + 2 * index, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

async function fileMatches(path: string, expected: string) {
  try {
    if (!(await lstat(path)).isFile()) return false;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest("hex") === expected;
  } catch { return false; }
}

async function verifiedRuntime(directory: string) {
  const info = await lstat(directory).catch(() => null);
  return info?.isDirectory() && !info.isSymbolicLink() &&
    (await readdir(directory)).length === Object.keys(runtimeFiles).length &&
    (await Promise.all(Object.entries(runtimeFiles).map(([name, hash]) => fileMatches(join(directory, name), hash))))
      .every(Boolean);
}

export async function removeCohereRuntime(directory: string) {
  const target = join(directory, "runtime-0.8.57");
  const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid Cohere runtime directory");
  for (const name of Object.keys(runtimeFiles)) {
    await unlink(join(target, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  await rmdir(target);
}

async function prepareRuntime(directory: string) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid Cohere model directory");
  const target = join(directory, "runtime-0.8.57");
  if (await verifiedRuntime(target)) return target;
  if (!(await fileMatches(join(directory, archive), cohereFiles[0]!.sha256))) {
    throw new Error("Cohere runtime failed verification");
  }
  const stage = await mkdtemp(join(directory, ".runtime-"));
  try {
    await execute(join(process.env.SystemRoot ?? "C:\Windows", "System32", "tar.exe"), [
      "-xf", join(directory, archive), "-C", stage, "--",
      ...Object.keys(runtimeFiles).map(name => releaseDirectory + "/" + name),
    ], { windowsHide: true, timeout: 30_000 });
    const extracted = join(stage, releaseDirectory);
    if (!(await verifiedRuntime(extracted))) throw new Error("Cohere runtime failed verification");
    await removeCohereRuntime(directory);
    await rename(extracted, target);
    return target;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function getLoopbackPort() {
  const reservation = createServer();
  return new Promise<number>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      const address = reservation.address();
      reservation.close(error => {
        if (error || !address || typeof address === "string") reject(error ?? new Error("No dictation port"));
        else resolve(address.port);
      });
    });
  });
}

type Runtime = { child: ChildProcess; url: string; key: string; accelerated: boolean };

export class CohereDictation {
  private runtime?: Runtime;
  private abort?: AbortController;
  private preferCpu = false;
  gpuVerified = false;
  constructor(private readonly directory: string) {}

  async restoreGpuQualification() {
    const file = join(this.directory, gpuReceipt);
    const info = await lstat(file).catch(() => null);
    this.gpuVerified = info !== null && info.isFile() && info.size === gpuReceiptContents.length
      && await readFile(file, "utf8").catch(() => "") === gpuReceiptContents;
  }

  async clearGpuQualification() {
    this.gpuVerified = false;
    await unlink(join(this.directory, gpuReceipt)).catch(() => {});
  }

  /** Transcribe the packaged Spanish test phrase before opting this device in to automatic use. */
  async qualifyGpu(samplePath: string) {
    if (this.runtime?.accelerated && this.gpuVerified) return;
    if (this.runtime && !this.runtime.accelerated) await this.stopRuntime();
    this.preferCpu = false;
    const abort = new AbortController();
    this.abort = abort;
    try {
      const wav = await readFile(samplePath);
      const { text } = await this.request(new Uint8Array(wav), "es", abort.signal, true);
      if (text.toLocaleLowerCase("es").replace(/[^\p{L} ]/gu, "").trim() !== "abre el chat") {
        throw new Error("Cohere GPU qualification did not recognize the test phrase");
      }
      abort.signal.throwIfAborted();
      await writeFile(join(this.directory, gpuReceipt), gpuReceiptContents);
      this.gpuVerified = true;
    } catch {
      await this.clearGpuQualification();
      await this.stopRuntime();
    } finally {
      if (this.abort === abort) this.abort = undefined;
    }
  }

  async transcribe(samples: Float32Array, language: string | undefined, gpuOnly = false) {
    const abort = new AbortController();
    this.abort = abort;
    try {
      const wav = new Uint8Array(pcmToWav(samples));
      try {
        return await this.request(wav, language, abort.signal, gpuOnly);
      } catch (error) {
        if (abort.signal.aborted) throw error;
        await this.clearGpuQualification();
        if (gpuOnly || this.preferCpu) throw error;
        await this.stopRuntime();
        this.preferCpu = true;
        return await this.request(wav, language, abort.signal);
      }
    } finally {
      if (this.abort === abort) this.abort = undefined;
    }
  }

  async stop() {
    this.abort?.abort(new Error("Local dictation stopped"));
    await this.stopRuntime();
  }

  private async stopRuntime() {
    const runtime = this.runtime;
    this.runtime = undefined;
    if (!runtime?.child.pid || runtime.child.exitCode !== null || runtime.child.signalCode !== null) return;
    const exited = once(runtime.child, "exit", { signal: AbortSignal.timeout(2000) }).catch(() => {});
    runtime.child.kill();
    await exited;
  }

  private async request(wav: Uint8Array<ArrayBuffer>, language: string | undefined, signal: AbortSignal, gpuOnly = false) {
    const runtime = this.runtime ?? await this.start(signal);
    if (gpuOnly && !runtime.accelerated) throw new Error("Cohere GPU acceleration is unavailable");
    const body = new FormData();
    body.append("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
    body.append("language", cohereLanguage(language));
    body.append("response_format", "json");
    const response = await fetch(runtime.url + "/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: "Bearer " + runtime.key },
      body,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Cohere local transcription failed");
    }
    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: 64 * 1024, tooLargeMessage: "Cohere returned too much text", read: operation => operation(),
    });
    const result = JSON.parse(new TextDecoder().decode(bytes)) as { text?: unknown };
    if (typeof result.text !== "string") throw new Error("Cohere returned invalid text");
    return { text: result.text.trim() };
  }

  private async start(signal: AbortSignal): Promise<Runtime> {
    const directory = await prepareRuntime(this.directory);
    const port = await getLoopbackPort();
    signal.throwIfAborted();
    const key = randomBytes(32).toString("hex");
    const url = "http://127.0.0.1:" + port;
    const child = spawn(join(directory, "crispasr.exe"), [
      "--server", "--host", "127.0.0.1", "--port", String(port), "--api-keys", key,
      "--backend", "cohere_v2", "--threads", "2", "--no-warmup", "--transcript-mode", "clean",
      "-m", join(this.directory, weights), ...(this.preferCpu ? ["--no-gpu"] : ["--gpu-backend", "vulkan"]),
    ], {
      cwd: directory,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        /^(SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|LANG|LC_.*)$/i.test(name))),
    });
    const runtime = { child, url, key, accelerated: false };
    this.runtime = runtime;
    try {
      await new Promise<void>((resolve, reject) => {
        let output = "";
        const clear = () => {
          clearTimeout(timer);
          child.stdout?.off("data", read);
          child.stderr?.off("data", read);
          child.off("exit", exited);
          signal.removeEventListener("abort", aborted);
        };
        const fail = (error: unknown) => { clear(); reject(error); };
        const exited = () => fail(new Error("Cohere runtime exited"));
        const aborted = () => fail(signal.reason);
        const read = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-12_000);
          if (output.includes("listening on 127.0.0.1:" + port + "\n") || output.includes("listening on 127.0.0.1:" + port + "\r\n")) {
            runtime.accelerated = /^cohere_v2: encoder [^\r\n]* backend Vulkan\d+\s*$/m.test(output);
            clear();
            resolve();
          }
        };
        const timer = setTimeout(() => fail(new Error("Cohere startup timed out")), 32_000);
        child.on("error", fail);
        child.once("exit", exited);
        signal.addEventListener("abort", aborted, { once: true });
        child.stdout?.on("data", read);
        child.stderr?.on("data", read);
        if (child.pid) {
          try {
            const tree = windowsProcessTree(child.pid);
            child.once("exit", () => {
              tree.close();
              if (this.runtime?.child === child) this.runtime = undefined;
            });
          } catch (error) { fail(error); }
        }
      });
      child.stdout?.resume();
      child.stderr?.resume();
      // The listener may announce itself just before accepting connections.
      for (let attempt = 0; attempt < 5; attempt++) {
        signal.throwIfAborted();
        const response = await fetch(url + "/health", {
          redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(500)]),
        }).catch(() => null);
        if (response?.ok) {
          await response.body?.cancel().catch(() => {});
          return runtime;
        }
        await delay(60, undefined, { signal });
      }
      throw new Error("Cohere is unavailable");
    } catch (error) {
      await this.stopRuntime();
      throw error;
    }
  }
}
