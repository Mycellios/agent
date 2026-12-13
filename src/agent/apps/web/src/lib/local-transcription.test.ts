import { describe, expect, it } from "vitest";
import {
  cleanSamples,
  holdsNoSpeech,
  isTechnicalTranscriptionError,
  joinPieces,
  LOCAL_PIECE_SECONDS,
  transcriptionPieces,
} from "./local-transcription";

const RATE = 16_000;
const speech = (seconds: number, quietAt?: number) => {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index++) samples[index] = 0.3 * Math.sin(index / 7);
  if (quietAt !== undefined) samples.fill(0, Math.round(quietAt * RATE), Math.round((quietAt + 0.3) * RATE));
  return samples;
};

describe("local transcription audio", () => {
  it("treats taps and silence as no speech", () => {
    expect(holdsNoSpeech(new Float32Array(0))).toBe(true);
    expect(holdsNoSpeech(speech(0.1))).toBe(true);
    expect(holdsNoSpeech(new Float32Array(RATE * 3))).toBe(true);
    expect(holdsNoSpeech(speech(2))).toBe(false);
  });

  it("keeps a short recording whole", () => {
    const pieces = transcriptionPieces(speech(10));
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.length).toBe(10 * RATE);
  });

  it("splits a long recording below the limit, at a pause near it", () => {
    const samples = speech(70, 26);
    const pieces = transcriptionPieces(samples);
    expect(pieces.length).toBe(3);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(LOCAL_PIECE_SECONDS * RATE);
    expect(pieces[0]!.length / RATE).toBeGreaterThan(26);
    expect(pieces[0]!.length / RATE).toBeLessThan(26.35);
    expect(pieces.reduce((sum, piece) => sum + piece.length, 0)).toBe(samples.length);
  });

  it("drops silent pieces and cleans invalid values", () => {
    const samples = new Float32Array(RATE * 60);
    samples.set(speech(5), 0);
    expect(transcriptionPieces(samples)).toHaveLength(1);
    expect([...cleanSamples(new Float32Array([Number.NaN, Infinity, 2, -0.5]))]).toEqual([0, 0, 1, -0.5]);
  });

  it("joins pieces and recognizes technical failures", () => {
    expect(joinPieces([" hola ", "", "qué tal"])).toBe("hola qué tal");
    expect(isTechnicalTranscriptionError("Error invoking remote method 'desktop.localVoice.transcribe': Error: Invalid audio")).toBe(true);
    expect(isTechnicalTranscriptionError("Configure a transcription provider in Voice settings.")).toBe(false);
  });
});
