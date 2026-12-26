import type { Bot, ProjectSummary, SideThread } from "@mycellios/contracts";
import { visibleTitle } from "../../lib/activity-feed";
import { conversationStatus, isClosedConversation, type ConversationStatus } from "../../lib/thread-tabs";

export const sections = ["waiting", "working", "recent", "archived"] as const;
export type AdeSection = typeof sections[number];
export type AdeRow = {
  bot: Bot;
  threadId: string;
  main: boolean;
  title: string;
  project?: string;
  updatedAt?: string;
  status: ConversationStatus | null;
  section: AdeSection;
};

function mainStatus(bot: Bot): ConversationStatus | null {
  // Roster alerts can refer to a side thread instead of the main chat.
  if (!bot.waitingTaskThreadId && ["waiting_input", "waiting_takeover"].includes(bot.status)) return "waiting";
  if (bot.status === "queued") return "queued";
  if (bot.status === "running" || bot.status === "leased") return "working";
  if (bot.status === "failed") return "failed";
  return bot.unread ? "unread" : null;
}

function sectionFor(status: ConversationStatus | null): AdeSection {
  if (status === "waiting") return "waiting";
  if (status === "working" || status === "queued") return "working";
  return "recent";
}

export function adeRows(bots: readonly Bot[], lists: readonly (SideThread[] | undefined)[],
  projects: readonly ProjectSummary[], mainTitle: string, untitled: string): AdeRow[] {
  const names = new Map(projects.map(project => [`project:${project.id}`, project.name]));
  const rows: AdeRow[] = [];
  const seen = new Set<string>();
  bots.forEach((bot, index) => {
    const status = mainStatus(bot);
    rows.push({ bot, threadId: bot.threadId, main: true, title: mainTitle, updatedAt: bot.updatedAt,
      status, section: sectionFor(status) });
    seen.add(bot.threadId);
    for (const thread of lists[index] ?? []) {
      if (thread.deleteAfter || seen.has(thread.threadId)) continue;
      seen.add(thread.threadId);
      const archived = isClosedConversation(thread) || thread.state === "closed";
      const mark = archived ? null : conversationStatus(thread);
      rows.push({ bot, threadId: thread.threadId, main: false, title: visibleTitle(thread.title) || untitled,
        project: names.get(thread.projectKey), updatedAt: thread.updatedAt ?? thread.createdAt,
        status: mark, section: archived ? "archived" : sectionFor(mark) });
    }
  });
  return rows.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

// Two independent lanes. A rejected or cancelled read must not block later Micos.
export function createAdeQueue() {
  const lanes = [Promise.resolve(), Promise.resolve()];
  let next = 0;
  return <T>(signal: AbortSignal, read: () => Promise<T>) => {
    const lane = next++ % lanes.length;
    const result = lanes[lane]!.then(() => {
      signal.throwIfAborted();
      return read();
    });
    lanes[lane] = result.then(() => {}, () => {});
    return result;
  };
}
