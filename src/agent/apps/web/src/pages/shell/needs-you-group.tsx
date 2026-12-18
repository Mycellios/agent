import { useLingui } from "@lingui/react/macro";
import { BotAvatar } from "@mycellios/ui-web";
import { ChevronDown, Hand, MessageCircleQuestion, MessagesSquare, MonitorOff, TriangleAlert } from "lucide-react";
import { type NeedsYouEntry, type NeedsYouHomeAlert, needsYouEntries, needsYouPath } from "../../lib/needs-you";
import { formatRelativeTime } from "../../lib/relative-time";
import { useSidebarSectionCollapsed } from "../../lib/sidebar-sections";

type RosterRow = {
  kind: "bot" | "group";
  chat: { id: string; spaceId: string; name: string; color?: string; status?: string; waitingTaskThreadId?: string;
    waitingQuestion?: string; waitingSince?: string; conversations?: { waiting: number } | null; runErrorId?: string | null;
    failedWork?: { count: number; latestRunId: string; latestThreadId: string | null; providerFailure?: true } | null };
};

/**
 * "Needs you", at the top of the sidebar only while something waits: Micos whose main chat asks
 * a question or a takeover, Micos with conversations that wait, and one row per PC that has been
 * away for a day (or never reported) while its Micos' work waits for it. Each row leads to the place to
 * act; the chats also stay where they are in their folders. A PC row opens its first Mico's PC
 * choice, which can move the others too; nothing moves by itself.
 */
