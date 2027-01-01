import { closedTask } from "./follow-up-policy.js";

// Deterministic paraphrases for a teammate's verified result. Every word of both
// messages must be accounted for: the action comes from this closed list and the
// object must be the same. Anything else leaves the plan open. No model call.
// Columns: infinitives | Spanish first person | English past | Spanish participle stems.
const actions = [
  [
    "enviar|mandar|remitir|send|email|mail",
    "envié|enviamos|mandé|mandamos|remití|remitimos",
    "sent|emailed|mailed",
    "enviad|mandad|remitid",
  ],
  [
    "entregar|presentar|submit|deliver|hand in",
    "entregué|entregamos|presenté|presentamos",
    "submitted|delivered|handed in",
    "entregad|presentad",
  ],
  ["pagar|abonar|pay|settle", "pagué|pagamos|aboné|abonamos", "paid|settled", "pagad|abonad"],
  ["reservar|reserve|book", "reservé|reservamos", "reserved|booked", "reservad"],
  [
    "terminar|finalizar|completar|acabar|finish|complete",
    "terminé|terminamos|finalicé|finalizamos|completé|completamos|acabé|acabamos",
    "finished|completed",
    "terminad|finalizad|completad|acabad",
  ],
  ["publicar|publish|post", "publiqué|publicamos", "published|posted", "publicad"],
  ["revisar|review", "revisé|revisamos", "reviewed", "revisad"],
  ["preparar|prepare", "preparé|preparamos", "prepared", "preparad"],
  ["actualizar|update", "actualicé|actualizamos", "updated", "actualizad"],
  ["arreglar|corregir|fix", "arreglé|arreglamos|corregí|corregimos", "fixed", "arreglad|corregid"],
  ["firmar|sign", "firmé|firmamos", "signed", "firmad"],
  ["subir|upload", "subí|subimos", "uploaded", "subid"],
  ["confirmar|confirm", "confirmé|confirmamos", "confirmed", "confirmad"],
  ["comprar|buy|purchase", "compré|compramos", "bought|purchased", "comprad"],
  ["agendar|schedule", "agendé|agendamos", "scheduled", "agendad"],
  ["llamar|call|phone", "llamé|llamamos", "called|phoned", "llamad"],
  [
    "responder|contestar|reply to|respond to|answer",
    "respondí|respondimos|contesté|contestamos",
    "replied to|responded to|answered",
    "respondid|contestad",
  ],
].map(([infinitive, first, en, stems]) => {
  const es = `(?:${stems})(?:o|a|os|as)`;
  return {
    infinitive: infinitive!,
    es,
    en: `(?:${en})`,
    past: `(?:${first}|${en}|${es})`,
    // Their object is a person, who may be the one acting: "the client called".
    person: /^(?:llamar|responder)/.test(infinitive!),
  };
});
const word = (source: string) => new RegExp(`(?<![\\p{L}\\d])(?:${source})(?![\\p{L}\\d])`, "u");

// Negation, condition, doubt, future, partial work, failure and cancellation.
const unsafe = word(
  "no|not|never|nunca|sin|without|\\p{L}+n['’]t|if|si|unless|maybe|might|quizás?|tal vez|creo|think|" +
    "pero|but|except|excepto|salvo|aún|todavía|yet|casi|almost|partially|partly|en parte|a medias|" +
    "will|would|should|shall|going to|about to|voy a|vamos a|va a|pendiente de|pending|" +
    "(?<! esta )mañana|tomorrow|fail(?:ed|ing)?|falló|fallado|unable|cancel\\p{L}*|anul\\p{L}*",
);
const filler = new RegExp(
  word("ya|already|just|successfully|finally|correctamente|finalmente|por fin|con éxito").source,
  "gu",
);

