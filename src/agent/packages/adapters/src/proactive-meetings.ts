import { z } from "zod";
import {
  AssistanceEvent,
  MicoOverrides,
  type AssistanceOffer,
  type AssistanceView,
} from "@mycellios/contracts";
import {
  managedRoutineTriggerValid,
  PROACTIVE_LOOK_SOURCE,
  proactiveLooksEnabled,
} from "@mycellios/core";
import { Prisma, withTransactionRetry } from "@mycellios/db";
import { fingerprint, privateMain, type Db, type Owner } from "./assistance-store.js";
import { access, followUpsOn } from "./follow-ups.js";
import { eventInstant } from "./proactive-event-context.js";
import { proactiveEventAccount, readProactiveCalendarWindow } from "./proactive-event-check.js";
import { evaluateScheduledLook } from "./proactive-look.js";

const hour = 3_600_000;
const interval = 2 * hour;
const Source = z.enum(["calendar", "outlook_calendar"]);
type Source = z.infer<typeof Source>;
const Meeting = z.object({
  key: z.string().length(64),
  title: z.string().max(150),
  start: z.number(),
  end: z.number(),
});
type Meeting = z.infer<typeof Meeting>;
const Cache = z.object({
  binding: z.string(),
  checked: z.number(),
  calendars: z
    .array(
      z.object({
        source: Source,
        accountId: z.string(),
        meetings: z.array(Meeting).max(50),
      }),
    )
    .max(16),
  history: z.array(AssistanceEvent),
});
type Cache = z.infer<typeof Cache>;
const rowKey = {
  generation: 2147483647,
  lastSeq: -2,
  status: "completed",
  connectionDigest: "meeting-window",
};
const rowId = (threadId: string) => "meetings:" + fingerprint(threadId);

const Event = z.object({
  id: z.string().min(1).max(500),
  summary: z.string().nullish(),
  subject: z.string().nullish(),
  start: z.unknown(),
  end: z.unknown(),
  status: z.enum(["confirmed", "tentative"]).optional(),
  visibility: z.enum(["default", "public"]).optional(),
  eventType: z.literal("default").optional(),
  transparency: z.literal("opaque").optional(),
  sensitivity: z.literal("normal").optional(),
  isCancelled: z.literal(false).optional(),
  isAllDay: z.literal(false).optional(),
  showAs: z.enum(["busy", "tentative"]).optional(),
  type: z.enum(["singleInstance", "occurrence", "exception"]).optional(),
  isOrganizer: z.boolean().optional(),
  responseStatus: z
    .object({
      response: z.enum(["organizer", "accepted", "tentativelyAccepted", "notResponded", "none"]),
    })
    .optional(),
  attendees: z
    .array(
      z.object({
        self: z.boolean().optional(),
        resource: z.boolean().optional(),
        responseStatus: z.string().optional(),
        status: z.object({ response: z.string() }).optional(),
        type: z.string().optional(),
        emailAddress: z.object({ address: z.string() }).optional(),
      }),
    )
    .min(1)
    .max(500),
});

// Discard bodies, addresses and provider IDs immediately. Never put the title
// into a chat message, a generated draft or a model's evidence.
export function meetingWindow(source: Source, accountId: string, raw: unknown, now: number) {
  const { data } = z
    .object({
      successful: z.literal(true).optional(),
      error: z.null().optional(),
      data: z.unknown(),
    })
    .parse(raw);
  const page = z
    .record(z.string(), z.unknown())
    .parse(typeof data === "string" ? JSON.parse(z.string().max(1_500_000).parse(data)) : data);
  const rows = z
    .array(z.unknown())
    .max(50)
    .parse(source === "calendar" ? page.items : (page.value ?? page.events));
  return rows.flatMap((row): Meeting[] => {
    const e = Event.safeParse(row).data;
    if (!e) return [];
    const start = eventInstant(e.start),
      end = eventInstant(e.end);
    if (!(start > now && start < now + 48 * hour && end > start)) return [];
    if (source === "calendar") {
      if (
        !e.status ||
        e.attendees.some((a) => a.self && a.responseStatus === "declined") ||
        !e.attendees.some(
          (a) => !a.self && !a.resource && a.responseStatus && a.responseStatus !== "declined",
        )
      )
        return [];
    } else {
      if (!e.sensitivity || e.isCancelled !== false || e.isAllDay !== false || !e.responseStatus)
        return [];
      // Graph does not mark the owner's attendee row. With a single invitee,
      // an external organizer is the other participant.
      if (
        !e.attendees.some(
          (a) =>
            a.type !== "resource" && a.emailAddress?.address && a.status?.response !== "declined",
        )
      )
        return [];
    }
    const title = (source === "calendar" ? e.summary : e.subject)
      ?.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
      .trim()
      .slice(0, 150);
    if (
      !title ||
      /^(?:focus(?: time)?|tiempo de concentraci[oó]n|out of office|fuera de la oficina|working location|ubicaci[oó]n de trabajo|ooo)\b/i.test(
        title,
      )
    )
      return [];
    return [{ key: fingerprint([source, accountId, e.id]), title, start, end }];
  });
}

