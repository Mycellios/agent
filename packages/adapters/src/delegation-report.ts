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
  error?: string;
  result?: string;
};

const REPORT_LINE_LIMIT = 8;
const EXCERPT_LIMIT = 240;

function excerpt(text: string | undefined): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_LIMIT ? `${flat.slice(0, EXCERPT_LIMIT - 1).trimEnd()}…` : flat;
}

function rank(part: DelegatedPartOutcome): number {
  if (part.state === "failed") return 0;
  if (part.state === "cancelled" || part.state === "paused") return 1;
  if (part.state === "completed") return 3;
  return 2;
}

/**
 * The closing report of a request whose delegated work has all come back, when the model wrote
 * none: failures first, then stopped parts, then finished ones, each with what the host knows.
 */
export function delegatedWorkFallbackReport(parts: readonly DelegatedPartOutcome[], spanish: boolean): string {
  const ordered = [...parts].sort((left, right) => rank(left) - rank(right)).slice(0, REPORT_LINE_LIMIT);
  const lines = ordered.map((part) => {
    const detail = excerpt(part.state === "failed" ? part.error || part.result : part.result);
    const state = part.state === "failed"
      ? spanish ? "falló" : "failed"
      : part.state === "cancelled" || part.state === "paused"
        ? spanish ? "se detuvo sin terminar" : "stopped before finishing"
        : part.state === "completed"
          ? spanish ? "terminó" : "finished"
          : spanish ? "sigue sin resultado" : "has no result yet";
    return `- ${part.name}: ${state}${detail ? ` — ${detail}` : ""}`;
  });
  const failed = ordered.some((part) => part.state !== "completed");
  const heading = spanish
    ? failed ? "El trabajo delegado ha vuelto, pero no todo salió bien:" : "El trabajo delegado ha terminado:"
    : failed ? "The delegated work is back, but not all of it went well:" : "The delegated work is finished:";
  const closing = spanish
    ? "No pude redactar un informe completo; abre cada tarjeta para ver los detalles."
    : "I could not write a full report; open each card for the details.";
  return [heading, ...(lines.length ? lines : [spanish ? "- Sin resultados registrados." : "- No results were recorded."]), closing].join("\n");
}
