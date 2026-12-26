import { spokenMemory } from "./echo.js";

/** Lower echo match while audio plays: most of what the mic hears is the speaker. */
const PLAYBACK_ECHO_RATIO = 0.4;
/** The only one-word turns worth cutting a reply short for. */
const SPANISH_INTERRUPT_WORDS = new Set([
  "espera", "alto", "pausa", "detente", "cuelga", "adiós", "adios",
]);
const INTERRUPT_WORDS = new Set(["stop", "wait", "hold on", "pause", "no"]);

/**
 * How long an interim phrase must stand before it cuts playback.
 * The final transcript arrives later, after the reply has already finished.
 */
export const INTERIM_BARGE_IN_MS = 300;

/** A sentence, or one interruption word, that is not the reply leaking back into the mic. */
export function isCallBargeIn(text: string): boolean {
  if (spokenMemory.isEcho(text, PLAYBACK_ECHO_RATIO)) return false;
  const cleaned = cleanWords(text);
  if (cleaned.includes(" ") || INTERRUPT_WORDS.has(cleaned)) return true;
  // "Para" is also an approval denial. Leave it out of new interruptions.
  // Ignore questions and words spoken by the active or a recent reply.
  return SPANISH_INTERRUPT_WORDS.has(cleaned)
    && !/[¿?]/.test(text)
    && !spokenMemory.hasPlaybackWord(cleaned);
}

/** An interim is revised word by word, so one stray word never cuts playback. */
export function isInterimCallBargeIn(text: string): boolean {
  return cleanWords(text).includes(" ") && !spokenMemory.isEcho(text, PLAYBACK_ECHO_RATIO);
}

function cleanWords(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}