function normalize(text: string) {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.! ]+$/, "");
}
function object(text: string) {
  return text
    .replace(/(?<![\p{L}\d])(?:a|al|an|the|un|una|el|la|los|las)(?![\p{L}\d])/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A bare frame has no auxiliary ("invoice paid"). "Ana paid" looks the same, so it
// only counts for a plan whose object carries an article.
type Frame = { action: number; object: string; bare?: boolean };

function plan(text: string) {
  const value = normalize(text)
    .replace(
      /^(?:(?:tengo que|debo|necesito|me toca|voy a|hay que|i (?:must|need to|have to|will))\s+)/,
      "",
    )
    .replace(
      /\s+(?:(?:el|on|by|para(?: el)?)\s+)?(?:\d{4}-\d\d-\d\d|hoy|mañana|today|tomorrow|lunes|martes|miércoles|jueves|viernes|sábado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=$| a las? | at )/u,
      "",
    )
    .replace(/\s+(?:a las?|at)\s+\d{1,2}(?::\d\d)?(?:\s*[ap]m)?$/, "");
  for (const [action, { infinitive }] of actions.entries()) {
    const match = value.match(new RegExp(`^(?:${infinitive}) (.+)$`, "u"));
    if (match && !unsafe.test(match[1]!)) {
      const article =
        /^(?:(?:a|to) )?(?:al|the|an?|un|una|el|la|los|las) /u.test(match[1]!) &&
        !/^a (?!la |los |las )/u.test(match[1]!);
      return { action, object: object(match[1]!), article };
    }
  }
}

const esCopula = "(?:(?:ha|han) (?:sido|quedado)|fue|fueron|quedó|quedaron|está|están)";
const enCopula = "(?:(?:has|have) been|was|were|is|are|got)";

function reports(value: string): Frame[] {
  const text = value
    .replace(
      /^(?:done|finished|completed|hecho|listo|terminado|ok|vale|confirmed|confirmado)\s*[:.,!—–-]\s*/u,
      "",
    )
    .replace(filler, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ (?:hoy|today|esta mañana|this morning|ahora mismo|now)$/u, "");
  // One statement only: a second sentence or clause could qualify the first.
  if (/[.!;:,] |[—–]| - /u.test(text)) return [];
  return actions.flatMap(({ past, es, en, person }, action) =>
    [
      // "I've sent the proposal", "quedó enviada la propuesta"
      { pattern: `^(?:(?:i|we)(?:['’]ve| have)? |(?:he|hemos) |${esCopula} )?${past} (.+)$` },
      // "la propuesta la envié", "la factura la he pagado"
      { pattern: `^(.+?) (?:la|lo|las|los) (?:(?:he|hemos) )?${past}$` },
      // "the proposal has been sent", "propuesta enviada", "invoice paid"
      ...(person
        ? []
        : [
            { pattern: `^(.+?) (?:${esCopula}|${enCopula}) (?:${es}|${en})$` },
            { pattern: `^(.+?) ${es}$` },
            { pattern: `^(.+?) ${en}$`, bare: true },
          ]),
    ].flatMap(({ pattern, bare }: { pattern: string; bare?: boolean }) => {
      const match = text.match(new RegExp(pattern, "u"));
      if (bare && / (?:emailed|mailed)$/u.test(text)) return [];
      const found = match && object(match[1]!);
      return found ? [{ action, object: found, bare }] : [];
    }),
  );
}

/** "exact" supports closing that plan. "near" is the same action on a narrower or
 * broader object, so the report is ambiguous and must not close anything. */
export function deliveredCompletion(report: string) {
  const value = normalize(report);
  if (report.length > 240 || /[?¿\n]|\[secret/iu.test(report) || unsafe.test(value)) return;
  const literal = closedTask(report);
  const frames = reports(value);
  if (!literal && !frames.length) return;
  return (source: string): "exact" | "near" | undefined => {
    if (literal?.(source)) return "exact";
    const wanted = plan(source);
    if (!wanted) return;
    const same = frames.filter(
      (frame) => frame.action === wanted.action && (!frame.bare || wanted.article),
    );
    if (same.some((frame) => frame.object === wanted.object)) return "exact";
    if (
      same.some(
        (frame) =>
          (frame.object + " ").startsWith(wanted.object + " ") ||
          (wanted.object + " ").startsWith(frame.object + " "),
      )
    )
      return "near";
  };
}
