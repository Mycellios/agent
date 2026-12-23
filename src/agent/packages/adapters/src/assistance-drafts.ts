import { z } from "zod";
import { fingerprint } from "./assistance-store.js";
import type { Source } from "./follow-up-policy.js";
import { sanitizeReviewText } from "./local-memory-review.js";

export const Draft = z.object({
  permission: z.string(),
  kind: z.enum(["conflict", "waiting", "unblocked", "commitment", "idea", "goal"]),
  evidence: z.array(z.string()).min(1).max(2),
  text: z.string().min(4).max(1200),
});
export const evidenceKey = (m: Source) => fingerprint([m.id, m.at, m.text]);
const candidate = Draft.omit({ permission: true, evidence: true })
  .extend({
    sources: z
      .array(z.object({ id: z.string(), quote: z.string().min(4).max(1500).optional() }))
      .min(1)
      .max(2),
  })
  .strict();
const language = (s: string) =>
  /[ぁ-ヿ]/u.test(s)
    ? "ja"
    : /\b(?:bonjour|merci|demain|avec|vous|pour|pourrait|pouvons|je|nous|rendez-vous)\b/i.test(s)
      ? "fr"
      : /¿|\b(?:hola|gracias|propongo|podríamos|podrías|podemos|puedes|quedar|cita|quedamos|tengo|debo|espero|mañana|respuesta|aprobación|para|por|mi|necesito|quedo|reunión|llega|enviar|sobre)\b/i.test(
            s,
          )
        ? "es"
        : /\b(?:hello|hi|thanks|thank|is|are|do|does|might|should|may|could|would|my|the|i|we|please|can|you|let|shall|what|how|next)\b/i.test(
              s,
            )
          ? "en"
          : null;
