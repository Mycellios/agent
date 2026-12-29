import type { MessageBlock } from "@mycellios/contracts";

/**
 * Owner-facing lines a Mico's turn falls back to when the model writes nothing at a point where
 * the person must hear from it: after handing work to other Micos, and when that work comes
 * back. They state only facts the host already has (who got the work, how each part ended),
 * never a result the model did not report.
 */

const SPANISH_PUNCTUATION = /[¿¡]/u;
// The panel's own Spanish suggestions are imperatives, often without a question mark.
const SPANISH_PANEL_REQUEST =
  /^\s*(?:(?:crea|genera|actualiza) (?:un|el) (?:panel|informe)|actualiza el elemento .+? del panel|usa la herramienta dashboard)\b/iu;
const SPANISH_CUE = /\b(?:dime|dame|puedes|podr[ií]as|puedo|necesito|tengo|quiero|haz(?:lo)?|resuelve|encarga|comprueba|ay[uú]dame|env[ií]ame|cu[aá]ndo|cu[aá]l|quieres|borrador|fecha|el plan|espa[nñ]ol|pendientes?)\b/iu;
const SPANISH_WORDS =
  /\b(?:el|la|los|las|que|de|del|por|para|con|una?|es|est[aá]|haz|hazlo|todo|todos|pendiente|pendientes|resuelve|puedes|mira|revisa|tengo|necesito|quiero|ahora|cuando|esto|eso)\b/giu;

/** Whether the person's own request reads as Spanish; anything else gets English. */
export function requestReadsSpanish(text: string): boolean {
  const sample = text.slice(0, 2_000);
  if (SPANISH_PUNCTUATION.test(sample) || SPANISH_PANEL_REQUEST.test(sample)) return true;
  return SPANISH_CUE.test(sample) && new Set(sample.toLowerCase().match(SPANISH_WORDS)).size >= 2;
}

type RequestMessage = {
  id: string;
  role: string;
  runId?: string | null;
  replyToMessageId?: string | null;
  blocks: readonly MessageBlock[];
};

export function personMessageText(message: RequestMessage | undefined): string {
  if (message?.role !== "user" || message.blocks.some(block => block.kind === "bot_message_received")) return "";
  return message.blocks.flatMap(block => block.kind === "text" ? [block.text] : []).join("\n");
}

/** Resolve a teammate reply to the person's request in the current, oldest-first scoped history. */
export function peerReplyRequestText(messages: readonly RequestMessage[], sourceId: string | null): string {
  const reply = messages.find(message => message.id === sourceId);
  const requestIndex = messages.findIndex(message => message.id === reply?.replyToMessageId);
  if (requestIndex < 0) return "";
  const requestRunId = messages[requestIndex]?.runId;
  const preceding = messages.slice(0, requestIndex);
  const origin = requestRunId && preceding.findLast(message => message.runId === requestRunId && personMessageText(message));
  return personMessageText(origin || preceding.findLast(message => personMessageText(message)));
}

const SPANISH_CLOSURE = "no queda(?:n)? (?:nada|pasos?|tareas?|partes?) pendiente(?:s)?";
const ENGLISH_CLOSURE = "nothing (?:else )?(?:is |remains? )?(?:pending|left)(?: to do)?";
const CLOSURE_ONLY = new RegExp(
  `^(?:(?:[A-Z]+-\\d+|el encargo|la tarea) ya est[áa] complet[oa][.;] )?(?:${SPANISH_CLOSURE}|${ENGLISH_CLOSURE})[.!]?$`,
  "iu",
);
const RECAP_ONLY = /^(?:La|El|Los|Las) [^.!?\n]{1,110} ya se (?:comunicaron|indicaron|incluyeron) en la respuesta(?: [^.!?\n]{1,35})?[.]$/iu;
const TRAILING_CLOSURE = new RegExp(`^(.+[.!?]) (?:${SPANISH_CLOSURE}|${ENGLISH_CLOSURE})[.!]?$`, "isu");

const SPANISH_REPORT_LABELS = { Title: "Título", Date: "Fecha", Target: "Objetivo" } as const;
const REPORT_LABEL = /^( {0,3}(?:[-*+] )?(?:\*\*)?)(Title|Date|Target)((?::|\*\*:)[^\r\n]*)/gm;
const ENGLISH_REPLY_REQUEST = /\b(?:dame|dime|d[ií]melo|d[aá]melo|resp[oó]ndeme|cont[eé]stame|escr[ií]beme|cu[eé]ntame|entr[eé]game|devu[eé]lveme|pres[eé]ntame|respuesta final|resumen final)\b[^.!?;\n]{0,100}\ben ingl[eé]s\b|\b(?:answer|reply|respond) in english\b|(?:^|[.!?;\n]\s*)en ingl[eé]s(?:,? por favor)?[.!?\s]*$/iu;

function isPreformattedReportText(text: string): boolean {
  return /(?:```|~~~|^ {4}\S)/m.test(text);
}

/** Localize headings in Spanish prose and in the bare report format teammates sometimes return. */
export function localizeSpanishReportLabels(blocks: MessageBlock[], ownerRequest: string): MessageBlock[] {
  if (ENGLISH_REPLY_REQUEST.test(ownerRequest)) return blocks;
  const reply = blocks.flatMap(block =>
    block.kind === "text" && !isPreformattedReportText(block.text) ? [block.text] : [],
  ).join("\n");
  const prose = reply.replace(REPORT_LABEL, "").trim();
  const labels = new Set(Array.from(reply.matchAll(REPORT_LABEL), match => match[2]));
  const rowsOnly = !prose && labels.size === Object.keys(SPANISH_REPORT_LABELS).length;
  if (!rowsOnly && !requestReadsSpanish(prose)) return blocks;
  return blocks.map(block => {
    if (block.kind !== "text" || isPreformattedReportText(block.text)) return block;
    const text = block.text.replace(REPORT_LABEL, (
      _label, prefix: string, name: keyof typeof SPANISH_REPORT_LABELS, suffix: string,
    ) => `${prefix}${SPANISH_REPORT_LABELS[name]}${suffix}`);
    return text === block.text ? block : { ...block, text };
  });
}

/** Remove stand-alone completion chatter only when the closing reply already has an answer. */
export function compactDelegatedClosingReply(blocks: MessageBlock[]): MessageBlock[] {
  const trimmed = blocks.flatMap<MessageBlock>(block => {
    // A literal, preformatted deliverable may intentionally repeat its wording.
    if (block.kind !== "text" || isPreformattedReportText(block.text)) return [block];
    const paragraphs = block.text.split(/(\n\s*\n)/u);
    const remaining = paragraphs.flatMap((part, index) => {
      if (index % 2 === 1) return [part];
      const text = part.trim();
      if (CLOSURE_ONLY.test(text)) return [];
      const withoutClosure = text.match(TRAILING_CLOSURE)?.[1] ?? text;
      if (RECAP_ONLY.test(withoutClosure)) return [];
      return [withoutClosure === text ? part : withoutClosure];
    }).join("").replace(/\n\s*\n(?:\s*\n)+/gu, "\n\n").trim();
    return remaining ? [{ ...block, text: remaining }] : [];
  });
  return trimmed.some(block => block.kind === "text" && block.text.trim()) ? trimmed : blocks;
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
