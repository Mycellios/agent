import { createHash } from "node:crypto";
import type { Prisma } from "@mycellios/db";
import type { ProactiveEventSource } from "@mycellios/contracts";
import { access, inputs, latest } from "./follow-ups.js";

type Scope = { userId: string; spaceId: string; botId: string; threadId: string };
export const isMailbox = (source: ProactiveEventSource) => source === "gmail" || source === "outlook_mail";

function reference(text: unknown) {
  if (typeof text !== "string" || text.length > 1500) return;
  const refs = new Set(text.match(/\b[A-Z]{1,8}-\d{2,10}\b/g));
  return refs.size === 1 ? [...refs][0] : undefined;
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function quotedSubject(text: string) {
  const quoted = [...text.matchAll(/"([^"\n]{4,100})"|“([^”\n]{4,100})”|«([^»\n]{4,100})»/gu)];
  if (quoted.length !== 1) return undefined;
  const subject = normalize(quoted[0]![1] ?? quoted[0]![2] ?? quoted[0]![3]!);
  return /[\p{L}]/u.test(subject) ? subject : undefined;
}

type Plan = { id: string; ref?: string; subject?: string; text?: string; due?: number; at: number };
export async function pendingChatPlans(db: Prisma.TransactionClient, scope: Scope, now: Date): Promise<Plan[]> {
  const session = await access(db, scope.threadId, now);
  if (!session || session.scope.userId !== scope.userId || session.scope.spaceId !== scope.spaceId ||
      session.scope.botId !== scope.botId || session.scope.threadId !== scope.threadId) return [];
  const { state, row } = await latest(db, session, now);
  const pending = state.items.filter(item => item.topic === "commitment" || item.topic === "waiting");
  if (!row || !pending.length || pending.length > 60) return [];
  if ((await inputs(db, session, row.lastSeq, now, "")).messages.length) return [];
  const { messages } = await inputs(db, session, -1, now, "", true, pending.map(item => item.source));
  return pending.flatMap(item => {
    const original = messages.find(message => message.id === item.source);
    if (!original || createHash("sha256").update(original.text).digest("hex") !== item.evidenceHash) return [];
    const ref = reference(original.text);
    const subject = quotedSubject(original.text);
    return [{ id: original.id, ref, subject, text: normalize(original.text), due: item.due ? Date.parse(item.due) : undefined, at: Date.parse(original.at) }];
  });
}

export type RelatedRecord = { source: ProactiveEventSource; item: Record<string, unknown>; changed: boolean };

export function eventInstant(value: unknown) {
  if (!value || typeof value !== "object" || !("dateTime" in value) || typeof value.dateTime !== "string") return NaN;
  let time = value.dateTime;
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(time)) {
    if (!("timeZone" in value) || value.timeZone !== "UTC") return NaN;
    time += "Z";
  }
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(time)) return NaN;
  return Date.parse(time);
}

// A shared reference is evidence of a related subject only. Never infer who approved
// a request, that the owner owes a reply, or that a chat commitment is finished.
export function matchChatPlans(plans: Plan[], records: RelatedRecord[], now: number) {
  const matches = new Map<Plan, { meetings: Set<ProactiveEventSource>; replies: Set<ProactiveEventSource>; changed: boolean }>();
  for (const { source, item, changed } of records) {
    const mail = isMailbox(source);
    const label = mail ? item.subject : item.summary;
    if (typeof label !== "string" || label.length > 500) continue;
    if (mail && !/^(?:re|rta|aw):\s*/iu.test(label)) continue;
    const subject = normalize(mail ? label.replace(/^(?:(?:re|rta|aw):\s*)+/iu, "") : label);
    const ref = reference(label);
    const received = item.internalDate != null ? Number(item.internalDate) : Date.parse(String(item.messageTimestamp));
    const starts = eventInstant(item.start);
    if (mail ? !(received <= now && received >= now - 2 * 86400000)
      : item.status === "cancelled" || !(starts >= now && starts <= now + 7 * 86400000)) continue;
    const candidates = plans.filter(plan => {
      if (mail && !(received > plan.at)) return false;
      if (plan.ref && ref) return plan.ref === ref;
      if (plan.subject === subject) return true;
      // An unquoted calendar title needs an exact phrase and a verified chat
      // deadline close to the event. Never match common words or people alone.
      const words = subject.match(/[\p{L}\p{N}]+/gu) ?? [];
      return !mail && words.length >= 3 && subject.length >= 12 &&
        plan.due !== undefined && Math.abs(plan.due - starts) <= 3600000 &&
        (" " + (plan.text ?? "").replace(/[^\p{L}\p{N}]+/gu, " ") + " ").includes(" " + words.join(" ") + " ");
    });
    if (candidates.length !== 1) continue;
    const plan = candidates[0]!;
    const match = matches.get(plan) ?? { meetings: new Set<ProactiveEventSource>(), replies: new Set<ProactiveEventSource>(), changed: false };
    (mail ? match.replies : match.meetings).add(source);
    match.changed ||= changed;
    matches.set(plan, match);
  }
  return [...matches].filter(([,match]) => match.changed).map(([plan,match]) => ({
    chatMessageId: plan.id, meetings: [...match.meetings].sort(), replySubjects: [...match.replies].sort(),
  })).sort((a,b) => a.chatMessageId.localeCompare(b.chatMessageId));
}
