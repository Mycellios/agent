import { cleanSamples, LOCAL_TRANSCRIPTION_RATE } from "@mycellios/core/local-transcription";

export {
  cleanSamples,
  holdsNoSpeech,
  joinPieces,
  LOCAL_PIECE_SECONDS,
  LOCAL_TRANSCRIPTION_RATE,
  transcriptionPieces,
} from "@mycellios/core/local-transcription";

/** Shown for any transcription failure whose own reason means nothing to a person. */
export const TRANSCRIPTION_FAILED = "Could not turn that recording into text. Record again.";

/** Decodes a recorded blob into clean mono samples at the local model's rate. */
export async function localTranscriptionSamples(blob: Blob): Promise<Float32Array> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const length = Math.ceil(decoded.duration * LOCAL_TRANSCRIPTION_RATE);
    if (!length) return new Float32Array(0);
    const offline = new OfflineAudioContext(1, length, LOCAL_TRANSCRIPTION_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return cleanSamples((await offline.startRendering()).getChannelData(0));
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Messages from the native voice process or its IPC wrapper, which a person cannot act on. */
export function isTechnicalTranscriptionError(message: string): boolean {
  return /Error invoking remote method|Invalid (native )?audio|Local voice|Voice (stopped|timed out|process)|native failure|decodeAudioData|EncodingError|Unable to decode/i
    .test(message);
}
