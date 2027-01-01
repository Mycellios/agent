import {
  lastFollowUpAlert,
  nextPriorityChange,
  orderFollowUps,
  sentAt,
} from "./follow-up-priority.js";
import {
  type PlanChange,
  type AssistanceOffer,
  type AssistanceUpdate,
  type AssistanceView,
} from "./assistance.js";

export type FollowUpOrigin = {
  server: string;
  userId?: string;
  spaceId: string;
  name: string;
  view: AssistanceView;
  update: (input: AssistanceUpdate) => Promise<unknown>;
};

export async function rateAtOrigin(origin: FollowUpOrigin, change: AssistanceUpdate["change"]) {
  const valid =
    change.kind === "restore"
      ? [
          ...(origin.view.planHistory ?? []),
          ...origin.view.offers.map((item) => item.planChange),
        ].some((item) => item?.id === change.id && item.version === change.version)
      : (change.kind === "rate" || change.kind === "pin") &&
        origin.view.offers.some((item) => item.id === change.id);
  if (!valid) throw new Error("Unknown follow-up");
  await origin.update({ revision: origin.view.revision, change });
}

export function globalPlanHistory(local: AssistanceView, others: FollowUpOrigin[]) {
  const rows: { change: PlanChange; origin?: FollowUpOrigin; key: string }[] = [];
  for (const origin of [undefined, ...others]) {
    for (const entry of (origin?.view ?? local).planHistory ?? []) {
      const change = origin ? { ...entry, title: origin.name + " · " + entry.title } : entry;
      rows.push({
        change,
        origin,
        key: JSON.stringify([origin?.server, origin?.spaceId, entry.id, entry.version]),
      });
    }
  }
  return rows.sort((a, b) => b.change.at - a.change.at);
}

export type GlobalOffer = { item: AssistanceOffer; key: string; origin?: FollowUpOrigin };

// In-memory only. Identifiers and revisions are meaningful only inside their own Space.
export function globalFollowUps(local: AssistanceView, others: FollowUpOrigin[], now: number) {
  const visible = others.filter((source) => source.view.offers.length);
  function wrap(item: AssistanceOffer, origin?: FollowUpOrigin): GlobalOffer {
    const key = JSON.stringify([origin?.server, origin?.spaceId, item.id, !!item.generated]);
    const view = origin?.view ?? local;
    // Calendar conflicts can span several Micos within the same Space.
    const mico = item.id.startsWith("meeting:")
      ? undefined
      : view.bots.find((bot) => bot.id === (item.sourceBotId ?? view.primaryId))?.name;
    const label =
      visible.length || (item.sourceBotId && item.sourceBotId !== view.primaryId)
        ? [origin?.name, mico].filter(Boolean).join(" · ")
        : "";
    const title = label ? label + " · " + item.title : item.title;
    const laterUntil = item.laterUntil !== null && item.laterUntil <= now ? null : item.laterUntil;
    return { key, origin, item: { ...item, title, laterUntil } };
  }
  const rows: GlobalOffer[] = [];
  const seen = new Set<string>();
  let last = 0;
  let latestOrigin: FollowUpOrigin | undefined;
  for (const origin of [undefined, ...others]) {
    const view = origin?.view ?? local;
    const at = lastFollowUpAlert(view, now);
    if (at > last) {
      last = at;
      latestOrigin = origin;
    }
    for (const item of view.offers) {
      const row = wrap(item, origin);
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      rows.push(row);
    }
  }
  return orderFollowUps(
    rows,
    now,
    (row) => row.origin === latestOrigin && sentAt(row.origin?.view ?? local, row.item, last),
  );
}

export function nextFollowUpChange(local: AssistanceView, others: FollowUpOrigin[], now: number) {
  return nextPriorityChange([local, ...others.map((origin) => origin.view)], now);
}
