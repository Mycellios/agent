/**
 * Owner-facing lines a Mico's turn falls back to when the model writes nothing at a point where
 * the person must hear from it: after handing work to other Micos, and when that work comes
 * back. They state only facts the host already has (who got the work, how each part ended),
 * never a result the model did not report.
 */

const SPANISH_MARKS = /[ñ¿¡áéíóú]/iu;
const SPANISH_WORDS =
  /\b(?:el|la|los|las|que|de|del|por|para|con|una?|es|est[aá]|haz|hazlo|todo|todos|pendiente|pendientes|resuelve|puedes|mira|revisa|tengo|necesito|quiero|ahora|cuando|esto|eso)\b/giu;

/** Whether the person's own request reads as Spanish; anything else gets English. */
export function requestReadsSpanish(text: string): boolean {
  const sample = text.slice(0, 2_000);
  if (SPANISH_MARKS.test(sample)) return true;
  return (sample.match(SPANISH_WORDS)?.length ?? 0) >= 2;
}

function listNames(names: readonly string[], spanish: boolean): string {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (unique.length === 0) return spanish ? "otro Mico" : "another Mico";
  if (unique.length === 1) return unique[0]!;
  const last = unique.at(-1)!;
  return `${unique.slice(0, -1).join(", ")} ${spanish ? "y" : "and"} ${last}`;
}

/** The one line a turn that handed work to other Micos ends with when the model wrote none. */
export function delegationAcknowledgement(names: readonly string[], spanish: boolean): string {
  const who = listNames(names, spanish);
  return spanish
    ? `He encargado esto a ${who}. Te aviso cuando termine${names.length > 1 ? "n" : ""}.`
    : `I've handed this to ${who}. I'll report back when ${names.length > 1 ? "they finish" : "it's done"}.`;
}

export type DelegatedPartOutcome = {
  name: string;
  state: string | null;
};

const REPORT_LINE_LIMIT = 8;

function rank(part: DelegatedPartOutcome): number {
  if (part.state === "failed") return 0;
  if (part.state === "cancelled" || part.state === "paused") return 1;
  if (part.state === "completed") return 3;
  return 2;
}

/**
 * The closing report of a request whose delegated work has all come back, when the model wrote
 * none: failures first, then stopped parts, then finished ones. The cards hold the details.
 */
export function delegatedWorkFallbackReport(parts: readonly DelegatedPartOutcome[], spanish: boolean): string {
  const ordered = [...parts].sort((left, right) => rank(left) - rank(right)).slice(0, REPORT_LINE_LIMIT);
  if (!ordered.length) {
    return spanish
      ? "No pude recuperar los resultados del encargo."
      : "I couldn't retrieve the results of the assignment.";
  }
  const lines = ordered.map((part) => {
    const state = part.state === "failed"
      ? spanish ? "no pudo completar su parte" : "couldn't finish their part"
      : part.state === "cancelled" || part.state === "paused"
        ? spanish ? "se detuvo sin terminar" : "stopped before finishing"
        : part.state === "completed"
          ? spanish ? "entregó su parte" : "sent back their part"
          : spanish ? "sigue sin resultado" : "has no result yet";
    return `- ${part.name}: ${state}.`;
  });
  const heading = spanish
    ? "No pude revisar el resultado completo. Puedes ver las respuestas en las tarjetas de cada encargo."
    : "I couldn't review the full result. You can see the replies in the cards for each assignment.";
  return [heading, "", ...lines].join("\n");
}
