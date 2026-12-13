import { createHash } from "node:crypto";
import type { ModelDeployment } from "./types.js";
import { z } from "zod";
export const KOKORO_MODEL = "mycellios-kokoro-es";
export const ZONOS_MODEL = "mycellios-zonos3-mini-es";
export const ZONOS_VOICE = "ef_ximena";
// SHA-256 of the colon-separated backbone, decoder, voice and encoder SHA-256 values.
export const ZONOS_WEIGHT_DIGEST = "sha256:d1a9fc596751e54029a660a84c6028bbb5291d29045ce2a93bdbbef8f01fa75c";
export const MANAGED_KOKORO_MODEL = "mycellios/managed/antseed/mycellios-kokoro-es";
export const KOKORO_ANTSEED_PRICE_CAP = "0.3";
export const KOKORO_MAX_CREDIT_MICROUNITS = 4000;
export const KOKORO_WEIGHT_DIGEST = "sha256:496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4";
export const SPEECH_VOICES = ["af_heart", "am_michael", "ef_dora", "em_alex", "em_santa"] as const;
const speechVoices = [...SPEECH_VOICES, ZONOS_VOICE] as const;
export function isSpeechModel(model: string) {
  return model === KOKORO_MODEL || model === ZONOS_MODEL;
}
export function speechDigestFor(model: string) {
  if (model === ZONOS_MODEL) return ZONOS_WEIGHT_DIGEST;
  if (model === KOKORO_MODEL) return KOKORO_WEIGHT_DIGEST;
  return undefined;
}
export const speechOptionsSchema = z.object({
  language: z.enum(["en", "es"]).optional(),
  voice: z.enum(speechVoices).optional(),
  speed: z.number().min(0.5).max(2).optional(),
}).strict();
export function resolveSpeechOptions(input: { model?: string | undefined; language?: string | undefined; voice?: string | undefined; speed?: number | undefined }) {
  const options = speechOptionsSchema.parse({ language: input.language, voice: input.voice, speed: input.speed });
  if (input.model === ZONOS_MODEL) {
    if ((options.language && options.language !== "es") || (options.voice && options.voice !== ZONOS_VOICE)
      || (options.speed !== undefined && options.speed !== 1)) throw new Error("zonos_speech_options_invalid");
    return { language: "es", voice: ZONOS_VOICE, speed: 1 } as const;
  }
  const language = options.language ?? "en";
  const voice = options.voice ?? (language === "en" ? "af_heart" : "ef_dora");
  if (voice === ZONOS_VOICE || !voice.startsWith(language === "en" ? "a" : "e")) throw new Error("speech_voice_language_mismatch");
  return { language, voice, speed: options.speed ?? 1 };
}
export const MAX_SPEECH_BYTES = 1_048_576;
export const MAX_SPEECH_RESPONSE_BYTES = 1_500_000;
export const speechEnvelopeSchema = z.object({
  schema: z.literal("mycellios-speech/1"),
  text: z.string().min(1).max(400),
  voice: z.enum(speechVoices),
  language: z.enum(["en", "es"]).optional(),
  speed: z.number().min(0.5).max(2).optional(),
  audio: z.object({
    format: z.literal("wav"),
    sample_rate: z.union([z.literal(24_000), z.literal(44_100)]),
    duration_seconds: z.number().positive().max(22),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    data: z.string().min(64).max(Math.ceil(MAX_SPEECH_BYTES / 3) * 4),
  }).strict(),
}).strict();
export const kokoroWorkerAdapterSchema = z.object({
  kind: z.literal("kokoro"),
  model: z.enum([KOKORO_MODEL, ZONOS_MODEL]),
  baseUrl: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
  }, "Kokoro requires a credential-free HTTP loopback origin with a trailing slash"),
}).strict();
export function isSpeechDeployment(deployment: Pick<ModelDeployment, "adapter" | "model" | "modelDigest"> | undefined): boolean {
  return deployment?.adapter === "kokoro" && isSpeechModel(deployment.model) && deployment.modelDigest === speechDigestFor(deployment.model);
}
export function isKokoroDeployment(deployment: Pick<ModelDeployment, "adapter" | "model" | "modelDigest"> | undefined): boolean {
  return deployment?.model === KOKORO_MODEL && isSpeechDeployment(deployment);
}
export function verifiedSpeechEnvelope(content: string, text: string, expected?: ReturnType<typeof resolveSpeechOptions>) {
  const envelope = speechEnvelopeSchema.parse(JSON.parse(content));
  if (envelope.text !== text) throw new Error("kokoro_response_text_mismatch");
  if (expected && (envelope.voice !== expected.voice || envelope.language !== expected.language || envelope.speed !== expected.speed)) {
    throw new Error("kokoro_response_options_mismatch");
  }
  const audio = Buffer.from(envelope.audio.data, "base64");
  const sampleRate = envelope.voice === ZONOS_VOICE ? 44_100 : 24_000;
  if (audio.length > MAX_SPEECH_BYTES || audio.length < 46 || audio.length % 2 !== 0
    || envelope.audio.sample_rate !== sampleRate
    || audio.toString("base64") !== envelope.audio.data
    || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 16) !== "WAVEfmt "
    || audio.readUInt32LE(4) !== audio.length - 8 || audio.readUInt32LE(16) !== 16
    || audio.readUInt16LE(20) !== 1 || audio.readUInt16LE(22) !== 1
    || audio.readUInt32LE(24) !== sampleRate || audio.readUInt16LE(34) !== 16
    || audio.toString("ascii", 36, 40) !== "data" || audio.readUInt32LE(40) !== audio.length - 44
    || Math.abs(envelope.audio.duration_seconds - (audio.length - 44) / (2 * sampleRate)) > 0.001
    || createHash("sha256").update(audio).digest("hex") !== envelope.audio.sha256) {
    throw new Error("kokoro_audio_integrity_failed");
  }
  return envelope;
}
