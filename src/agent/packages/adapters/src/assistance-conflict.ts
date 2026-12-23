import { createHash } from "node:crypto";
import { wallClock, zonedDateTime } from "@mycellios/core";
import { z } from "zod";
import type { Source } from "./follow-up-policy.js";

export const itinerary = (m: Source) =>
  m.text.length <= 240 &&
  !/[<>\[\]`]|https?:|www\./iu.test(m.text) &&
  /(?:arrive|rendez-vous|到着します|会います)/iu.test(m.text);
const quote = z
  .object({ source: z.string(), quote: z.string().min(4).max(240) })
  .strict();
const name = z.string().regex(/^[\p{L}]{1,32}(?:[ -][\p{L}]{1,32})?$/u);
const proposal = z
  .object({
    language: z.enum(["fr", "ja"]),
    arrival: quote,
    meeting: quote,
    place: name,
    person: name,
    day: z.string().regex(/^\d{4}-\d\d-\d\d$/),
    arrivalTime: z.string(),
    meetingTime: z.string(),
  })
  .strict();
export const Conflict = z.object({
  title: z.string(),
  draft: z.string(),
  due: z.string(),
  zone: z.string(),
  sources: z.array(z.object({ id: z.string(), hash: z.string() })).length(2),
});
const hash = (source: Source) =>
  createHash("sha256")
    .update(JSON.stringify([source.id, source.at, source.text]))
    .digest("hex");

// The model proposes a pair. Only a complete, affirmative itinerary and
// appointment can supply the slots of the local, editable draft.
export function groundedConflict(
  raw: unknown,
  messages: Source[],
  zone: string,
  secret: string,
) {
  const parsed = proposal.safeParse(raw);
  if (!parsed.success) return;
  const {
    language,
    arrival,
    meeting,
    person,
    place,
    day,
    arrivalTime,
    meetingTime,
  } = parsed.data;
  const find = (ref: z.infer<typeof quote>) =>
    messages.find((m) => m.id === ref.source && m.text === ref.quote);
  const a = find(arrival),
    b = find(meeting);
  if (
    !a ||
    !b ||
    a.id === b.id ||
    (secret && [a, b].some((m) => m.text.includes(secret)))
  )
    return;
  const fr = language === "fr";
  function date(m: Source) {
    const today = wallClock(new Date(m.at), zone).slice(0, 10);
    const tomorrow = new Date(Date.parse(today) + 86400000)
      .toISOString()
      .slice(0, 10);
    return m.text.includes(day)
      ? day
      : day === today
        ? fr
          ? "aujourd['’]hui"
          : "今日"
        : day === tomorrow
          ? fr
            ? "demain"
            : "明日"
          : null;
  }
  function time(value: string) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    const h = Number(value.slice(0, 2)),
      m = value.slice(3);
    return fr
      ? `0?${h}(?:[:h]${m}${m === "00" ? "|h" : ""})`
      : `0?${h}(?:時${m === "00" ? "(?:00分)?" : m + "分"}|:${m})`;
  }
  const ad = date(a),
    bd = date(b),
    at = time(arrivalTime),
    bt = time(meetingTime);
  if (!ad || !bd || !at || !bt || arrivalTime <= meetingTime) return;
  const arrives = fr
    ? `^(?:mon (?:train|vol|bus) arrive|j['’]arrive) ${ad} à ${place} à ${at}\\.?$`
    : `^${ad}${at}に${place}に到着します。?$`;
  const meets = fr
    ? `^${bd},? j['’]ai rendez-vous avec ${person} à ${place} à ${bt}\\.?$`
    : `^${bd}${bt}に${place}で${person}と会います。?$`;
  if (
    !new RegExp(arrives, "iu").test(a.text) ||
    !new RegExp(meets, "iu").test(b.text)
  )
    return;
  const due = zonedDateTime(day + "T" + meetingTime, zone);
  const lands = zonedDateTime(day + "T" + arrivalTime, zone);
  if (
    !due ||
    !lands ||
    due.getTime() <= Math.max(Date.parse(a.at), Date.parse(b.at)) ||
    wallClock(due, zone).slice(0, 16) !== day + "T" + meetingTime ||
    wallClock(lands, zone).slice(0, 16) !== day + "T" + arrivalTime
  )
    return;
  return {
    zone,
    due: due.toISOString(),
    sources: [a, b].map((m) => ({ id: m.id, hash: hash(m) })),
    title: fr
      ? `Arrivée à ${arrivalTime}, après le rendez-vous avec ${person} à ${meetingTime}.`
      : `${person}さんとの約束は${meetingTime}ですが、到着は${arrivalTime}です。`,
    draft: fr
      ? `Bonjour ${person}, j’arrive à ${arrivalTime}. Peut-on se voir plus tard ?`
      : `${person}さん、こんにちは。${arrivalTime}に到着します。もう少し遅く会えますか？`,
  };
}

export function currentConflict(
  c: z.infer<typeof Conflict>,
  messages: Source[],
  zone: string,
) {
  if (zone !== c.zone) return false;
  const positions = c.sources.map((s) =>
    messages.findIndex((m) => m.id === s.id && hash(m) === s.hash),
  );
  // Fail closed on subsequent edits, cancellations or an ambiguous third plan.
  return (
    !positions.includes(-1) &&
    messages
      .slice(Math.min(...positions))
      .every(
        (m) =>
          c.sources.some((s) => s.id === m.id) ||
          !/\d|変更|中止|延期|訂正|キャンセル|取り消|annul|déplac|report|chang|rectif|corr|finalement|cancel|movido|ahora|now/iu.test(
            m.text,
          ),
      )
  );
}
