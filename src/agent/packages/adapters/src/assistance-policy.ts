import type { AssistanceEvent, AssistanceControls, AssistanceOffer } from "@mycellios/contracts";
import { wallClock, zonedDateTime } from "@mycellios/core";
import type { Wait } from "./assistance-mail.js";
import { DAY, IDLE, type Source } from "./follow-up-policy.js";

type Event = {
  sources: string[];
  day: string;
  time: string;
  place: string;
  person: string;
  transport?: string;
  spanish: boolean;
};
const days = [
  /\b(sunday|domingo)\b/i,
  /\b(monday|lunes)\b/i,
  /\b(tuesday|martes)\b/i,
  /\b(wednesday|mi[eé]rcoles)\b/i,
  /\b(thursday|jueves)\b/i,
  /\b(friday|viernes)\b/i,
  /\b(saturday|s[aá]bado)\b/i,
];
export function planDay(text: string, at: string, zone: string) {
  const today = wallClock(new Date(at), zone).slice(0, 10);
  const weekdays = days.flatMap((pattern, i) => (pattern.test(text) ? [i] : []));
  const dates = text.match(/\b\d{4}-\d\d-\d\d\b/g) ?? [];
  const tomorrow = /\b(tomorrow|mañana)\b/i.test(text),
    same = /\b(today|hoy)\b/i.test(text);
  if (weekdays.length + dates.length + Number(tomorrow) + Number(same) !== 1) return;
  if (dates.length) return dates[0];
  const diff = tomorrow ? 1 : same ? 0 : (weekdays[0]! + 7 - new Date(today).getUTCDay()) % 7;
  return new Date(Date.parse(today) + DAY * diff).toISOString().slice(0, 10);
}
function clock(text: string) {
  const times = [...text.matchAll(/\b(\d{1,2})(?::([0-5]\d)\s*([ap]m)?|\s*([ap]m))\b/gi)];
  if (times.length !== 1) return;
  const [, h, m, p, q] = times[0]!,
    suffix = (p ?? q)?.toLowerCase();
  if (Number(h) > 23 || (suffix && (!Number(h) || Number(h) > 12))) return;
  return (
    String(suffix ? (Number(h) % 12) + (suffix === "pm" ? 12 : 0) : Number(h)).padStart(2, "0") +
    ":" +
    (m ?? "00")
  );
}
function location(text: string) {
  const words = text.match(
    /\b(?:in|at|en|a(?!\s+(?:las?|meeting)\b))\s+(?:the |la |el )?([\p{L}-]+(?: +[\p{L}-]+){0,5})/iu,
  )?.[1];
  if (!words) return "";
  return words
    .toLowerCase()
    .replace(/^(?:estación|aeropuerto) de /, "")
    .split(/\s+(?:on|in|at|to|today|tomorrow|station|airport|bridge|el|a|hoy|mañana|este|para|en)\b/iu)[0]!
    .trim();
}
const cancellation =
  /\b(cancel(?:led|ed|ar|ado|ada|o|é)?|anulad[ao]|anulo|done|finished|completed|terminado|hecho)\b/iu;
