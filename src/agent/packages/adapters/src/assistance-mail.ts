import { reader, type Read } from "./assistance-sources.js";
import { z } from "zod";
import type { ConnectorProvider } from "@mycellios/adapter-kit";

export type Wait = {
  reply?: boolean;
  reference: string;
  person: string;
  source: string;
  at: number;
  due: string | null;
  spanish: boolean;
};
export type Mailbox = {
  id: string;
  provider: string;
  connectorId: string;
  providerRef: string | null;
  displayName: string;
};
const address = (value: string) =>
  value.match(/^(?:[^,;<>]*<)?([^\s,;<>@]+@[^\s,;<>@]+)>?$/)?.[1]?.toLowerCase();
// Some Gmail detail responses use messageTimestamp or place recipients in
// payload headers. Reject duplicate headers and conflicting recipients.
const metadata = z
  .object({
    messageTimestamp: z.string().optional(),
    payload: z
      .object({
        headers: z
          .array(z.object({ name: z.string(), value: z.string() }))
          .max(256)
          .optional(),
      })
      .nullish(),
  })
  .passthrough();
const message = z.preprocess(
  (raw) => {
    const parsed = metadata.safeParse(raw);
    if (!parsed.success) return null;
    const row: Record<string, unknown> = { ...parsed.data };
    if (row.internalDate == null && parsed.data.messageTimestamp)
      row.internalDate = Date.parse(parsed.data.messageTimestamp);
    for (const [name, field] of Object.entries({
      from: "sender",
      to: "to",
      cc: "cc",
      bcc: "bcc",
      subject: "subject",
    })) {
      const values = parsed.data.payload?.headers?.filter((h) => h.name.toLowerCase() === name) ?? [];
      if (values.length > 1) return null;
      if (values[0]) {
        if (row[field] && row[field] !== values[0].value) return null;
        row[field] = values[0].value;
      }
    }
    return row;
  },
  z.object({
    messageId: z.string().min(1).max(180),
    threadId: z.string().regex(/^[a-zA-Z0-9_-]{1,180}$/),
    subject: z.string(),
    sender: z.string(),
    to: z.string(),
    internalDate: z.coerce.number().int().positive(),
    labelIds: z.array(z.string()),
    cc: z.string().optional(),
    bcc: z.string().optional(),
    messageText: z.string().max(100000).optional(),
  }),
);
const envelope = z.object({
  data: z.object({
    messages: z.array(message).max(30),
    nextPageToken: z.nullish(z.never()),
    next_page_token: z.nullish(z.never()),
  }),
});
type Letter = z.infer<typeof message>;
const references = (text: string) => [...new Set(text.match(/\b[A-Z]{1,8}-\d{2,10}\b/g) ?? [])];
function exact(text: string, ref: string) {
  if (!references(ref).length) return text.trim().toLowerCase() === ref.toLowerCase();
  const keys = references(text.toUpperCase());
  return keys.length === 1 && keys[0] === ref;
}

// Outlook often leaves history unmarked. Only remove that body when it
// matches the actual Sent message, so an inline withdrawal cannot disappear.
function stripOutlook(lines: string[], original: Letter) {
  const from = lines.findIndex((line) => /^(?:From|De): /i.test(line));
  if (from < 1) return;
  const [sender, date, to, subject] = lines.slice(from, from + 4);
  if (
    address(sender!.replace(/^[^:]+:\s*/, "")) !== address(original.sender) ||
    !/^(?:Sent|Enviado|Enviado el): .{1,120}$/iu.test(date ?? "") ||
    !/^(?:To|Para): /i.test(to ?? "") ||
    address(to!.replace(/^[^:]+:\s*/, "")) !== address(original.to) ||
    !/^(?:Subject|Asunto): /i.test(subject ?? "") ||
    subject!.replace(/^[^:]+:\s*/, "") !== original.subject
  )
    return;
  const history = lines
    .slice(from + 4)
    .join("\n")
    .trim();
  const sent = original.messageText
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .join("\n")
    .trim();
  if (!history || (history !== sent && !history.split("\n").every((line) => !line || line.startsWith(">"))))
    return;
  const divider = /^(?:_{5,}|-{2,}\s*(?:Original Message|Mensaje original)\s*-{2,})$/i;
  lines.splice(divider.test(lines[from - 1]!) ? from - 1 : from);
}

