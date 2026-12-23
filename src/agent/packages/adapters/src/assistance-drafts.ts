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
    /[<>{}\\/\[\]`@#$€£=;|]|\p{C}|\w\.\w|https?:|www|\d{6,}|\b(?:delete|remove|install|download|upload|click|forward|paste|script|shell|borrar|borra|instala|descarga|haz clic|supprimer|sudo|curl|wget|run|execute|ignore|command|transfer|wire|pay|payment|invoice|bank|charge|cash|money|purchase|buy|compra|comprar|dollars?|euros?|pounds?|dólares?|dinero|tarjeta|factura|paga|abonar|transferir|enviar dinero|secret|token|password|clave|pago|pagar|banco|contraseña|ejecuta|api key|private key|credentials?|passcode|pin|otp|code de sécurité|mot de passe|payer|paiement|virement|facture|envoie|usd|eur|gbp|paid|done|scheduled|moved|changed|emailed|finished|reserved|agreed|accepted|cancelled|canceled|signed|bought|sold|delivered|shipped|wrote|called|contacted|replied|already|did|will|ya|pagado|aceptado|cancelado|envié|reservé|aprobé|approuvé|envoyé|réservé|approved|aprobado|sent|booked|confirmed|completed|enviado|reservado|confirmado|hecho)(?![\p{L}\p{N}_])/iu.test(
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
  const question =
    /^[^.!?。！？]+[?？]$/u.test(sentence) &&
    /\b(?:could|would|can|shall|how|what|when|may|might|should|do|does|is|are|podemos|puedes|podrías|podríamos|sería|parece|vendría|viene|quedamos|pouvons|pourriez|pourrait|serait|est|peut)\b|^¿|か？$/iu.test(
      sentence,
    );
  const proposal =
    /^[^.!?。！？]+[.]$/u.test(sentence) &&
    /\b(?:suggest|suggestion|propose|we could|let’s|let's|propongo|podríamos|propuesta|sugiero|pourrions)\b/iu.test(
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
  for (const match of text.matchAll(/[\p{L}\p{N}'-]+/gu)) {
    const word = match[0];
    if (evidence.has(word.toLowerCase())) continue;
    if ((word.toLowerCase() === "may" && match.index !== 0) || facts.test(word) || /\p{N}/u.test(word))
      return;
    if (
      /\p{Lu}/u.test(word) &&
      !/^(?:hi|hello|thanks|hola|gracias|bonjour|merci|i|we|my|let's|could|would|can|shall|how|what|when|may|might|should|do|does|is|are|podemos|puedes|podrías|podríamos|sería|te|qué|cómo|quedamos|propongo|mi|sugiero|je|nous|pouvons-nous|pourriez-vous|pourrait-on|serait-il|est-ce)$/iu.test(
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