export function detectPlans(messages: Source[], zone: string, now: number) {
  const events: Event[] = [];
  const waits: Wait[] = [];
  const cancelled = new Set<string>();
  for (const m of messages) {
    const refs = m.text.match(/\b[A-Z]{1,8}-\d{2,10}\b/g) ?? [];
    if (cancellation.test(m.text)) for (const ref of refs) cancelled.add(ref);
    if (
      /[?¿]|\[secret|\b(?:example|maybe|might|would|if|perhaps|tentative|ejemplo|quiz[aá]s?|si|podría|EST|PST|UTC|GMT|CET)\b/iu.test(
        m.text,
      )
    )
      continue;
    const ordinary = m.text.match(
      /(?:waiting for|need) ([\p{L}-]+)(?:['’]s (?:reply|response|approval)| to (?:respond|reply|approve))|(?:reply|response|approval) from ([\p{L}-]+)|(?:respuesta|aprobación) de ([\p{L}-]+)|(?:cuando|hasta que|espero que|when|once) ([\p{L}-]+) (?:responds|replies|responda|conteste|apruebe|approves)/iu,
    );
    const subject = m.text
      .match(
        /(?:about|regarding|on|for|sobre|respecto a|de) ["“]?([\p{L}\p{N}][\p{L}\p{N} _#'-]{2,72}?)["”]? (?=by |before |para |antes del?)/iu,
      )?.[1]
      ?.replace(/^.* (?:about|regarding|on|for|sobre|respecto a|de) /i, "");
    const person =
      ordinary?.slice(1).find(Boolean) ??
      m.text.match(
        /\b(?:once|after|when|until|cuando|hasta que)\s+([\p{L}-]+)\s+(?:approves|apruebe)\b/iu,
      )?.[1] ??
      m.text.match(
        /\b(?:waiting for|need|espero|necesito)\s+([\p{L}-]+)(?:['’]s approval| to approve)\b/iu,
      )?.[1] ??
      m.text.match(/\b(?:approval from|aprobación de)\s+([\p{L}-]+)/iu)?.[1];
    if (
      person &&
      (refs.length === 1 || (!refs.length && subject)) &&
      !cancellation.test(m.text) &&
      !/\b(?:no|not|never)\b/i.test(m.text)
    ) {
      const day = planDay(m.text, m.at, zone);
      const time = clock(m.text) ?? (/\b(?:before|antes del?)\b/i.test(m.text) ? "00:00" : "23:59");
      const due = day ? (zonedDateTime(day + "T" + time, zone)?.toISOString() ?? null) : null;
      if (
        !refs.length &&
        (!due ||
          !subject ||
          subject.toLowerCase() === person.toLowerCase() ||
          /\b(?:or|and|y|o|from|with|con|today|tomorrow|mañana|hoy)\b/i.test(subject))
      )
        continue;
      waits.push({
        ...(!/approv|apruebe|aprobación/i.test(m.text) ? { reply: true } : {}),
        person,
        reference: refs[0] ?? subject!,
        source: m.id,
        at: Date.parse(m.at),
        due,
        spanish: /apruebe|aprobación|respuesta|responda|conteste/i.test(m.text),
      });
    }
    for (const part of m.text.split(/[.;!\n]|\s+(?:and|pero|but|y)\s+(?=I |my |he |tengo |mi )/i)) {
      const original = part.trim();
      const text = original.replace(/^(?:actually|mejor dicho|correction|corrección)[,:]?\s+/iu, "");
      const vehicle = text.match(/^(?:my|mi) (train|tren|flight|vuelo|bus|autobús)\b/iu)?.[1]?.toLowerCase();
      const transport = vehicle
        ?.replace("tren", "train")
        .replace("vuelo", "flight")
        .replace("autobús", "bus");
      const delayed =
        transport && /\b(?:has been delayed to|is delayed to|se ha retrasado a las)\b/i.test(text);
      const arrival =
        /^(?:my (?:train|flight|bus) (?:arrives|lands)|i (?:arrive|land)|it now arrives|mi (?:tren|vuelo|autobús) (?:llega|aterriza)|llego|aterrizo)\b/i.test(
          text,
        );
      const name =
        text.match(
          /\b(?:meet(?:ing)?(?: with)?|quedado con|reuni[oó]n con|quedo con|cita con)\s+([\p{L}-]+)/iu,
        )?.[1] ??
        text.match(/^([\p{L}-]+) (?:is now|moved to|ahora a las) /iu)?.[1] ??
        "";
      const meeting =
        name &&
        /^(?:i (?:agreed to meet|meet|have a meeting|am meeting|moved|rescheduled)|i['’]m meeting|my meeting|he quedado|tengo (?:una |la )?(?:reuni[oó]n|cita)|quedo|he movido)\b/i.test(
          text,
        );
      const place = location(text),
        day = planDay(text, m.at, zone),
        time = clock(text);
      const matches = events.filter(
        (e) =>
          (name
            ? e.person.toLowerCase() === name.toLowerCase()
            : arrival || delayed || /train|flight|tren|vuelo/i.test(text)
              ? !e.person && (!transport || !e.transport || transport === e.transport)
              : false) &&
          (!day || day === e.day) &&
          (!place || place === e.place),
      );
      if (cancellation.test(text)) {
        if (matches.length === 1) events.splice(events.indexOf(matches[0]!), 1);
        continue;
      }
      if (!time || /\b(no|not|never)\b/i.test(text)) continue;
      if (
        matches.length === 1 &&
        (/\b(moved|rescheduled|now|changed|ahora|cambiado|movido|correction)\b/i.test(text) ||
          delayed ||
          (original !== text && arrival) ||
          (day && place && arrival))
      ) {
        const old = matches[0]!;
        if (old.time !== time) {
          old.time = time;
          if (!old.sources.includes(m.id)) old.sources.push(m.id);
        }
        continue;
      }
      if (!(arrival || meeting) || !place || !day || (!arrival && !name)) continue;
      const event = {
        day,
        time,
        place,
        person: arrival ? "" : name,
        transport,
        sources: [m.id],
        spanish: /\b(mi|llego|he|tengo|quedo|aterrizo)\b/i.test(text),
      };
      if (
        !events.some(
          (e) => e.place === place && e.day === day && e.person === event.person && e.time === time,
        )
      )
        events.push(event);
    }
  }
  const conflicts = [];
  for (const arrival of events.filter((e) => !e.person)) {
    const meeting = events
      .filter((e) => e.person && e.day === arrival.day && e.place === arrival.place && e.time < arrival.time)
      .sort((a, b) => a.time.localeCompare(b.time))[0];
    if (!meeting) continue;
    const at = zonedDateTime(meeting.day + "T" + meeting.time, zone);
    if (!at || at.getTime() <= now || wallClock(at, zone).slice(0, 16) !== meeting.day + "T" + meeting.time)
      continue;
    const { person, time, spanish } = meeting;
    conflicts.push({
      sources: [...new Set([...arrival.sources, ...meeting.sources])],
      due: at.toISOString(),
      title: spanish
        ? `Llegas a las ${arrival.time}, después de tu cita con ${person} a las ${time}.`
        : `You arrive at ${arrival.time}, after your meeting with ${person} at ${time}.`,
      draft: spanish
        ? `Hola, ${person}. Llego a las ${arrival.time}. ¿Podemos quedar más tarde?`
        : `Hi ${person}, I arrive at ${arrival.time}. Could we meet later?`,
    });
  }
  return {
    conflicts,
    events,
    waits: waits.filter((w) => !cancelled.has(w.reference)),
    cancelled,
  };
}
export function delayMinutes(
  pace: AssistanceControls["pace"],
  kind: AssistanceOffer["kind"],
  history: AssistanceEvent[],
  now: number,
) {
  const base =
    { quiet: 60, normal: 30, active: 15 }[pace] * (kind === "conflict" || kind === "unblocked" ? 0.5 : 1);
  const recent = history.filter((e) => now - e.at <= 14 * DAY);
  const useful = recent.findLast((e) => e.kind === kind && e.action === "useful")?.at ?? 0;
  let extra = 0;
  for (const e of recent) {
    if (e.action === "sent" && !recent.some((r) => r.id === e.id && r.at >= e.at && r.action !== "sent"))
      extra += 2 ** ((e.at - now) / (240 * IDLE));
    if ((e.action === "dismiss" || e.action === "declined") && e.kind === kind && e.at > useful)
      extra += 2 ** ((e.at - now) / DAY);
  }
  return base * ((useful ? 0.5 : 1) + extra);
}