export function NeedsYouGroup({ groups, mobile = false, openSpaceChat, homeAlerts = [], openMicoPc, openModels, dismissedRunErrorIds, dismissRunErrors }: {
  groups: readonly { bots: readonly RosterRow[] }[];
  mobile?: boolean;
  openSpaceChat: (spaceId: string, path: string) => void;
  /** This Space's Micos whose work waits for their offline home PC (computer.homeAlerts); listed per PC once away longer than usual (else a day). */
  homeAlerts?: readonly NeedsYouHomeAlert[];
  openMicoPc?: (spaceId: string, botId: string) => void;
  /** Opens Settings → Models, where backup models are set; several provider failures lead there. */
  openModels?: () => void;
  /** Failed turns the person already dismissed; they no longer need them. */
  dismissedRunErrorIds?: ReadonlySet<string>;
  /** Dismisses failed turns in bulk; the row that groups several failures clears them all with it. */
  dismissRunErrors?: (runIds: readonly string[]) => void;
}) {
  const { t } = useLingui();
  const [collapsed, toggle] = useSidebarSectionCollapsed("needs-you");
  // Not memoized: a PC crosses the one-day mark with no change in its alert, so every render
  // reads the clock again (the list is a few rows built from the roster already in memory).
  const entries = needsYouEntries([{
    bots: groups.flatMap(group => group.bots.flatMap(row => row.kind === "bot" ? [{
      id: row.chat.id, spaceId: row.chat.spaceId, name: row.chat.name, color: row.chat.color ?? "",
      status: row.chat.status ?? "idle", waitingTaskThreadId: row.chat.waitingTaskThreadId, conversations: row.chat.conversations,
      waitingQuestion: row.chat.waitingQuestion, waitingSince: row.chat.waitingSince, runErrorId: row.chat.runErrorId, failedWork: row.chat.failedWork,
    }] : [])),
  }], openMicoPc ? homeAlerts : [], Date.now(), dismissedRunErrorIds);
  if (!entries.length) return null;
  // A PC row is titled by the PC; the others by their Mico.
  const title = (entry: NeedsYouEntry) => entry.failureGroup ? t`${entry.count} Micos had failed turns`
    : entry.providerGroup ? t`${entry.count} Micos stopped by a model problem`
    : entry.action !== "move" ? entry.name
    : entry.homeName || t`A PC that has not connected recently`;
  // The question itself says what is needed; a card without one keeps the generic line.
  const describe = (entry: NeedsYouEntry) => entry.failureGroup ? t`They stop being listed here once cleared, and each chat keeps its history.`
    : entry.providerGroup ? t`Set backup models so they keep going when a provider fails.`
    : entry.question ? entry.question
    : entry.action === "answer" ? t`Waiting for your answer`
    : entry.action === "takeover" ? t`Waiting for you to take over`
    : entry.action === "error" ? (entry.count > 1 ? t`${entry.count} turns failed` : t`A turn failed`)
    : entry.action === "move" ? (entry.count > 1 ? t`${entry.count} Micos depend on it. Turn it on or move them.`
      : t`One Mico depends on it. Turn it on or move it.`)
    : entry.count > 1 ? t`${entry.count} conversations wait for you` : t`A conversation waits for you`;
  const actionLabel = (entry: NeedsYouEntry) => entry.providerGroup ? t`Set backups` : entry.action === "answer" ? t`Answer`
    : entry.action === "takeover" ? t`Take over`
    : entry.action === "move" ? t`Move` : entry.action === "error" ? t`See error` : t`Review`;
  const actionIcon = { answer: MessageCircleQuestion, takeover: Hand, review: MessagesSquare, move: MonitorOff, error: TriangleAlert };
  return <section data-testid="sidebar-needs-you" aria-label={t`Needs you`} className="flex flex-col gap-0.5 pb-1">
    <h2 className="px-1 pt-2">
      <button type="button" aria-expanded={!collapsed} data-testid="sidebar-needs-you-toggle" onClick={toggle}
        className={`group/section flex min-h-7 w-full items-center gap-1 rounded-md px-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "text-[13px] font-semibold text-muted-foreground" : "text-xs font-medium text-foreground"}`}>
        <span>{t`Needs you`}</span>
        <span className="rounded-full bg-muted px-1.5 text-[10.5px] font-medium leading-4 text-foreground tabular-nums">{entries.length}</span>
        <ChevronDown aria-hidden="true" size={13} className={`shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${collapsed ? "-rotate-90" : "opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100"}`} />
      </button>
    </h2>
    {collapsed ? null : entries.map(entry => {
      const ActionIcon = actionIcon[entry.action];
      // The row that groups failed turns opens the first affected Mico; only its own "Clear all"
      // button dismisses them, so a click anywhere else never discards the errors unseen.
      const clearable = entry.failureGroup && dismissRunErrors;
      const row = <button key={clearable ? undefined : entry.key} type="button" data-needs-you={entry.action} data-needs-you-bot={entry.botId}
        aria-label={`${actionLabel(entry)}: ${title(entry)}. ${describe(entry)}`}
        className={`flex w-full items-start gap-2 rounded-lg px-2.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "min-h-12 py-1.5" : "min-h-10 py-1"}`}
        onClick={() => entry.providerGroup && openModels ? openModels()
          : entry.action === "move" && openMicoPc ? openMicoPc(entry.spaceId, entry.botId) : openSpaceChat(entry.spaceId, needsYouPath(entry))}>
        {entry.action === "move" || entry.providerGroup || entry.failureGroup
          ? <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">{entry.providerGroup || entry.failureGroup ? <TriangleAlert size={14} strokeWidth={2} /> : <MonitorOff size={14} strokeWidth={2} />}</span>
          : <BotAvatar color={entry.color} identity={entry.botId} size={28} status={entry.status} />}
        <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-body2 font-medium text-foreground" dir="auto">{title(entry)}</span>
            {entry.since ? <time dateTime={entry.since} className="shrink-0 text-[10.5px] text-muted-foreground">{formatRelativeTime(entry.since)}</time> : null}
          </span>
          <span aria-hidden="true" className={`inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10.5px] font-medium leading-4 text-foreground ${clearable ? "invisible" : ""}`}>
            <ActionIcon size={12} strokeWidth={2} />{clearable ? t`Clear all` : actionLabel(entry)}
          </span>
          <span data-needs-you-preview className="col-span-2 line-clamp-2 break-words text-xs leading-4 text-muted-foreground" dir="auto">{describe(entry)}</span>
        </span>
      </button>;
      if (!clearable) return row;
      return <div key={entry.key} className="relative">
        {row}
        <button type="button" data-needs-you-clear aria-label={t`Clear all`} onClick={() => dismissRunErrors(entry.runIds ?? [])}
          className={`absolute end-2.5 inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10.5px] font-medium leading-4 text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "top-1.5" : "top-1"}`}>
          <ActionIcon size={12} strokeWidth={2} />{t`Clear all`}
        </button>
      </div>;
    })}
  </section>;
}
