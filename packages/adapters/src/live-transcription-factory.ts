import type { LiveTranscriptionProvider } from "@mycellios/adapter-kit";
import { GeminiLiveTranscriptionProvider, type GeminiLiveTranscriptionOptions } from "./gemini-live-transcription.js";

export const LIVE_TRANSCRIPTION_CATALOG = [{ id: "gemini", name: "Google Gemini" }] as const;

/** Provider ids kept in the voice credential table that never speak (listed and set apart from voices). */
export const LIVE_TRANSCRIPTION_PROVIDER_IDS: readonly string[] = LIVE_TRANSCRIPTION_CATALOG.map((entry) => entry.id);

export type LiveTranscriptionProviderId = (typeof LIVE_TRANSCRIPTION_CATALOG)[number]["id"];

export function isLiveTranscriptionProviderId(value: string): value is LiveTranscriptionProviderId {
  return LIVE_TRANSCRIPTION_CATALOG.some((entry) => entry.id === value);
}

export function createLiveTranscriptionProvider(
  id: LiveTranscriptionProviderId,
  options: GeminiLiveTranscriptionOptions = {},
): LiveTranscriptionProvider {
  switch (id) {
    case "gemini":
      return new GeminiLiveTranscriptionProvider(options);
    default:
      throw new Error("Unknown live transcription provider.");
  }
}