export function meetingOffers(meetings: Meeting[], now: number, zone: string): AssistanceOffer[] {
  const sorted = [...new Map(meetings.map((m) => [m.key, m])).values()]
    .filter((m) => m.start > now)
    .sort((a, b) => a.start - b.start || a.key.localeCompare(b.key));
  const clock = new Intl.DateTimeFormat("es", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const offers: AssistanceOffer[] = [];
  for (const [i, m] of sorted.entries()) {
    const other = sorted.find((n, j) => j !== i && n.start < m.end && m.start < n.end);
    const group = other ? [m, other] : [m];
    const id = "meeting:" + fingerprint(group.map((n) => n.key).sort());
    if (offers.some((o) => o.id === id)) continue;
    offers.push({
      id,
      kind: other ? "conflict" : "commitment",
      title: other ? `Se solapan «${m.title}» y «${other.title}».` : `Prepara «${m.title}».`,
      draft: other
        ? "Tengo otra reunión a esa hora. ¿Podemos buscar un horario que nos venga bien a todos?"
        : "Objetivo de la reunión: \nDecisiones pendientes: \nPreguntas para el equipo: ",
      due: new Date(Math.min(...group.map((n) => n.start))).toISOString(),
      sources: group.map((n) => ({
        id: "calendar:" + n.key,
        quote: `${clock.format(n.start)}–${clock.format(n.end)} · ${n.title}`,
        at: new Date(n.start).toISOString(),
      })),
      notBefore: null,
      laterUntil: null,
      useful: false,
    });
  }
  return offers;
}

async function live(db: Db, where: Prisma.RoutineWhereInput, now: Date) {
  if (!proactiveLooksEnabled() || !followUpsOn()) return null;
  const routine = await db.routine.findFirst({
    where: {
      ...where,
      active: true,
      createdByTokenName: PROACTIVE_LOOK_SOURCE,
      createdByTokenId: null,
      bot: { is: { archivedAt: null } },
      thread: { is: privateMain },
    },
    include: {
      bot: { select: { userId: true, spaceId: true, micoPreferences: true } },
      thread: { select: { userId: true, spaceId: true, botId: true } },
    },
  });
  if (!routine?.threadId || !managedRoutineTriggerValid(PROACTIVE_LOOK_SOURCE, routine))
    return null;
  const { userId, spaceId, botId, threadId, bot, thread } = routine;
  if (
    bot.userId !== userId ||
    bot.spaceId !== spaceId ||
    thread?.botId !== botId ||
    thread.userId !== userId ||
    thread.spaceId !== spaceId
  )
    return null;
  const setting = MicoOverrides.safeParse(bot.micoPreferences).data?.proactive;
  if (
    !setting?.enabled ||
    setting.creatingAt ||
    setting.pausedReason ||
    setting.eventFilter?.trim()
  )
    return null;
  const accounts = (setting.eventAccounts ?? []).flatMap<{ source: Source; accountId: string }>(
    ({ source, accountId }) =>
      source === "calendar" || source === "outlook_calendar" ? [{ source, accountId }] : [],
  );
  if (!accounts.length) return null;
  // Use the same active chat, owner, peer and topic permissions as private follow-ups.
  const session = await access(db, threadId, now);
  if (
    !session?.settings.commitment ||
    session.scope.botId !== botId ||
    session.scope.userId !== userId ||
    session.scope.spaceId !== spaceId
  )
    return null;
  return {
    routine,
    threadId,
    accounts,
    owner: { userId, spaceId, botId, threadId },
    binding: fingerprint([routine.id, userId, spaceId, botId, threadId, setting]),
  };
}

// Only the existing, due, managed wake-up may read. Nothing here starts a
// model turn, changes the routine's cursor or pushes a notification.
export async function wakeProactiveMeetings(
  deps: Parameters<typeof readProactiveCalendarWindow>[0],
  payload: { routineId: string; scheduledFor: string },
  now = new Date(),
) {
  const scheduled = new Date(payload.scheduledFor);
  if (!(scheduled <= now)) return;
  const where = { id: payload.routineId, nextRunAt: scheduled };
  const current = await live(deps.prisma, where, now);
  if (!current) return;
  const { routine, accounts, threadId, binding, owner } = current;
  const id = rowId(threadId);
  const previous = await deps.prisma.localMemoryReview.findFirst({
    where: { ...owner, ...rowKey, id },
    select: { result: true },
  });
  const cache = Cache.safeParse(previous?.result).data;
  if (cache?.binding === binding && cache.checked + interval > now.getTime()) return;
  const gate = await evaluateScheduledLook(
    deps.prisma,
    routine,
    routine.bot.micoPreferences,
    process.env,
    now,
    "event",
  );
  if (!gate.run) return;
  const unchanged = { ...where, updatedAt: routine.updatedAt };
  const consent = async () => {
    if ((await live(deps.prisma, unchanged, now))?.binding !== binding)
      throw Error("Calendar paused");
  };
  const calendars = await Promise.all(
    accounts.map(async ({ source, accountId }) => {
      try {
        const { raw, hash } = await readProactiveCalendarWindow(
          deps,
          routine,
          source,
          accountId,
          now,
          consent,
        );
        if (hash !== accountId) return [];
        return [
          { source, accountId, meetings: meetingWindow(source, accountId, raw, now.getTime()) },
        ];
      } catch {
        // Drop the previous projection on failure. Never log a provider response.
        return [];
      }
    }),
  );
  await withTransactionRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        if ((await live(tx, unchanged, now))?.binding !== binding) return;
        const latest = await tx.localMemoryReview.findFirst({
          where: { ...owner, ...rowKey, id },
          select: { result: true },
        });
        const prior = Cache.safeParse(latest?.result).data;
        if (prior && prior.checked >= now.getTime()) return;
        const result: Cache = {
          binding,
          checked: now.getTime(),
          calendars: [],
          history: activeFeedback(prior?.history ?? [], now.getTime()),
        };
        for (const calendar of calendars.flat()) {
          const grant = await proactiveEventAccount(tx, owner, calendar.source, calendar.accountId);
          if (grant?.hash === calendar.accountId) result.calendars.push(calendar);
        }
        if (latest) await tx.localMemoryReview.update({ where: { id }, data: { result } });
        else
          await tx.localMemoryReview.create({
            data: { ...owner, ...rowKey, id, idempotencyKey: id, chargedMicrounits: 0, result },
          });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
}

function activeFeedback(history: AssistanceEvent[], now: number) {
  return history.filter((h) => h.action === "stop" || h.at > now - 14 * 24 * hour);
}

export async function meetingFeedback(
  db: Db,
  { userId, spaceId }: Owner,
  view: AssistanceView,
  now: number,
  change?:
    | { kind: "rate"; id: string; action: "useful" | "dismiss" | "later" | "stop" }
    | { kind: "reset" },
) {
  if (
    change?.kind !== "reset" &&
    (!view.settings.enabled ||
      !view.settings.commitment ||
      !proactiveLooksEnabled() ||
      !followUpsOn())
  )
    return false;
  const owner = { userId, spaceId };
  const rows = await db.localMemoryReview.findMany({
    where: { ...owner, ...rowKey },
    select: { id: true, threadId: true, botId: true, result: true },
  });
  const meetings = new Map<string, Meeting>();
  const origins = new Map<string, { id: string; cache: Cache }>();
  const feedback: AssistanceEvent[] = [];
  for (const row of rows) {
    const cache = Cache.safeParse(row.result).data;
    if (!cache || row.id !== rowId(row.threadId)) continue;
    if (change?.kind === "reset") {
      cache.history = cache.history.filter((h) => h.action === "later");
      await db.localMemoryReview.update({ where: { id: row.id }, data: { result: cache } });
      continue;
    }
    feedback.push(...activeFeedback(cache.history, now));
    if (cache.checked + interval <= now) continue;
    const scope = { ...owner, botId: row.botId };
    const current = await live(db, { ...scope, threadId: row.threadId }, new Date(now));
    if (current?.binding !== cache.binding) continue;
    for (const calendar of cache.calendars) {
      const grant = await proactiveEventAccount(db, scope, calendar.source, calendar.accountId);
      if (grant?.hash !== calendar.accountId) continue;
      for (const m of calendar.meetings) {
        meetings.set(m.key, m);
        origins.set("calendar:" + m.key, { id: row.id, cache });
      }
    }
  }
  const history = [...feedback, ...view.history];
  const offers = meetingOffers([...meetings.values()], now, view.zone).filter((o) => {
    if (history.some((h) => h.kind === o.kind && h.action === "stop")) return false;
    const own = history.filter((h) => h.id === o.id);
    if (own.some((h) => h.action === "dismiss")) return false;
    o.useful = own.some((h) => h.action === "useful");
    const later = Math.max(...own.filter((h) => h.action === "later").map((h) => h.at));
    if (later + interval > now) o.laterUntil = later + interval;
    return true;
  });
  if (change?.kind === "rate") {
    const offer = offers.find((o) => o.id === change.id);
    if (!offer) return false;
    const origin = origins.get(offer.sources[0]!.id)!;
    origin.cache.history = activeFeedback(origin.cache.history, now).filter(
      (h) => h.id !== offer.id || h.action !== change.action,
    );
    origin.cache.history.push({ id: offer.id, kind: offer.kind, action: change.action, at: now });
    await db.localMemoryReview.update({ where: { id: origin.id }, data: { result: origin.cache } });
    return true;
  }
  view.history.push(...feedback);
  view.offers.push(...offers);
  return rows.length > 0;
}
