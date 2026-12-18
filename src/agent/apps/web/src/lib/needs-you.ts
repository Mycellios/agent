/**
 * The "Needs you" group at the top of the sidebar: Micos whose main chat waits for an answer or
 * a takeover, Micos with conversations that wait for the person, and PCs that have stayed away
 * long enough to need the person while their Micos depend on them, plus Micos whose last turn in
 * the main chat failed and was not dismissed. It is a shortcut list; the
 * rows stay in their folders and the saved order never changes.
 */
export type NeedsYouAction = "answer" | "takeover" | "review" | "move" | "error";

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
  /** Waiting conversations, for a review entry; the Micos that depend on the PC, for a move entry; failed turns, for an error entry. */
  count: number;
  /** The away PC's key, for a move entry: one entry per PC, led by its first Mico in the roster. */
  home?: string;
  /** The away PC's last reported name, for a move entry; null when it never reported one. */
  homeName?: string | null;
  /** The failure came from the model provider, so a backup model would have covered it. */
  providerFailure?: boolean;
  /** One row standing for several Micos stopped by provider failures; `count` is how many. */
  providerGroup?: boolean;
  /** The failed run this error entry stands for; a failure group lists all of them. */
  runIds?: readonly string[];
  /** One row standing for several Micos with failed turns; `count` is how many, `runIds` what it clears. */
  failureGroup?: boolean;
  failures?: readonly NeedsYouEntry[];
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
  /** The main chat's latest turn, when it failed (roster runErrorId). */
  runErrorId?: string | null;
  /** Failed turns in any of its chats that nothing replaced (roster failedWork). */
  failedWork?: { count: number; latestRunId: string; latestThreadId: string | null; providerFailure?: true } | null;
};

export function needsYouEntries(
  spaces: readonly { bots: readonly NeedsYouBot[] }[],
  homeAlerts: readonly NeedsYouHomeAlert[] = [],
  now = Date.now(),
  dismissedRunErrorIds: ReadonlySet<string> = new Set(),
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
      // A failed turn, in any of the Mico's chats, stops its work without a word anywhere else,
      // so it is listed until the person dismisses its error or a later turn replaces it.
      const failed = bot.failedWork;
      if (failed && !dismissedRunErrorIds.has(failed.latestRunId))
        entries.push({ ...base, key: `${bot.id}:error`, action: "error", count: failed.count, runIds: [failed.latestRunId],
          ...(failed.providerFailure ? { providerFailure: true } : {}),
          ...(failed.latestThreadId ? { waitingTaskThreadId: failed.latestThreadId } : {}) });
      else if (bot.runErrorId && !dismissedRunErrorIds.has(bot.runErrorId))
        entries.push({ ...base, key: `${bot.id}:error`, action: "error", count: 1, runIds: [bot.runErrorId] });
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
  return [...groupFailures(groupProviderFailures(entries)), ...pcs.values()];
}

/**
 * Several Micos stopped by their model provider share one cause and one fix, so they become one
 * row that leads to the backup models instead of a row of errors each. A single one stays as is.
 */
function groupProviderFailures(entries: NeedsYouEntry[]): NeedsYouEntry[] {
  const stopped = entries.filter(entry => entry.action === "error" && entry.providerFailure);
  const first = stopped[0];
  if (!first || stopped.length < 2) return entries;
  const group: NeedsYouEntry = { ...first, key: "provider-failures", count: stopped.length, providerGroup: true };
  delete (group as { waitingTaskThreadId?: string }).waitingTaskThreadId;
  const rest = entries.filter(entry => !stopped.includes(entry));
  return [group, ...rest];
}

/**
 * Failed turns that no backup model explains still need no row each: from two Micos up they become
 * one row that clears them all, so a long list of errors is never left for the person to dismiss
 * one by one. A single failure keeps its own row, which opens the error.
 */
function groupFailures(entries: NeedsYouEntry[]): NeedsYouEntry[] {
  const failed = entries.filter(entry => entry.action === "error" && !entry.providerGroup);
  const first = failed[0];
  if (!first || failed.length < 2) return entries;
  const group: NeedsYouEntry = { ...first, key: "failed-turns", count: failed.length, failureGroup: true, failures: failed,
    runIds: failed.flatMap(entry => entry.runIds ?? []) };
  delete (group as { waitingTaskThreadId?: string }).waitingTaskThreadId;
  const rest = entries.filter(entry => !failed.includes(entry));
  return [group, ...rest];
}

/** Where an entry's action leads: the chat with its question, or the main chat whose cards mirror the conversations. */
export function needsYouPath(entry: Pick<NeedsYouEntry, "botId" | "action" | "waitingTaskThreadId">): string {
  const base = `/app/${encodeURIComponent(entry.botId)}`;
  // A failure in a side conversation opens that conversation, where its error can be read.
  if (entry.action === "error" && entry.waitingTaskThreadId) return `${base}?${new URLSearchParams({ task: entry.waitingTaskThreadId })}`;
  if (entry.action !== "answer") return base;
  const params = new URLSearchParams({ respond: "1" });
  if (entry.waitingTaskThreadId) params.set("task", entry.waitingTaskThreadId);
  return `${base}?${params}`;
}
