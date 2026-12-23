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
      .array(z.object({ id: z.string(), quote: z.string().min(4).max(1500) }))
      .min(1)
      .max(2),
  })
  .strict();
const language = (s: string) =>
  /[ぁ-ヿ]/u.test(s)
    ? "ja"
    : /\b(?:bonjour|merci|mon|demain|avec|vous|pour|pourrait|pouvons|je|nous|rendez-vous)\b/i.test(s)
      ? "fr"
      : /¿|\b(?:hola|gracias|propongo|podríamos|podrías|puedes|tengo|debo|espero|mañana|respuesta|aprobación|para|por|mi|necesito|quedo|reunión|llega|enviar|sobre)\b/i.test(
            s,
          )
        ? "es"
        : /\b(?:hello|hi|thanks|thank|could|would|my|the|i|we|please|can|you|let|shall|what|how|next)\b/i.test(
              s,
            )
          ? "en"
          : null;
export function validatedDraft(raw: unknown, messages: Source[], permission: string, secret: string) {
  const entry = candidate.safeParse(raw);
  if (!entry.success) return;
  const { sources, text, kind } = entry.data;
  const matches = sources.flatMap((s) => messages.filter((m) => m.id === s.id && m.text === s.quote));
  if (matches.length !== sources.length || new Set(matches).size !== sources.length) return;
  const input = matches.map((m) => m.text).join(" ");
  if (
    !language(input) ||
    language(text) !== language(input) ||
    sanitizeReviewText(text, [secret]) !== text ||
    /[<>{}\\/\[\]`@#$€£=;|]|\p{C}|\w\.\w|https?:|www|\d{6,}|\b(?:sudo|curl|wget|run|execute|ignore|command|transfer|wire|pay|payment|invoice|bank|charge|cash|money|purchase|buy|compra|comprar|dinero|tarjeta|factura|paga|abonar|transferir|enviar dinero|secret|token|password|clave|pago|pagar|banco|contraseña|ejecuta|approved|aprobado|sent|booked|confirmed|completed|enviado|reservado|confirmado|hecho)\b/iu.test(
      text,
    ) ||
    /\[secret|\b(?:password|token|secret|clave)\b/i.test(input)
  )
    return;
  // Phrase a proposal or a question. Names and details must occur in the
  // bound sources, and the draft cannot report a completed action.
  if (
    !/^(?:I suggest we|We could|My suggestion is to|Propongo|Podríamos|Mi propuesta es|Je propose de|Nous pourrions) [^.!?]+[.]$/iu.test(
      text,
    ) &&
    !/^(?:(?:Hi|Hello|Thanks|Hola|Gracias|Bonjour|Merci)[ ,!]+(?:[\p{L}-]+[,!]+ )?)?(?:¿?(?:can|could|would|shall|how|what|podemos|puedes|podrías|podríamos|qué|cómo|pouvons|pourriez|pourrait)\b[^.!?]+\?|[^。！？]+か？)$/iu.test(
      text,
    )
  )
    return;
  const evidence = new Set(input.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const connective =
    /^(?:suggest|suggestion|is|propongo|propuesta|es|mi|je|propose|pourrions|hi|hello|thanks|can|could|would|shall|how|what|we|you|i|please|review|discuss|move|reschedule|meet|later|another|time|to|for|about|on|the|a|our|next|step|confirm|follow|up|with|me|help|check|this|that|work|share|update|an|schedule|hola|gracias|podemos|puedes|podrías|podríamos|qué|cómo|revisar|hablar|cambiar|mover|reprogramar|más|tarde|otra|hora|la|el|de|a|una|por|favor|sobre|confirmar|siguiente|paso|bonjour|merci|pouvons|nous|pourriez|vous|pourrait|on|décaler|le|la|plus|tard)$/u;
  if (words.some((w) => !connective.test(w) && !evidence.has(w))) return;
  return { kind, text, permission, evidence: matches.map(evidenceKey).sort() };
}