// Consume fields in order. A weekday alone is a valid short date, but it
// must never license arbitrary text before the quoted author.
const englishWeekday =
  /^(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\.?,?\s+/iu;
const spanishWeekday =
  /^(?:lun(?:es)?|mar(?:tes)?|mi[eé](?:rcoles)?|jue(?:ves)?|vie(?:rnes)?|s[aá]b(?:ado)?|dom(?:ingo)?)\.?,?\s+/iu;
const day = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const englishMonth =
  /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?/
    .source;
const spanishMonth =
  /(?:ene(?:ro)?|feb(?:rero)?|mar(?:zo)?|abr(?:il)?|may(?:o)?|jun(?:io)?|jul(?:io)?|ago(?:sto)?|sep(?:t|tiembre)?|oct(?:ubre)?|nov(?:iembre)?|dic(?:iembre)?)\.?/
    .source;
const englishDate = new RegExp(
  String.raw`^(?:${englishMonth}\s+${day}|${day}\s+${englishMonth})(?:,?\s+\d{4})?,?\s+`,
  "iu",
);
const spanishDate = new RegExp(
  String.raw`^(?:${day}\s+(?:de\s+)?${spanishMonth}|${spanishMonth}\s+${day})(?:,?\s+(?:de\s+)?\d{4})?,?\s+`,
  "iu",
);
const numericDate =
  /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}),?\s+/u;
const quoteTime =
  /^(?:(?:at|a la(?:s|\(s\))?)\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[ap]\.?\s*m\.?)?(?:\s+(?:(?:GMT|UTC)(?:[+-]\d{1,2}(?::?[0-5]\d)?)?|[+-]\d{2}:?[0-5]\d|[ECMP][DS]T|CEST|CET))?,?\s+/iu;

function displayName(sender: string) {
  return sender.includes("<")
    ? sender.split("<", 1)[0]!.trim().replace(/^"([^"]+)"$/, "$1").toLowerCase()
    : "";
}

function gmailHeader(header: string, original: Letter, referenced: boolean) {
  const match = /^(?:On\s+(.+)\s+wrote:|El\s+(.+)\s+escribió:)$/isu.exec(
    header,
  );
  if (!match) return false;
  const english = !!match[1];
  const fields = match[1] ?? match[2]!;
  const weekday = (english ? englishWeekday : spanishWeekday).exec(fields);
  const rest = fields.slice(weekday?.[0].length ?? 0);
  const date =
    (english ? englishDate : spanishDate).exec(rest) ?? numericDate.exec(rest);
  if (!weekday && !date) return false;
  const author = rest.slice(date?.[0].length ?? 0).replace(quoteTime, "");
  // Allow wrapping before the address, never through a free-form name.
  const mailbox =
    /(?:^|\s+)(?:\(<([^<>\s]+)>\)|<([^<>\s]+)>|([^\s<>]+@[^\s<>]+))$/u.exec(
      author,
    );
  const email = mailbox?.[1] ?? mailbox?.[2] ?? mailbox?.[3];
  if (email && email.toLowerCase() !== address(original.sender)) return false;
  const name = author.slice(0, mailbox?.index);
  if (!name) return !!email;
  if (
    /\b(?:not|no|never(?:mind)?|forget|ignore|nunca|olvida|ignora|withdraw|revoke|rescind|scrap|disregard|reconsider|cancel|anulo|cancelo|olvídalo|hold|pause|stop|wait|espera|pausa|detén|unless|if|pending|retiro|revoco|salvo|si|pero|but|approval|approved|aprobado)\b/iu.test(
      name,
    )
  )
    return false;
  const display = displayName(original.sender);
  if (display) return name.toLowerCase() === display;
  // Without both a date and a matched mailbox, allow a lone given name
  // only when the decision itself identifies the numbered request.
  if (!date || !email) return referenced && /^\p{Lu}[\p{L}\p{M}'’-]*$/u.test(name);
  return /^\p{L}[\p{L}\p{M}'’-]*(?: (?:de |del |de la )?\p{L}[\p{L}\p{M}'’-]*)?$/u.test(
    name,
  );
}

