import { windowsProcessTree, type NativeProcessTree } from "../../../packages/adapters/src/desktop-process-tree.js";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, rename, unlink } from "node:fs/promises";
import type { LocalDictationOptions, LocalVoiceModelKind, LocalVoiceModelStatus, LocalVoiceStatus } from "@mycellios/contracts";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import baseModels from "./local-voice-models.json" with { type: "json" };
import { CohereDictation, cohereFiles, cohereSupported, removeCohereRuntime } from "./cohere-dictation.js";

const models = { ...baseModels, cohere: cohereFiles };

// Pinned public model manifests: Parakeet (CC-BY-4.0), Supertonic (OpenRAIL-M).
// Pins match the reference app's speech-models manifest; inference uses sherpa-onnx (Apache-2.0).
const require = createRequire(import.meta.url);
const baseKinds = ["asr", "tts"] as const;
const modelKinds: readonly LocalVoiceModelKind[] = cohereSupported ? [...baseKinds, "cohere"] : baseKinds;

function modelState(kind: LocalVoiceModelKind) {
  return {
    ready: false,
    downloaded: 0,
    total: models[kind].reduce((sum, file) => sum + file.bytes, 0),
    nextCheck: 0,
    checking: undefined as Promise<void> | undefined,
    preparing: undefined as Promise<void> | undefined,
    error: undefined as string | undefined,
  };
}

export function requireVoiceModelKind(value: unknown): LocalVoiceModelKind {
  if (value === "asr" || value === "tts" || (value === "cohere" && cohereSupported)) return value;
  throw new Error("Invalid voice model");
}

export function requireDictationOptions(input: unknown): LocalDictationOptions | undefined {
  if (input === undefined) return undefined;
  if (cohereSupported && input && typeof input === "object" && "model" in input && input.model === "cohere") {
    const language = "language" in input && typeof input.language === "string" && input.language.length <= 20
      ? input.language : undefined;
    return { model: "cohere", language, gpuOnly: "gpuOnly" in input && input.gpuOnly === true ? true : undefined };
  }
  throw new Error("Invalid local dictation model");
}

async function verifiedModel(target: string, file: { bytes: number; sha256: string }) {
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.size !== file.bytes) return false;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(target)) hash.update(bytes);
    return hash.digest("hex") === file.sha256;
  } catch { return false; }
}

/**
 * One voice process per model: speech recognition and speech synthesis run in separate processes,
 * so cutting a spoken reply short (which stops the synthesis process) never unloads the
 * recognition model, and recognising the person never waits behind a reply being generated.
 */
function voiceLane() {
  return {
    worker: undefined as ChildProcess | undefined,
    tree: undefined as NativeProcessTree | undefined,
    owner: undefined as number | undefined,
    busy: false,
    stopping: undefined as Promise<void> | undefined,
    idleTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  };
}

