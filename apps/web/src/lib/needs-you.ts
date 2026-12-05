/**
 * The "Needs you" group at the top of the sidebar: Micos whose main chat waits for an answer or
 * a takeover, Micos with conversations that wait for the person, and PCs that have stayed away
 * long enough to need the person while their Micos depend on them. It is a shortcut list; the
 * rows stay in their folders and the saved order never changes.
 */
export type NeedsYouAction = "answer" | "takeover" | "review" | "move";

/**
 * How long a home PC must have been away before "Needs you" lists it when the server sends no
 * learned threshold (`alertAfter`, phase 3). Switching a PC off for the night is normal and must
 * not fill the list (specs/pc-away-work/spec.md, phase 0). A PC online reports at least every
 * 15 minutes, so this never lists one that is merely between reports.
 */
export const PC_AWAY_ALERT_MS = 24 * 60 * 60 * 1000;

export type NeedsYouEntry = Readonly<{
  key: string;
  botId: string;
  spaceId: string;
  name: string;
  color: string;
  status: string;
  action: NeedsYouAction;
  waitingTaskThreadId?: string;
  /** The question itself, for an answer entry whose card is an ordinary question. */
  question?: string;
  /** When the question or takeover started waiting. */
  since?: string;
  /** Waiting conversations, for a review entry; the Micos that depend on the PC, for a move entry. */
  count: number;
  /** The away PC's key, for a move entry: one entry per PC, led by its first Mico in the roster. */
  home?: string;
  /** The away PC's last reported name, for a move entry; null when it never reported one. */
  homeName?: string | null;
}>;

/**
 * A Mico whose work waits for its offline home PC (computer.homeAlerts). Older servers list every
 * Mico of an offline home, and only while another of the owner's PCs is online.
 */
export type NeedsYouHomeAlert = {
  botId: string; home: string; name: string | null; lastSeenAt: string | null;
  /** From when this PC needs the person, learned from its usual absences; older servers omit it. */
  alertAfter?: string;
};

/**
 * Whether an away home has been gone long enough to list: past the server's learned threshold
 * (its usual absence plus 2 h, as the pc_away push), else a day after it was last seen, or at
 * once when it never reported when it was last seen.
 */
function awayLongEnough({ lastSeenAt, alertAfter }: NeedsYouHomeAlert, now: number) {
  const after = alertAfter ? Date.parse(alertAfter) : Number.NaN;
  if (Number.isFinite(after)) return now >= after;
  if (!lastSeenAt) return true;
  const seen = Date.parse(lastSeenAt);
  return !Number.isFinite(seen) || now - seen >= PC_AWAY_ALERT_MS;
}

type NeedsYouBot = {
  id: string;
  spaceId: string;
  name: string;
  color: string;
  status: string;
  waitingTaskThreadId?: string;
  waitingQuestion?: string;
  waitingSince?: string;
  conversations?: { waiting: number } | null;
};

export function needsYouEntries(
  spaces: readonly { bots: readonly NeedsYouBot[] }[],
  homeAlerts: readonly NeedsYouHomeAlert[] = [],
  now = Date.now(),
): NeedsYouEntry[] {
  const entries: NeedsYouEntry[] = [];
  const seen = new Set<string>();
  const offline = new Map(homeAlerts.filter(alert => awayLongEnough(alert, now)).map(alert => [alert.botId, alert]));
  const pcs = new Map<string, NeedsYouEntry>();
  for (const space of spaces) {
    for (const bot of space.bots) {
      if (seen.has(bot.id)) continue;
      seen.add(bot.id);
      const base = { botId: bot.id, spaceId: bot.spaceId, name: bot.name, color: bot.color, status: bot.status };
      if (bot.status === "waiting_input") entries.push({ ...base, key: `${bot.id}:answer`, action: "answer", count: 0, waitingTaskThreadId: bot.waitingTaskThreadId,
        ...(bot.waitingQuestion ? { question: bot.waitingQuestion } : {}), ...(bot.waitingSince ? { since: bot.waitingSince } : {}) });
      else if (bot.status === "waiting_takeover") entries.push({ ...base, key: `${bot.id}:takeover`, action: "takeover", count: 0,
        ...(bot.waitingSince ? { since: bot.waitingSince } : {}) });
      const waiting = bot.conversations?.waiting ?? 0;
      if (waiting > 0) entries.push({ ...base, key: `${bot.id}:review`, action: "review", count: waiting });
      // One row per away PC, however many Micos live there: its first Mico opens the PC choice,
      // which offers to move the others waiting for that PC too.
      const home = offline.get(bot.id);
      if (!home) continue;
      const pc = pcs.get(home.home);
      if (pc) pcs.set(home.home, { ...pc, count: pc.count + 1 });
      else pcs.set(home.home, { ...base, key: `pc:${home.home}`, action: "move", count: 1,
        home: home.home, homeName: home.name, ...(home.lastSeenAt ? { since: home.lastSeenAt } : {}) });
    }
  }
  return [...entries, ...pcs.values()];
}

/** Where an entry's action leads: the chat with its question, or the main chat whose cards mirror the conversations. */
export function needsYouPath(entry: Pick<NeedsYouEntry, "botId" | "action" | "waitingTaskThreadId">): string {
  const base = `/app/${encodeURIComponent(entry.botId)}`;
  if (entry.action !== "answer") return base;
  const params = new URLSearchParams({ respond: "1" });
  if (entry.waitingTaskThreadId) params.set("task", entry.waitingTaskThreadId);
  return `${base}?${params}`;
}