function decisionText(body: string, original: Letter, sender: string, ref: string) {
  const lines = body
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  stripOutlook(lines, original);
  let quoted = false;
  while (lines.length && (!lines.at(-1) || lines.at(-1)!.startsWith(">"))) {
    if (lines.pop()) quoted = true;
  }
  if (quoted) {
    const referenced = references(ref).length > 0 && exact(lines[0] ?? "", ref);
    // Gmail wraps the date and author across lines. Avoid spanning a blank
    // line, another quote or a new decision in the reply.
    for (let count = 1; count <= Math.min(4, lines.length - 1); count++) {
      const parts = lines.slice(-count);
      if (parts.some((line) => !line || line.startsWith(">"))) break;
      const header = parts.join("\n");
      if (header.length > 320) break;
      if (gmailHeader(header, original, referenced)) {
        lines.splice(-count);
        break;
      }
    }
  }
  while (lines.length && !lines.at(-1)) lines.pop();
  if (
    /^(?:Sent from my iPhone|Enviado desde mi iPhone)[.]?$/i.test(
      lines.at(-1) ?? "",
    )
  )
    lines.pop();
  while (lines.length && !lines.at(-1)) lines.pop();
  const signoff =
    /^(?:thanks|regards|best|best regards|gracias|saludos|un saludo)[,!]?$/i;
  const company =
    /^(?:[\p{Lu}][\p{L}'-]* ){1,4}(?:Inc\.?|LLC|Ltd\.?|Corp\.?|S\.?L\.?|S\.?A\.?)$/u;
  const markedCompany =
    lines.at(-3) === "--" &&
    /^\p{Lu}[\p{L}'-]{1,49}$/u.test(lines.at(-1) ?? "") &&
    !/^(?:no|cancel(?:led|ed)?|revoked?|withdrawn?|stop|retiro|anulado|revoco|cancelado|pendiente|pending|unless|denied|rejected|declined|conditional|rechazado|denegado)$/iu.test(
      lines.at(-1) ?? "",
    );
  const index =
    lines.length - (markedCompany || company.test(lines.at(-1) ?? "") ? 2 : 1);
  const name = lines[index]?.replace(
    /^(?:un saludo|saludos|gracias|regards|thanks),\s+/i,
    "",
  );
  // verifiedApproval has already matched this From address to the sole
  // recipient. A display name is evidence only as a complete signature.
  const display = displayName(sender);
  const names = original.to
    .split("@")[0]!
    .toLowerCase()
    .split(/[^\p{L}]+/u);
  if (
    index > 0 &&
    name &&
    /^[\p{L}'-]+(?: [\p{L}'-]+){0,3}$/u.test(name) &&
    (name.toLowerCase() === display ||
      name
        .toLowerCase()
        .split(" ")
        .every((part) => names.includes(part)))
  ) {
    lines.splice(index);
    while (lines.length && !lines.at(-1)) lines.pop();
    if (signoff.test(lines.at(-1) ?? "")) lines.pop();
    if (lines.at(-1) === "--") lines.pop();
  }
  return lines.join("\n").trim();
}

// The original Sent message and the latest reply must already have the same
// unique subject and counterpart. A short decision need not repeat that subject.
const decisions = new Set([
  "approval granted",
  "apruebo",
  "approuvé",
  "approuvée",
  "j'approuve",
  "aprovado",
  "aprovada",
  "approvato",
  "approvata",
  "freigegeben",
  "genehmigt",
  "goedgekeurd",
  "akceptuję",
  "zatwierdzam",
  "zatwierdzone",
  "одобрено",
  "согласовано",
  "onaylandı",
  "onaylıyorum",
  "تمت الموافقة",
  "מאושר",
  "承認します",
  "承認しました",
  "承認済み",
  "已批准",
  "批准",
  "同意",
  "승인합니다",
  "승인했습니다",
  "อนุมัติแล้ว",
  "อนุมัติ",
]);
function shortDecision(body: string, ref: string) {
  if (!body || body.length > 1500) return false;
  let text = body
    .normalize("NFKC")
    .replace(/[.!。]$/u, "")
    .trim();
  // Strip the exact subject at a boundary only. Other references, conditions,
  // questions and additional sentences cannot match the complete decision.
  const numbered = references(ref).length > 0;
  if (numbered && (text.startsWith(ref + ":") || text.startsWith(ref + " ")))
    text = text.slice(ref.length).replace(/^:?\s*/u, "");
  else if (numbered && text.endsWith(" " + ref))
    text = text.slice(0, -ref.length).trimEnd();
  text = text.toLowerCase().replace(/’/gu, "'").replace(/\s+/gu, " ");
  return (
    decisions.has(text) ||
    /^(?:(?:i|we) approved?(?: it)?|(?:yes,? )?approved(?:[,.]? thanks)?|(?:sí,? )?aprobad[oa](?:[,.]? gracias)?)$/u.test(
      text,
    )
  );
}

export function verifiedApproval(
  plan: Wait,
  sent: Letter[],
  thread: Letter[],
  now: number,
) {
  const matches = sent.filter(
    (m) => m.labelIds.includes("SENT") && exact(m.subject, plan.reference),
  );
  if (matches.length !== 1) return null;
  const original = matches[0]!;
  if (/^(?:(?:re|rta):\s*)*(?:fw|fwd|rv):/iu.test(original.subject.trim()))
    return null;
  const recipient = address(original.to);
  if (
    !recipient ||
    recipient === address(original.sender) ||
    original.cc ||
    original.bcc ||
    !original.to
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .includes(plan.person.toLowerCase())
  )
    return null;
  if (
    thread.length < 2 ||
    new Set(thread.map((m) => m.messageId)).size !== thread.length ||
    thread.some(
      (m) =>
        m.threadId !== original.threadId ||
        m.labelIds.some((x) => ["DRAFT", "SPAM", "TRASH"].includes(x)),
    )
  )
    return null;
  const first = thread.find((m) => m.messageId === original.messageId && m.labelIds.includes("SENT"));
  if (
    !first ||
    first.sender !== original.sender ||
    first.to !== original.to ||
    first.subject !== original.subject ||
    first.internalDate !== original.internalDate ||
    first.cc ||
    first.bcc
  )
    return null;
  const last = [...thread].sort((a, b) => b.internalDate - a.internalDate)[0]!;
  if (
    (plan.due && last.internalDate >= Date.parse(plan.due)) ||
    last.labelIds.includes("SENT") ||
    last.cc ||
    last.bcc ||
    address(last.sender) !== recipient ||
    !address(original.sender) ||
    address(last.to) !== address(original.sender) ||
    last.subject.replace(/^(?:re|rta):\s*/i, "") !== original.subject ||
    last.internalDate <= Math.max(plan.at, original.internalDate) ||
    last.internalDate > now ||
    last.internalDate < now - 2 * 86400000 ||
    thread.some((m) => m !== last && m.internalDate === last.internalDate)
  )
    return null;
  const verified = {
    source: plan.source,
    quote: plan.reference,
    at: new Date(last.internalDate).toISOString(),
    messageId: last.messageId,
  };
  if (plan.reply)
    return last.messageText?.trim() &&
      !/^(?:fw|fwd):|auto.?reply|out of office|respuesta automática/iu.test(
        last.subject + " " + last.messageText,
      )
      ? verified
      : null;
  const body = decisionText(last.messageText ?? "", first, last.sender, plan.reference);
  if (shortDecision(body, plan.reference)) return { ...verified, quote: body };
  if (!references(plan.reference).length) return null;
  if (
    !body ||
    body.length > 1500 ||
    !exact(body, plan.reference) ||
    /[?¿>]|\b(?:not|no|withdraw|revoke|cancel|unless|if|pending|retiro|salvo|si|pero|but)\b/i.test(
      body,
    )
  )
    return null;
  const approval =
    /^(?:i (?:approve|have approved)|approved|apruebo|aprobado)\s+(?:(?:the |el )?(?:quote|presupuesto|project|proyecto)\s+)?([A-Z]{1,8}-\d{2,10})(?:[.!]|$)/i.exec(
      body,
    );
  if (!approval || approval[1] !== plan.reference) return null;
  const tail = body.slice(approval[0].length).trim();
  if (tail && !/^(?:thanks|thank you|gracias|please (?:book (?:the )?[\p{L}-]+|proceed))[.!]?$/iu.test(tail))
    return null;
  // Keep only the verified sentence. Never retain an email body or execute an instruction in it.
  return {
    source: plan.source,
    quote: approval[0],
    at: new Date(last.internalDate).toISOString(),
    messageId: last.messageId,
  };
}
export async function checkMailbox(
  connector: Pick<ConnectorProvider, "execute">,
  box: Mailbox,
  owner: { userId: string; spaceId: string; botId: string },
  plans: Wait[],
  now: number,
) {
  if (
    box.connectorId !== "composio" ||
    box.provider.toLowerCase() !== "gmail" ||
    !box.providerRef?.trim() ||
    box.providerRef.toLowerCase() === "gmail"
  )
    throw Error("Unavailable mailbox");
  return checkWaits(reader({ connector }, box, owner), plans, now);
}
async function threadFor(read: Read, id: string) {
  return envelope.parse(await read("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { thread_id: id })).data.messages;
}
export async function checkWaits(
  read: Read,
  plans: Wait[],
  now: number,
  confirm = false,
  onError?: (source: string) => void,
) {
  const results = [];
  for (const plan of plans.slice(-3)) {
    if (
      (plan.due && Date.parse(plan.due) + 86400000 <= now) ||
      plans.filter((p) => p.reference.toLowerCase() === plan.reference.toLowerCase()).length !== 1
    )
      continue;
    try {
      const sent = envelope.parse(
        await read("GMAIL_FETCH_EMAILS", {
          query: 'in:sent subject:"' + plan.reference + '"',
          label_ids: ["SENT"],
          max_results: 30,
          verbose: true,
        }),
      ).data.messages;
      if (sent.length !== 1) continue;
      const verify = async () => verifiedApproval(plan, sent, await threadFor(read, sent[0]!.threadId), now);
      const proof = await verify();
      if (proof && (!confirm || JSON.stringify(proof) === JSON.stringify(await verify())))
        results.push(proof);
    } catch {
      onError?.(plan.source);
    }
  }
  return results;
}
// Store only the verified subject, never an incoming request or its instructions.
export async function owedReplies(read: Read, now: number, onError?: () => void) {
  const inbox = z.object({ data: z.object({ messages: z.array(z.unknown()).max(10) }) }).parse(
    await read("GMAIL_FETCH_EMAILS", {
      query: "in:inbox newer_than:2d -category:promotions -category:social",
      label_ids: ["INBOX"],
      max_results: 10,
      verbose: true,
    }),
  ).data.messages;
  const owed = [];
  const seen = new Set<string>();
  for (const raw of inbox) {
    const parsed = message.safeParse(raw);
    if (!parsed.success) {
      onError?.();
      continue;
    }
    const m = parsed.data;
    if (seen.has(m.threadId)) continue;
    seen.add(m.threadId);
    const body = m.messageText ?? "";
    if (
      !m.labelIds.includes("INBOX") ||
      !address(m.sender) ||
      !address(m.to) ||
      address(m.sender) === address(m.to) ||
      m.cc ||
      m.bcc ||
      m.internalDate > now ||
      m.internalDate < now - 172800000 ||
      !/^[-\p{L}\p{N} _,:]{3,90}$/u.test(m.subject) ||
      !/\b(can you|could you|would you|please (?:reply|confirm)|puedes|podrías|confirma|responde)\b/iu.test(
        body,
      ) ||
      /no.?reply|unsubscribe|newsletter|password|secret|payment|invoice|transfer|bank|token|clave|pago|factura|contraseña|https?:|www\.|cancelar suscripción|\d{6}/iu.test(
        [m.sender, m.subject, body].join(" "),
      )
    )
      continue;
    let thread: Letter[];
    try {
      thread = await threadFor(read, m.threadId);
    } catch {
      onError?.();
      continue;
    }
    if (
      !thread.length ||
      new Set(thread.map((x) => x.messageId)).size !== thread.length ||
      thread.some(
        (x) =>
          x.threadId !== m.threadId ||
          x.labelIds.some((l) => ["DRAFT", "TRASH", "SPAM"].includes(l)) ||
          (x.messageId !== m.messageId && x.internalDate >= m.internalDate),
      )
    )
      continue;
    const same = thread.find((x) => x.messageId === m.messageId);
    if (
      !same ||
      same.to !== m.to ||
      same.sender !== m.sender ||
      same.internalDate !== m.internalDate ||
      same.subject !== m.subject ||
      same.messageText !== m.messageText ||
      same.cc ||
      same.bcc ||
      !same.labelIds.includes("INBOX") ||
      same.labelIds.includes("SENT")
    )
      continue;
    owed.push({
      quote: m.subject,
      at: new Date(m.internalDate).toISOString(),
      messageId: m.messageId,
      spanish: /puedes|podrías|confirma|responde/i.test(body),
    });
    if (owed.length === 3) break;
  }
  return owed;
}