export class LocalVoice {
  private readonly models = { asr: modelState("asr"), tts: modelState("tts"), cohere: modelState("cohere") };
  private readonly lanes = { asr: voiceLane(), tts: voiceLane(), cohere: voiceLane() };
  private readonly cohere: CohereDictation;
  private removing = false;
  constructor(private directory: string, private nodeExecutable = process.execPath) {
    this.cohere = new CohereDictation(join(directory, "cohere"));
  }
  private modelStatus(kind: LocalVoiceModelKind): LocalVoiceModelStatus {
    const { ready, preparing, downloaded, total, error } = this.models[kind];
    return { ready, preparing: Boolean(preparing), downloaded, total, error };
  }
  status(): LocalVoiceStatus {
    const asr = this.modelStatus("asr");
    const tts = this.modelStatus("tts");
    const cohere = cohereSupported ? { ...this.modelStatus("cohere"), gpuVerified: this.cohere.gpuVerified } : undefined;
    return {
      ready: asr.ready && tts.ready,
      preparing: asr.preparing || tts.preparing || Boolean(cohere?.preparing),
      downloaded: asr.downloaded + tts.downloaded,
      total: asr.total + tts.total,
      error: asr.error ?? tts.error,
      models: { asr, tts, ...(cohere && { cohere }) },
    };
  }
  async statusFromDisk() {
    await Promise.all(modelKinds.map(kind => this.checkStoredModel(kind)));
    return this.status();
  }
  private async checkStoredModel(kind: LocalVoiceModelKind) {
    const state = this.models[kind];
    if (state.checking) return state.checking;
    if (this.removing || state.ready || state.preparing || Date.now() < state.nextCheck) return;
    state.checking = (async () => {
      for (const file of models[kind]) {
        if (!(await verifiedModel(join(this.directory, kind, file.name), file))) return;
      }
      if (kind === "cohere") await this.cohere.restoreGpuQualification();
      state.downloaded = state.total;
      state.ready = true;
    })().finally(() => {
      state.checking = undefined;
      state.nextCheck = Date.now() + 30_000;
    });
    return state.checking;
  }
  async prepare() {
    for (const kind of baseKinds) await this.prepareModel(kind);
  }
  async prepareModel(kind: LocalVoiceModelKind) {
    requireVoiceModelKind(kind);
    const state = this.models[kind];
    if (this.removing) throw new Error("A local voice model is being removed");
    if (state.ready && (kind !== "cohere" || this.lanes.cohere.busy)) return;
    if (state.preparing) return state.preparing;
    state.error = undefined;
    state.preparing = (async () => {
      await state.checking;
      if (!state.ready) await this.download(kind);
      if (kind === "cohere") {
        await this.cohere.qualifyGpu(join(dirname(this.nodeExecutable), "assets", "cohere-qualification.wav"));
        this.scheduleIdleStop(kind);
      }
    })().catch((error) => {
      state.error = "Local voice preparation failed. Retry to resume verified files.";
      throw error;
    }).finally(() => { state.preparing = undefined; });
    return state.preparing;
  }
  private async download(kind: LocalVoiceModelKind) {
    const state = this.models[kind];
    state.downloaded = 0;
    const modelDirectory = join(this.directory, kind);
    await mkdir(modelDirectory, { recursive: true });
    for (const path of [this.directory, modelDirectory]) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid model directory");
    }
    for (const file of models[kind]) {
      const completed = state.downloaded;
      const target = join(this.directory, kind, file.name);
      if (!(await verifiedModel(target, file))) {
        const temporary = target + `.partial-${process.pid}-${Date.now()}`;
        const response = await fetch(file.url, { signal: AbortSignal.timeout(600_000) });
        if (!response.ok || !response.body) throw new Error("Model download failed");
        let count = 0;
        const hash = createHash("sha256");
        const stream = Readable.fromWeb(response.body as never);
        stream.on("data", (bytes: Buffer) => {
          count += bytes.length;
          state.downloaded = completed + Math.min(count, file.bytes);
          if (count > file.bytes) stream.destroy(new Error("Model exceeds pinned size"));
          hash.update(bytes);
        });
        try {
          await pipeline(stream, createWriteStream(temporary));
          if (count !== file.bytes || hash.digest("hex") !== file.sha256) throw new Error("Model integrity failed");
          await rename(temporary, target);
        } catch (error) {
          await unlink(temporary).catch(() => {});
          throw error;
        }
      }
      state.downloaded = completed + file.bytes;
    }
    state.ready = true;
  }
  async removeModel(kind: LocalVoiceModelKind) {
    requireVoiceModelKind(kind);
    if (modelKinds.some(model => this.lanes[model].busy) || this.removing || modelKinds.some(model => this.models[model].preparing)) {
      throw new Error("Wait for local voice to finish before removing a model");
    }
    this.removing = true;
    const state = this.models[kind];
    try {
      await state.checking;
      await this.stop(undefined, modelKinds);
      state.ready = false;
      state.downloaded = 0;
      state.nextCheck = 0;
      state.error = undefined;
      const modelDirectory = join(this.directory, kind);
      for (const directory of [this.directory, modelDirectory]) {
        const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
        if (!info) return;
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid model directory");
      }
      if (kind === "cohere") {
        await this.cohere.clearGpuQualification();
        await removeCohereRuntime(modelDirectory);
      }
      for (const file of models[kind]) {
        await unlink(join(modelDirectory, file.name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    } finally {
      this.removing = false;
    }
  }
  async transcribe(owner: number, samples: unknown, options?: LocalDictationOptions) {
    if (!(samples instanceof Float32Array)) throw new Error("Invalid audio");
    return this.run(owner, { samples, language: options?.language, model: options?.model, gpuOnly: options?.gpuOnly });
  }
  async run(owner: number, input: { samples?: Float32Array; text?: string; language?: string; speed?: number; sid?: 0 | 2 | 6; model?: "cohere"; gpuOnly?: true }) {
    const kind = input.samples ? input.model ?? "asr" : "tts";
    const lane = this.lanes[kind];
    if (!this.models[kind].ready || (kind === "cohere" && this.models.cohere.preparing) || lane.busy || this.removing || lane.stopping) {
      throw new Error("Local voice is not ready or is busy");
    }
    if (input.samples && (!(input.samples instanceof Float32Array) || !input.samples.length || input.samples.length > 16000 * 60 ||
      !input.samples.every(Number.isFinite))) throw new Error("Invalid audio");
    if (!input.samples && (typeof input.text !== "string" || !input.text.trim() || input.text.length > 2000)) throw new Error("Invalid speech text");
    lane.busy = true;
    lane.owner = owner;
    clearTimeout(lane.idleTimer);
    try {
      if (kind === "cohere") return await this.cohere.transcribe(input.samples!, input.language, input.gpuOnly);
      const unpacked = (file: string) => file.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
      if (!lane.worker?.connected) {
        const spawned = spawn(unpacked(this.nodeExecutable), ["-e", VOICE_WORKER], { windowsHide: true,
          serialization: "json", stdio: ["ignore", "ignore", "pipe", "ipc"],
          env: Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|LANG|LC_.*)$/i.test(key))),
        });
        lane.worker = spawned;
        spawned.on("error", () => undefined);
        spawned.stderr?.resume();
        if (process.platform === "win32") {
          if (!spawned.pid) throw new Error("Voice process could not start");
          const tree = windowsProcessTree(spawned.pid);
          lane.tree = tree;
          spawned.once("exit", () => tree.close());
        }
      }
      const worker = lane.worker!;
      return await new Promise<{ text?: string; samples?: Float32Array; sampleRate?: number }>((resolve, reject) => {
        const clean = () => { clearTimeout(timer); worker.off("message", message); worker.off("error", fail); worker.off("exit", exited); };
        const fail = (error: Error) => { clean(); reject(error); };
        const exited = () => fail(new Error("Voice stopped"));
        const message = (result: {error?: boolean; detail?: string; text?: string; pcm?: string; sampleRate?: number}) => {
          clean(); result.error ? reject(new Error(`Local voice inference failed: ${(result.detail ?? "unknown native failure").slice(0, 200)}`)) : (() => {
            if (result.pcm) {
              const bytes = Buffer.from(result.pcm, "base64");
              if (bytes.length > 48_000 * 180 * 4 || bytes.length % 4 || !result.sampleRate || result.sampleRate < 8000 || result.sampleRate > 48000) return reject(new Error("Invalid native audio"));
              resolve({samples:new Float32Array(new Uint8Array(bytes).buffer),sampleRate:result.sampleRate});
            } else resolve({text:result.text});
          })();
        };
        const timer = setTimeout(() => { lane.tree?.kill(); worker.kill(); fail(new Error("Voice timed out")); }, 120_000);
        worker.once("message", message); worker.once("error", fail); worker.once("exit", exited);
        worker.send({directory:this.directory,runtime:unpacked(require.resolve("sherpa-onnx-node")),input:{...input,samples:input.samples ? Buffer.from(input.samples.buffer,input.samples.byteOffset,input.samples.byteLength).toString("base64") : undefined}}, error => { if(error) fail(error); });
      });
    } catch (error) {
      await this.stop(undefined, [kind]); throw error;
    } finally {
      lane.busy = false;
      this.scheduleIdleStop(kind);
    }
  }
  private scheduleIdleStop(kind: LocalVoiceModelKind) {
    const lane = this.lanes[kind];
    clearTimeout(lane.idleTimer);
    // Recognition stays warm through pauses. Speech synthesis is cheaper to restart.
    lane.idleTimer = setTimeout(() => { if (!lane.busy) void this.stop(undefined, [kind]); }, kind === "tts" ? 60_000 : 5 * 60_000);
    lane.idleTimer.unref();
  }
  /** Stops the given voice processes (both by default), only those last used by `owner` when given. */
  async stop(owner?: number, kinds: readonly LocalVoiceModelKind[] = modelKinds) {
    await Promise.all(kinds.map(kind => {
      const lane = this.lanes[kind];
      if (owner !== undefined && owner !== lane.owner) return undefined;
      lane.stopping ??= this.stopWorker(kind).finally(() => { lane.stopping = undefined; });
      return lane.stopping;
    }));
  }
  private async stopWorker(kind: LocalVoiceModelKind) {
    const lane = this.lanes[kind];
    clearTimeout(lane.idleTimer);
    if (kind === "cohere") {
      await this.cohere.stop();
      return;
    }
    const tree = lane.tree; lane.tree = undefined;
    tree?.kill();
    const host = lane.worker; lane.worker = undefined;
    if (!host || host.exitCode !== null) { tree?.close(); return; }
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 2000); timer.unref();
      host.once("exit", () => { clearTimeout(timer); resolve(); }); host.kill();
    });
    tree?.close();
  }

}

