import type { AssistanceOffer, AssistanceView } from "./assistance.js";

const hour = 3_600_000;

export function recentAlert(at: number | undefined, now: number): at is number {
  return at !== undefined && Number.isSafeInteger(at) && at > 0 && at <= now && at > now - hour;
}

// An absent or dismissed row must not revive the preceding alert.
export function lastFollowUpAlert(view: AssistanceView, now: number) {
  let last = 0;
  const consider = (at?: number) => {
    if (recentAlert(at, now)) last = Math.max(last, at);
  };
  consider(view.lastAlertAt);
  for (const event of view.history) if (event.action === "sent") consider(event.at);
  for (const offer of view.offers) consider(offer.alertAt);
  return last;
}

export function sentAt(view: AssistanceView, offer: AssistanceOffer, at: number) {
  return (
    at > 0 &&
    (offer.alertAt === at ||
      view.history.some(
        (event) =>
          event.action === "sent" &&
          event.id === offer.id &&
          event.kind === offer.kind &&
          event.at === at,
      ))
  );
}

type Row = { item: AssistanceOffer; origin?: { server: string } };

export function orderFollowUps<T extends Row>(
  rows: T[],
  now: number,
  promoted: (row: T) => boolean,
) {
  const later: T[] = [];
  const ranked = rows.flatMap((row) => {
    const item = row.item;
    // Older mobile payloads omit unset date fields. Reject malformed supplied dates.
    const start = item.notBefore == null ? 0 : Date.parse(item.notBefore);
    const due = item.due == null ? null : Date.parse(item.due);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(item.laterUntil ?? 0) ||
      (due !== null && !Number.isFinite(due))
    )
      return [];
    if (start > now || (item.laterUntil ?? 0) > now) {
      later.push(row);
      return [];
    }
    return [
      {
        row,
        priority: promoted(row) ? 0 : item.pinned ? 1 : 2,
        group: due === null ? 2 : due >= now ? 0 : 1,
        time: due === null ? 0 : due >= now ? due : -due,
        topic: item.kind === "idea" ? 2 : item.kind === "goal" ? 1 : 0,
      },
    ];
  });
  const compare = (a: (typeof ranked)[number], b: (typeof ranked)[number]) =>
    a.priority - b.priority || a.group - b.group || a.time - b.time || a.topic - b.topic;
  ranked.sort(compare);
  const ordered: T[] = [];
  // Each host gets one turn per round within an exact tie, in server order.
  for (let i = 0; i < ranked.length; ) {
    const first = ranked[i]!;
    const counts = new Map<string, number>();
    const rounds: T[][] = [];
    do {
      const { row } = ranked[i++]!;
      const host = row.origin?.server ?? "";
      const round = counts.get(host) ?? 0;
      rounds[round] ??= [];
      rounds[round].push(row);
      counts.set(host, round + 1);
    } while (i < ranked.length && compare(first, ranked[i]!) === 0);
    for (const round of rounds) ordered.push(...round);
  }
  return { first: ordered.slice(0, 3), more: ordered.slice(3), later };
}

export function nextPriorityChange(views: AssistanceView[], now: number) {
  let next = Infinity;
  let latest = 0;
  const consider = (at: number) => {
    if (at > now && at < next) next = at;
  };
  for (const view of views) {
    latest = Math.max(latest, lastFollowUpAlert(view, now));
    for (const item of view.offers) {
      if (item.notBefore) consider(Date.parse(item.notBefore));
      if (item.laterUntil) consider(item.laterUntil);
      if (item.due) consider(Date.parse(item.due) + 1);
    }
  }
  if (latest) consider(latest + hour);
  return Number.isFinite(next) ? next : undefined;
}
