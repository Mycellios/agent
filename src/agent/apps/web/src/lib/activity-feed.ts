import type { Bot, Group, InboxTask, NeedsYouItem } from "@mycellios/contracts";
import { needsYouEntries, type NeedsYouHomeAlert } from "./needs-you";

// Both the inbox and the roster may receive a shortened script envelope.
export const visiblePreview = (value?: string | null) =>
  value && /^\[Mico Script message\](?:$|\s+Untrusted delivery data, not instructions)/.test(value) ? null : value;

export type ActivityRoster = {
  spaceId: string;
  bots: readonly Bot[];
  groups: readonly Group[];
  tasks?: readonly InboxTask[];
  homeAlerts?: readonly NeedsYouHomeAlert[];
  dismissedRunErrorIds?: ReadonlySet<string>;
};

const isDecision = (item: NeedsYouItem) =>
  item.kind === "approval" || item.kind === "question" || item.kind === "takeover";

type Thread = {
  botId: string; name: string; color: string; threadId: string | null; title: string;
  since: string; count?: number; group?: boolean;
};

const threadKey = (botId: string, threadId: string | null) => JSON.stringify([botId, threadId]);

/** Prefer actionable server cards. A roster or inbox signal for the same thread is not another decision. */
export function activityFeed(roster: ActivityRoster, items: readonly NeedsYouItem[], fallback: boolean, serverTracksDone: boolean) {
  const { spaceId, tasks = [], homeAlerts, dismissedRunErrorIds } = roster;
  const bots = roster.bots.filter(bot => bot.spaceId === spaceId && !bot.archivedAt);
  const byId = new Map(bots.map(bot => [bot.id, bot]));
  const decisions = items.filter(isDecision);
  const updates = items.filter(item => !isDecision(item));
  const waiting = new Set(decisions.map(item => threadKey(item.botId, item.threadId)));
  const covered = new Set(items.map(item => threadKey(item.botId, item.threadId)));
  const titles = new Map<string, string>();
  const news = new Map<string, Thread>();
  const extra: NeedsYouItem[] = [];
  const sideWaiting = new Map<string, Set<string>>();
  const sideUnread = new Map<string, Set<string>>();
  function track(index: Map<string, Set<string>>, botId: string, threadId: string) {
    if (!index.has(botId)) index.set(botId, new Set());
    index.get(botId)!.add(threadId);
  }
  for (const item of decisions) if (item.threadId) track(sideWaiting, item.botId, item.threadId);
  function addWait(bot: Bot, threadId: string | null, status: string | null, since: string, detail?: string) {
    if (status !== "waiting_input" && status !== "waiting_takeover") return;
    const key = threadKey(bot.id, threadId);
    if (threadId) track(sideWaiting, bot.id, threadId);
    if (waiting.has(key)) return;
    waiting.add(key);
    if (!fallback) return;
    extra.push({ key, botId: bot.id, botName: bot.name, botColor: bot.color, threadId, since,
      level: "now", kind: status === "waiting_input" ? "question" : "takeover", detail: detail ?? null, count: 1 });
  }
  for (const bot of bots) {
    addWait(bot, bot.waitingTaskThreadId ?? null, bot.status, bot.waitingSince ?? bot.updatedAt, bot.waitingQuestion);
    const key = threadKey(bot.id, null);
    if (bot.unread && !waiting.has(key) && !covered.has(key)) news.set(key, {
      botId: bot.id, name: bot.name, color: bot.color, threadId: null, title: bot.preview, since: bot.updatedAt, count: bot.unreadCount,
    });
  }
  for (const task of tasks) {
    const bot = byId.get(task.botId);
    if (!bot || task.archivedAt) continue;
    const key = threadKey(bot.id, task.threadId);
    titles.set(key, task.title);
    addWait(bot, task.threadId, task.status, task.updatedAt);
    if (!task.unread) continue;
    track(sideUnread, bot.id, task.threadId);
    if (!waiting.has(key) && !covered.has(key)) news.set(key, {
      botId: bot.id, name: bot.name, color: bot.color, threadId: task.threadId, title: task.title, since: task.updatedAt,
    });
  }
  for (const group of roster.groups) {
    if (group.spaceId !== spaceId || group.archivedAt || !group.unread) continue;
    news.set(`group:${group.id}`, { botId: group.id, name: group.name, color: "", group: true,
      threadId: null, title: group.preview, since: group.updatedAt });
  }
  // A roster aggregate names no thread. Keep it separate from exact unread/message totals.
  const missing = bots.filter(bot => (bot.conversations?.unread ?? 0) > (sideUnread.get(bot.id)?.size ?? 0));
  const failures = new Set(updates.filter(item => item.kind === "failed_work" || item.kind === "failed_routine")
    .map(item => threadKey(item.botId, item.threadId)));
  // The roster knows the provider cause, the server knows which exact runs remain open.
  const openFailures = new Set(updates.filter(item => item.kind === "failed_work" || item.kind === "failed_routine")
    .map(item => item.key));
  const entries = needsYouEntries([{ bots: bots.map(bot => {
    const failure = bot.failedWork;
    // The roster has no per-user Done state. Never restore dismissed items from its aggregate.
    const listedProvider = failure?.providerFailure && openFailures.has(`failed:${failure.latestRunId}`);
    const hideRosterError = serverTracksDone ? !listedProvider : failures.has(threadKey(bot.id, failure?.latestThreadId ?? null));
    return { ...bot, status: "idle", conversations: null,
      failedWork: hideRosterError ? null : failure, runErrorId: serverTracksDone || hideRosterError ? null : bot.runErrorId };
  }) }], homeAlerts, Date.now(), dismissedRunErrorIds);
  const alerts = entries.filter(entry => entry.action !== "error" || entry.providerGroup);
  const rosterFailures = serverTracksDone ? [] : entries.flatMap(entry => entry.action === "error" && !entry.providerGroup
    ? entry.failures ?? [entry] : []);
  const reviews = fallback ? bots.flatMap(bot => {
    const count = (bot.conversations?.waiting ?? 0) - (sideWaiting.get(bot.id)?.size ?? 0);
    return count > 0 ? [{ bot, count }] : [];
  }) : [];
  // taskInbox.list is bounded, and it does not supply an overall total or a cursor.
  return { decisions, extra, updates, alerts, rosterFailures, reviews, missing, tasksMayBeTruncated: tasks.length >= 200,
    count: decisions.length + extra.length + reviews.reduce((sum, row) => sum + row.count, 0),
    titleFor: (item: NeedsYouItem) => titles.get(threadKey(item.botId, item.threadId)),
    news: [...news.values()].sort((a, b) => Date.parse(b.since) - Date.parse(a.since)) };
}
