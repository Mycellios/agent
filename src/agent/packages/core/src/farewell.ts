/** Lead-ins and tails that may wrap a closing phrase without changing what it means. */
const FILLER = [
  "thank you",
  "for today",
  "for now",
  "alright",
  "perfect",
  "thanks",
  "great",
  "okay",
  "cool",
  "bye",
  "ok",
];

const CLOSING = [
  "that'll be all",
  "that will be all",
  "that's all for now",
  "that's everything",
  "that's all",
  "that's it",
  "talk to you later",
  "catch you later",
  "talk later",
  "goodbye",
  "good bye",
  "see you",
  "see ya",
  "end the call",
  "end call",
  "hang up",
  "i'm done",
  "we're done",
  "nothing else",
  "bye",
];

const SPANISH_FILLER = "muchas gracias|gracias|por favor|vale|ok|perfecto|por hoy";
const SPANISH_CLOSING = [
  "adios",
  "hasta luego",
  "nos vemos",
  "cuelga",
  "cuelga la llamada",
  "termina la llamada",
  "finaliza la llamada",
  "eso es todo",
  "nada mas",
].join("|");
const SPANISH_FAREWELL = new RegExp(
  `^(?:(?:${SPANISH_FILLER}) )*(?:${SPANISH_CLOSING})(?: (?:${SPANISH_FILLER}|${SPANISH_CLOSING}))*$`,
);

const filler = FILLER.join("|");
// Whole-utterance only: a closing phrase alone, give or take filler on either side.
const FAREWELL = new RegExp(`^(?:(?:${filler}) )*(?:${CLOSING.join("|")})(?: (?:${filler}))*$`);
const MAX_WORDS = 8;

/** True when the whole utterance is the caller saying goodbye, not a sentence mentioning one. */
export function isFarewell(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9'\s]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length <= MAX_WORDS && FAREWELL.test(words.join(" "))) return true;
  // Keep questions and compound instructions open. Accept accents omitted by dictation.
  if (/[¿?]/.test(text)) return false;
  const spanish = text
    .toLowerCase()
    .normalize("NFC")
    .replace(/á/g, "a")
    .replace(/ó/g, "o")
    .replace(/[¡!,.…]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return spanish.split(" ").length <= MAX_WORDS && SPANISH_FAREWELL.test(spanish);
}
