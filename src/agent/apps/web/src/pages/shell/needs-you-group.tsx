import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BotAvatar } from "@mycellios/ui-web";
import { ChevronDown, ChevronRight, EyeOff, Hand, MessageCircleQuestion, MessagesSquare, MonitorOff, TriangleAlert } from "lucide-react";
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
export function NeedsYouGroup({ activityEntries, groups, mobile = false, openSpaceChat, homeAlerts = [], openMicoPc, openModels, dismissedRunErrorIds, dismissRunErrors }: {
  activityEntries?: readonly NeedsYouEntry[];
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
  const [showFailures, setShowFailures] = useState(false);
  const [collapsed, toggle] = useSidebarSectionCollapsed("needs-you");
  // Not memoized: a PC crosses the one-day mark with no change in its alert, so every render
  // reads the clock again (the list is a few rows built from the roster already in memory).
  const entries = activityEntries ?? needsYouEntries([{
    bots: groups.flatMap(group => group.bots.flatMap(row => row.kind === "bot" ? [{
      id: row.chat.id, spaceId: row.chat.spaceId, name: row.chat.name, color: row.chat.color ?? "",
      status: row.chat.status ?? "idle", waitingTaskThreadId: row.chat.waitingTaskThreadId, conversations: row.chat.conversations,
      waitingQuestion: row.chat.waitingQuestion, waitingSince: row.chat.waitingSince, runErrorId: row.chat.runErrorId, failedWork: row.chat.failedWork,
    }] : [])),
  }], openMicoPc ? homeAlerts : [], Date.now(), dismissedRunErrorIds);
  if (!entries.length) return null;
  const onlyFailures = activityEntries || entries.length === 1 && entries[0]?.failureGroup;
  // A PC row is titled by the PC; the others by their Mico.
  const title = (entry: NeedsYouEntry) => entry.providerGroup ? t`${entry.count} Micos stopped by a model problem`
    : entry.action !== "move" ? entry.name
    : entry.homeName || t`A PC that has not connected recently`;
  // The question itself says what is needed; a card without one keeps the generic line.
  const describe = (entry: NeedsYouEntry) => entry.providerGroup ? t`Set backup models so they keep going when a provider fails.`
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
  return <section data-testid={activityEntries ? "activity-alerts" : "sidebar-needs-you"} aria-label={activityEntries ? t`Updates` : t`Needs you`} className="flex flex-col gap-0.5 pb-1">
    {onlyFailures ? null : <h2 className="px-1 pt-2">
      <button type="button" aria-expanded={!collapsed} data-testid="sidebar-needs-you-toggle" onClick={toggle}
        className={`group/section flex min-h-7 w-full items-center gap-1 rounded-md px-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "text-[13px] font-semibold text-muted-foreground" : "text-xs font-medium text-foreground"}`}>
        <span>{t`Needs you`}</span>
        <ChevronDown aria-hidden="true" size={13} className={`shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${collapsed ? "-rotate-90" : "opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100"}`} />
      </button>
    </h2>}
    {collapsed && !onlyFailures ? null : entries.map(entry => {
      const ActionIcon = actionIcon[entry.action];
      if (entry.failures) return <div key={entry.key}>
        <button type="button" data-needs-you="error" aria-expanded={showFailures}
          onClick={() => setShowFailures(value => !value)}
          className={`flex w-full items-center gap-2 rounded-md px-2.5 text-start font-medium hover:bg-accent ${mobile ? "min-h-11 text-[13px]" : "min-h-9 text-xs"}`}>
          <TriangleAlert aria-hidden size={14} className="shrink-0 text-muted-foreground" />
          {t`${entry.count} Micos with errors`}
          <ChevronDown aria-hidden size={14} className={`ms-auto shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${showFailures ? "rotate-180" : ""}`} />
        </button>
        {showFailures && <>
          <ul className={`ms-4 overflow-y-auto overscroll-contain border-s border-border ps-1 ${mobile ? "max-h-55" : "max-h-54"}`}>
            {entry.failures.map(failure => <li key={failure.key}>
              <button type="button" data-needs-you-bot={failure.botId}
                className={`flex w-full items-center gap-2 rounded-md px-2 text-start text-xs hover:bg-accent ${mobile ? "min-h-11" : "min-h-9"}`}
                onClick={() => openSpaceChat(failure.spaceId, needsYouPath(failure))}>
                <BotAvatar color={failure.color} identity={failure.botId} size={22} status={failure.status} />
                <span className="min-w-0 flex-1 truncate" dir="auto">{failure.name}</span>
                <span className="sr-only">{t`See error`}</span>
                <ChevronRight aria-hidden size={13} className="shrink-0 text-muted-foreground" />
              </button>
            </li>)}
          </ul>
          {dismissRunErrors && <button type="button" data-needs-you-clear onClick={() => {
            setShowFailures(false);
            dismissRunErrors(entry.runIds ?? []);
          }} className={`flex w-full items-center gap-2 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground ${mobile ? "min-h-11" : "min-h-9"}`}>
            <EyeOff aria-hidden size={14} />{t`Hide these alerts`}
          </button>}
        </>}
      </div>;
      return <button key={entry.key} type="button" data-needs-you={entry.action} data-needs-you-bot={entry.botId}
        aria-label={`${actionLabel(entry)}: ${title(entry)}. ${describe(entry)}`}
        className={`grid w-full grid-cols-[32px_minmax(0,1fr)] items-start gap-x-2 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${mobile ? "min-h-14" : "min-h-[52px]"}`}
        onClick={() => entry.providerGroup && openModels ? openModels()
          : entry.action === "move" && openMicoPc ? openMicoPc(entry.spaceId, entry.botId) : openSpaceChat(entry.spaceId, needsYouPath(entry))}>
        {entry.action === "move" || entry.providerGroup
          ? <span aria-hidden="true" className="flex size-7 shrink-0 justify-self-center items-center justify-center rounded-full bg-muted text-muted-foreground">{entry.providerGroup ? <TriangleAlert size={14} strokeWidth={2} /> : <MonitorOff size={14} strokeWidth={2} />}</span>
          : <BotAvatar color={entry.color} identity={entry.botId} size={28} status={entry.status} />}
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
          <span className="truncate text-[13px] font-semibold leading-5 text-foreground" dir="auto">{title(entry)}</span>
          {entry.since ? <time dateTime={entry.since} className="justify-self-end whitespace-nowrap text-[10.5px] text-muted-foreground">{formatRelativeTime(entry.since)}</time> : <span />}
          <span data-needs-you-preview className="line-clamp-2 break-words text-xs leading-4 text-muted-foreground" dir="auto">{describe(entry)}</span>
          <span aria-hidden="true" className="inline-flex h-[22px] items-center gap-1 self-end whitespace-nowrap rounded-full border border-border bg-background px-2 text-[11px] font-medium text-foreground">
            <ActionIcon size={12} strokeWidth={2} />{actionLabel(entry)}
          </span>
        </span>
      </button>;
    })}
  </section>;
}