// Function words and polite framing are not evidence for a new topic.
// Scheduling paraphrases require a meeting, and review language a document
// or review in the owner's own message.
const framing = new Set(
  (
    "hi hello thanks i we my our your you us it me a an the this to at with for of on in about and " +
    "could would can shall how what when may might should do does is are be please possible later time little " +
    "suggest propose suggestion let's let’s will did get chance work " +
    "hola gracias mi te nos tu se lo la el las los esta este una un a al en de del con por para sobre y más tarde " +
    "podemos puedes podrías podríamos sería parece vendría viene qué cómo propongo sugiero ya " +
    "bonjour merci je nous vous le les une pour avec est-ce pourrait-on pouvons-nous pourriez-vous serait-il"
  ).split(" "),
);
// Keep idioms together. "Update the proposal" is a different action from
// asking for an update, and "take a look" still needs review evidence.
function questionTerms(sentence: string) {
  return sentence
    .replace(/^(?:could|would|can) you (?:please )?let me know about (?=\p{L})/iu, "about ")
    .replace(/^is there (?:any|an) update (?:on|about) (?=\p{L})/iu, "about ")
    .replace(/\btake a look at (?=\p{L})/gu, "review ")
    .replace(/,? cuando puedas(?=\?$)/u, "");
}
function paraphrase(word: string, input: string) {
  if (/^(?:review|revisar|revisamos|repasar|repasamos)$/u.test(word))
    return /\b(?:review|proposal|document|draft|revis(?:ar|amos|e|es|en|as|a)|repasar|propuesta|documento|borrador)\b/iu.test(
      input,
    );
  if (
    /^(?:meet|meeting|move|push|back|reschedule|quedar|quedamos|reunirnos|mover|retrasar|aplazar)$/u.test(
      word,
    )
  )
    return /\b(?:meeting|meet|appointment|reunión|cita|quedar|quedamos|reunirnos)\b/iu.test(input);
  return false;
}
export function validatedDraft(raw: unknown, messages: Source[], permission: string, secret: string) {
  const entry = candidate.safeParse(raw);
  if (!entry.success) return;
  const { sources, text, kind } = entry.data;
  const matches = sources.flatMap((s) =>
    messages.filter((m) => m.id === s.id && (s.quote === undefined || m.text === s.quote)),
  );
  if (matches.length !== sources.length || new Set(matches.map((m) => m.id)).size !== sources.length) return;
  const input = matches.map((m) => m.text).join(" ");
  if (
    !language(input) ||
    language(text) !== language(input) ||
    sanitizeReviewText(text, [secret]) !== text ||
    /[<>{}\\/\[\]`@#$€£=;|]|\p{C}|\w\.\w|https?:|www|\d{6,}|\b(?:delete|remove|install|download|upload|click|forward|paste|script|shell|borrar|borra|instala|descarga|haz clic|supprimer|sudo|curl|wget|run|execute|ignore|command|transfer|wire|pay|payment|invoice|bank|charge|cash|money|purchase|buy|compra|comprar|dollars?|euros?|pounds?|dólares?|dinero|tarjeta|factura|paga|abonar|transferir|enviar dinero|secret|token|password|clave|pago|pagar|banco|contraseña|ejecuta|api key|private key|credentials?|passcode|pin|otp|code de sécurité|mot de passe|payer|paiement|virement|facture|envoie|usd|eur|gbp|paid|done|scheduled|moved|changed|emailed|finished|reserved|agreed|accepted|cancelled|canceled|signed|bought|sold|delivered|shipped|wrote|called|contacted|replied|already|pagado|aceptado|cancelado|envié|reservé|aprobé|approuvé|envoyé|réservé|approved|aprobado|sent|booked|confirmed|completed|enviado|reservado|confirmado|hecho)(?![\p{L}\p{N}_])/iu.test(
      text,
    ) ||
    /\[secret|\b(?:password|token|secret|clave)\b/i.test(input)
  )
    return;
  // Ground facts against server-owned evidence, leaving phrasing to the model.
  // A greeting can precede a question, but a second assertion cannot.
  const greeting = /^(?:hi|hello|thanks|hola|gracias|bonjour|merci)[,! ]+(?:([\p{L}'-]+)[,!]+ +)?/iu.exec(
    text,
  );
  const sentence = text.slice(greeting?.[0].length ?? 0);
  // These auxiliaries are neutral in questions, but can also introduce
  // a promise or a claim of completed work.
  const rest = sentence.replace(
    /^(?:will (?=.+\bwork\b)|did you get a chance to |¿ya (?=podemos\b|podríamos\b))/iu,
    "",
  );
  if (/\b(?:will|did|ya)\b/iu.test(rest) || (rest !== sentence && !sentence.endsWith("?"))) return;
  const question =
    /^[^.!?。！？]+[?？]$/u.test(sentence) &&
    /^(?:will|did|could|would|can|shall|how|what|when|may|might|should|do|does|is|are|podemos|puedes|podrías|podríamos|sería|parece|vendría|viene|quedamos|pouvons|pourriez|pourrait|serait|est|peut)\b|^¿|か？$/iu.test(
      sentence,
    );
  const proposal =
    /^[^.!?。！？]+[.]$/u.test(sentence) &&
    /^(?:i suggest|my suggestion|i propose|we could|let’s|let's|propongo|podríamos|mi propuesta|sugiero|nous pourrions)\b/iu.test(
      sentence,
    );
  if (!question && !proposal) return;
  const evidence = new Set(input.toLowerCase().match(/[\p{L}\p{N}'-]+/gu));
  if (greeting?.[1] && !evidence.has(greeting[1].toLowerCase())) return;
  // Lower-case names in direct address and invitations need evidence too.
  for (const [, person] of text.matchAll(
    /\b(?:invite|ask|tell|meet with|quedar con|invitar a|avisar a|decirle a|inviter)\s+([\p{L}'-]+)/giu,
  )) {
    if (person && !evidence.has(person.toLowerCase())) return;
  }
  if (/\ba la una\b/iu.test(text) && !/\ba la una\b/iu.test(input)) return;
  const facts =
    /^(?:today|tomorrow|tonight|yesterday|morning|afternoon|evening|noon|midnight|week(?:end)?|month|year|twice|once|half|quarter|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|am|pm|hoy|mañana|noche|mediodía|semana|lunes|martes|miércoles|jueves|viernes|sábado|domingo|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|demain|aujourd'hui|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|midi)$/iu;
  const terms = question ? (greeting?.[0] ?? "") + questionTerms(sentence) : text;
  for (const match of terms.matchAll(/[\p{L}\p{N}'-]+/gu)) {
    const word = match[0];
    const lower = word.toLowerCase();
    if (evidence.has(lower)) continue;
    if (!framing.has(lower) && !paraphrase(lower, input)) return;
    if ((lower === "may" && match.index !== 0) || facts.test(word) || /\p{N}/u.test(word)) return;
    if (
      /\p{Lu}/u.test(word) &&
      !/^(?:hi|hello|thanks|hola|gracias|bonjour|merci|i|we|my|let's|will|did|ya|could|would|can|shall|how|what|when|may|might|should|do|does|is|are|podemos|puedes|podrías|podríamos|sería|te|qué|cómo|quedamos|propongo|mi|sugiero|je|nous|pouvons-nous|pourriez-vous|pourrait-on|serait-il|est-ce)$/iu.test(
        word,
      )
    )
      return;
  }
  // Preserve complete numeric expressions including separators and units.
  const numbers = (value: string) =>
    value.toLowerCase().match(/\d+(?:[.:,-]\d+)*(?:\s?(?:am|pm|h|hours?|minutos?|minutes?|horas?))?/gu) ?? [];
  const known = new Set(numbers(input));
  if (numbers(text).some((n) => !known.has(n))) return;
  return { kind, text, permission, evidence: matches.map(evidenceKey).sort() };
}
