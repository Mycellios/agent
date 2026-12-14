import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WORKLET = join(dirname(fileURLToPath(import.meta.url)), "../../public/audio/pcm16-capture-v1.js");
const source = readFileSync(WORKLET, "utf8");

type Posted = { buffer: ArrayBuffer; transfer: Transferable[] };
type Processor = {
  process(inputs: Float32Array[][]): boolean;
  port: { messages: Posted[] };
};

/** Loads the worklet file the way the browser does: globals only, no imports. */
function load(rate: number, chunkSamples?: number, target = 16000): { processor: Processor; registered: string[] } {
  const registered: string[] = [];
  let ctor: (new (options?: unknown) => Processor) | undefined;
  class AudioWorkletProcessor {
    port = {
      messages: [] as Posted[],
      postMessage(buffer: ArrayBuffer, transfer: Transferable[]) {
        this.messages.push({ buffer, transfer });
      },
    };
  }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", source)(
    AudioWorkletProcessor,
    (name: string, impl: typeof ctor) => {
      registered.push(name);
      ctor = impl;
    },
    rate,
  );
  return {
    registered,
    processor: new ctor!(chunkSamples ? { processorOptions: { chunkSamples, rate: target } } : {}),
  };
}

/** Feeds `total` input frames in 128-frame render quanta. */
function feed(processor: Processor, rate: number, total: number, sample: (index: number) => number) {
  for (let start = 0; start < total; start += 128) {
    const block = new Float32Array(Math.min(128, total - start));
    for (let i = 0; i < block.length; i++) block[i] = sample(start + i);
    expect(processor.process([[block]])).toBe(true);
  }
  void rate;
}

function samples(processor: Processor): Int16Array {
  const parts = processor.port.messages.map((message) => new Int16Array(message.buffer));
  const all = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

describe("pcm16-capture worklet", () => {
  it("registers the processor under its versioned name with no imports", () => {
    expect(load(48_000).registered).toEqual(["pcm16-capture"]);
    expect(source).not.toMatch(/^\s*import\s/m);
  });

  it("emits 1600-sample chunks (100 ms at 16 kHz) as transferred buffers from 48 kHz input", () => {
    const { processor } = load(48_000);
    // 1 s of input is exactly 10 chunks of 100 ms.
    feed(processor, 48_000, 48_000, () => 0.25);
    expect(processor.port.messages).toHaveLength(10);
    for (const message of processor.port.messages) {
      expect(message.buffer.byteLength).toBe(3200);
      expect(message.transfer).toEqual([message.buffer]);
    }
    expect(samples(processor).every((value) => value === Math.round(0.25 * 0x7fff))).toBe(true);
  });

  it("sends 40 ms frames of 24 kHz PCM for Qwen", () => {
    const { processor } = load(48_000, 960, 24000);
    feed(processor, 48_000, 48_000, () => 0.5);
    expect(processor.port.messages).toHaveLength(25);
    expect(processor.port.messages[0]?.buffer.byteLength).toBe(1920);
  });

  it("resamples 44.1 kHz input to 16 kHz without drift", () => {
    const { processor } = load(44_100);
    feed(processor, 44_100, 44_100, () => -0.5);
    // 44100 input frames = 16000 output samples = 10 chunks, give or take the unfinished sample.
    expect(processor.port.messages.length).toBe(10);
    expect(samples(processor).every((value) => value === Math.round(-0.5 * 0x8000))).toBe(true);
  });

  it("keeps a tone continuous across render quanta", () => {
    const { processor } = load(48_000);
    const hz = 440;
    feed(processor, 48_000, 48_000 / 2, (i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / 48_000));
    const out = samples(processor);
    expect(out.length).toBe(8000);
    // The box filter keeps a 440 Hz tone at about its amplitude and the zero crossings
    // fall where a 16 kHz sampling of the same tone puts them: no gaps at block edges.
    let crossings = 0;
    for (let i = 1; i < out.length; i++) if (out[i - 1]! < 0 !== out[i]! < 0) crossings++;
    expect(crossings).toBeGreaterThanOrEqual(2 * hz * 0.5 - 2);
    expect(crossings).toBeLessThanOrEqual(2 * hz * 0.5 + 2);
    const peak = Math.max(...out);
    expect(peak).toBeGreaterThan(0.45 * 0x7fff);
    expect(peak).toBeLessThanOrEqual(0.5 * 0x7fff);
    // Adjacent samples of a 440 Hz tone at 16 kHz never jump by more than one step of the sine.
    const maxStep = Math.ceil(0.5 * 0x7fff * 2 * Math.PI * (hz / 16_000)) + 8;
    for (let i = 1; i < out.length; i++) expect(Math.abs(out[i]! - out[i - 1]!)).toBeLessThanOrEqual(maxStep);
  });

  it("clamps to the signed 16-bit range", () => {
    const { processor } = load(16_000, 4);
    feed(processor, 16_000, 4, (i) => [2, -2, 1, -1][i]!);
    expect([...samples(processor)]).toEqual([0x7fff, -0x8000, 0x7fff, -0x8000]);
  });

  it("passes 16 kHz input through one sample for one sample", () => {
    const { processor } = load(16_000, 3);
    feed(processor, 16_000, 3, (i) => [0, 0.5, -0.5][i]!);
    expect([...samples(processor)]).toEqual([0, Math.round(0.5 * 0x7fff), Math.round(-0.5 * 0x8000)]);
  });

  it("keeps running when the input has no channel yet", () => {
    const { processor } = load(48_000);
    expect(processor.process([])).toBe(true);
    expect(processor.process([[]])).toBe(true);
    expect(processor.port.messages).toHaveLength(0);
  });
});
