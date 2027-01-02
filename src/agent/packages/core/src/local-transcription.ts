/** Sample rate the local speech model expects. */
export const LOCAL_TRANSCRIPTION_RATE = 16_000;
/** Desktop refuses more than 60 s per call; pieces stay well below it. */
export const LOCAL_PIECE_SECONDS = 28;
/** A cut looks for the quietest moment within this many seconds before the piece limit. */
const CUT_SEARCH_SECONDS = 4;
const FRAME_SECONDS = 0.02;
/** Shorter recordings hold no words: a tap on the microphone, not speech. */
const MIN_SPEECH_SECONDS = 0.3;
/** Below this loudness a whole recording is room noise; speech models invent text from it. */
const SILENT_RMS = 0.004;

/** Replaces values a decoder may leave (NaN, Infinity) and clips the rest to the valid range. */
export function cleanSamples(samples: Float32Array): Float32Array {
  const clean = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    const value = samples[index]!;
    clean[index] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  }
  return clean;
}

/** Whether a recording is too short or too quiet to hold any words. */
export function holdsNoSpeech(samples: Float32Array, rate = LOCAL_TRANSCRIPTION_RATE): boolean {
  if (samples.length < rate * MIN_SPEECH_SECONDS) return true;
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.sqrt(sum / samples.length) < SILENT_RMS;
}

/**
 * Splits a recording into pieces the local model accepts, cutting each at the quietest moment
 * near its limit so a word is rarely cut in two. Pieces that hold no speech are dropped.
 */
export function transcriptionPieces(
  samples: Float32Array,
  rate = LOCAL_TRANSCRIPTION_RATE,
): Float32Array[] {
  const limit = Math.floor(rate * LOCAL_PIECE_SECONDS);
  const frame = Math.max(1, Math.floor(rate * FRAME_SECONDS));
  const pieces: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > limit) {
    const searchFrom = start + limit - Math.floor(rate * CUT_SEARCH_SECONDS);
    let cut = start + limit;
    let quietest = Infinity;
    for (let at = searchFrom; at + frame <= start + limit; at += frame) {
      let energy = 0;
      for (let index = at; index < at + frame; index++) energy += samples[index]! * samples[index]!;
      if (energy < quietest) {
        quietest = energy;
        cut = at + Math.floor(frame / 2);
      }
    }
    pieces.push(samples.subarray(start, cut));
    start = cut;
  }
  pieces.push(samples.subarray(start));
  return pieces.filter((piece) => !holdsNoSpeech(piece, rate));
}

/** Joins transcribed pieces into one text, without doubled spaces. */
export function joinPieces(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" ");
}