const VOICE_WORKER = `
let asr,tts;process.on('disconnect',()=>process.exit());process.on('message',(d)=>{const p={postMessage:r=>process.send(r)};
const {join}=require('node:path'); const s=require(d.runtime); const f=(k,n)=>join(d.directory,k,n);
try {
 if(d.input.samples){
  const r=asr??=new s.OfflineRecognizer({featConfig:{sampleRate:16000,featureDim:80},modelConfig:{
   transducer:{encoder:f('asr','encoder.int8.onnx'),decoder:f('asr','decoder.int8.onnx'),joiner:f('asr','joiner.int8.onnx')},
   tokens:f('asr','tokens.txt'),numThreads:2,provider:'cpu',modelType:'nemo_transducer'}});
  const bytes=Buffer.from(d.input.samples,'base64');const samples=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
  const stream=r.createStream(); stream.acceptWaveform({sampleRate:16000,samples});r.decode(stream);p.postMessage({text:r.getResult(stream).text});
 }else{
  const t=tts??=new s.OfflineTts({model:{supertonic:{durationPredictor:f('tts','duration_predictor.int8.onnx'),textEncoder:f('tts','text_encoder.int8.onnx'),
   vectorEstimator:f('tts','vector_estimator.int8.onnx'),vocoder:f('tts','vocoder.int8.onnx'),ttsJson:f('tts','tts.json'),unicodeIndexer:f('tts','unicode_indexer.bin'),voiceStyle:f('tts','voice.bin')},numThreads:2,provider:'cpu'},maxNumSentences:1});
  const a=t.generate({text:d.input.text,generationConfig:new s.GenerationConfig({sid:[2,6].includes(d.input.sid)?d.input.sid:0,speed:Math.max(.5,Math.min(2,d.input.speed||1)),numSteps:8,extra:{lang:d.input.language||'es'}})});
  p.postMessage({pcm:Buffer.from(a.samples.buffer,a.samples.byteOffset,a.samples.byteLength).toString('base64'),sampleRate:a.sampleRate});
 }
}catch(e){p.postMessage({error:true,detail:String(e.message).slice(0,500)});}
});
`;
