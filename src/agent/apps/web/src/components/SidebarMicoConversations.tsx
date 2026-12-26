import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { MicoConversationSummary } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { House, LoaderCircle, MessageCircle, MessageCircleQuestion, Pause, Play, Plus, Square, X } from "lucide-react";
import { visibleTitle } from "../lib/activity-feed";
import { formatShortRelativeTime } from "../lib/relative-time";
import type { Delegation } from "../lib/running-delegations";
import { openConversations } from "../lib/sidebar-conversations";
import { type ConversationRow, conversationStatus, pickerConversations } from "../lib/thread-tabs";
import { ThreadStatusMark } from "./ThreadStatusMark";

function ConversationLine({ row, active, compact = false, onOpen }: {
  row: ConversationRow; active: boolean; compact?: boolean; onOpen: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const status = conversationStatus(row);
  const name = visibleTitle(row.title) || t`New conversation`;
  // A pasted address says nothing in a narrow list; the full title stays on hover.
  const title = name.replace(/https?:\/\/\S+/g, "").trim() || name;
  const mark = status ? <ThreadStatusMark status={status} /> : <MessageCircle size={compact ? 13 : 16} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  return <Button size="sm" variant="ghost" data-sidebar-conversation={row.threadId} aria-current={active ? "page" : undefined}
    className={`w-full min-w-0 justify-start rounded-[10px] py-0 text-start font-normal aria-[current=page]:bg-sidebar-accent ${compact ? "h-7 min-h-7 gap-2 px-1.5" : "h-[34px] min-h-[34px] gap-3 pe-2 ps-2"} ${status === "unread" ? "text-foreground" : "text-foreground/75"}`}
    title={row.updatedAt ? `${name} · ${formatShortRelativeTime(row.updatedAt)}` : name} onClick={() => onOpen(row.threadId)}>
    {/* The icon column is as wide as the Mico's avatar, so titles line up with its name. */}
    {compact ? mark : <span className="flex w-9 shrink-0 justify-center">{mark}</span>}
    <span className={`min-w-0 flex-1 truncate ${compact ? "text-[13px]" : "text-sm leading-[18px]"}`} dir="auto">{title}</span>
  </Button>;
}

/** An open conversation under a Mico, with "Close tab" where its age is. */
function OpenLine({ row, active, onOpen, onClose }: {
  row: ConversationRow; active: boolean; onOpen: (threadId: string) => void; onClose?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const status = conversationStatus(row);
  const waiting = status === "waiting";
  // A conversation that waits for the person stays until they answer.
  const close = waiting ? undefined : onClose;
  const name = visibleTitle(row.title) || t`New conversation`;
  const title = name.replace(/https?:\/\/\S+/g, "").trim() || name;
  return <div className="group/open relative min-w-0">
    <Button size="sm" variant="ghost" data-sidebar-conversation={row.threadId}
      aria-current={active ? "page" : undefined} title={name} onClick={() => onOpen(row.threadId)}
      className={`h-[30px] min-h-[30px] w-full min-w-0 justify-start gap-3 rounded-[10px] py-0 pe-11 ps-2 text-start font-normal aria-[current=page]:bg-sidebar-accent ${status === "unread" ? "text-foreground" : "text-foreground/65"}`}>
      <span className="flex w-9 shrink-0 justify-center">
        {waiting ? <MessageCircleQuestion size={14} className="text-muted-foreground" aria-label={t`Needs you`} />
          : status ? <ThreadStatusMark status={status} />
          : <MessageCircle size={14} className="text-muted-foreground" aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] leading-[17px]" dir="auto">{title}</span>
    </Button>
    {row.updatedAt ? <time dateTime={row.updatedAt}
      className={`pointer-events-none absolute end-1 top-1/2 w-8 -translate-y-1/2 text-end text-xs tabular-nums text-muted-foreground ${close ? "group-hover/open:invisible group-focus-within/open:invisible pointer-coarse:invisible" : ""}`}>
      {formatShortRelativeTime(row.updatedAt)}</time> : null}
    {close && <Button size="icon-xs" variant="ghost" aria-label={t`Close tab`} title={t`Close tab`} data-close-conversation={row.threadId}
      className="absolute end-1.5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground group-hover/open:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      onClick={() => close(row.threadId)}><X size={14} aria-hidden="true" /></Button>}
  </div>;
}

const WAITS_FOR_PERSON = new Set(["waiting_input", "waiting_takeover"]);

function DelegationLine({ row, onOpen, onControl }: {
  row: Delegation;
  onOpen: () => void;
  onControl: (row: Delegation, action: "pause" | "resume" | "cancel") => Promise<void>;
}) {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const stopped = row.status === "paused";
  const title = row.title || t`Delegated task`;
  const act = (action: "pause" | "resume" | "cancel") => {
    setBusy(true);
    setFailed(false);
    void onControl(row, action).catch(() => setFailed(true)).finally(() => setBusy(false));
  };
  const actions = stopped
    ? [...(row.paused ? [{ action: "resume" as const, label: t`Resume`, Icon: Play }] : []),
      { action: "cancel" as const, label: t`Cancel task`, Icon: X }]
    : [{ action: "pause" as const, label: t`Stop`, Icon: Square }];
  return <div className="group/work relative min-w-0">
    <Button size="sm" variant="ghost" data-sidebar-delegation={row.taskId} onClick={onOpen}
      title={failed ? t`The list could not be updated. Try again.` : title}
      className={`h-[30px] min-h-[30px] w-full min-w-0 justify-start gap-3 rounded-[10px] py-0 ps-2 text-start font-normal text-foreground/65 ${actions.length > 1 ? "pe-16" : "pe-11"}`}>
      <span className="flex w-9 shrink-0 justify-center">
        {stopped ? <Pause size={14} className="text-muted-foreground" aria-label={t`Stopped`} />
          : WAITS_FOR_PERSON.has(row.status) ? <MessageCircleQuestion size={14} className="text-muted-foreground" aria-label={t`Needs you`} />
          : <LoaderCircle size={14} className={`text-muted-foreground ${row.status === "running" ? "motion-safe:animate-spin" : ""}`} aria-label={t`Working`} />}
      </span>
      <span className={`min-w-0 flex-1 truncate text-[13px] leading-[17px] ${failed ? "text-destructive" : ""}`} dir="auto">{title}</span>
    </Button>
    <div className="absolute end-1.5 top-1/2 flex -translate-y-1/2 opacity-0 group-hover/work:opacity-100 group-focus-within/work:opacity-100 pointer-coarse:opacity-100">
      {actions.map(({ action, label, Icon }) => <Button key={action} size="icon-xs" variant="ghost" aria-label={label} title={label}
        disabled={busy} className="size-6 text-muted-foreground hover:bg-background hover:text-foreground" onClick={() => act(action)}>
        <Icon size={13} aria-hidden="true" /></Button>)}
    </div>
  </div>;
}

/** The delegated work a Mico is doing, under its row, with Stop on hover. */
export function MicoDelegations({ rows, onOpen, onControl }: {
  rows: readonly Delegation[];
  onOpen: (threadId?: string) => void;
  onControl: (row: Delegation, action: "pause" | "resume" | "cancel") => Promise<void>;
}) {
  const { t } = useLingui();
  if (!rows.length) return null;
  return <fieldset data-testid="sidebar-mico-delegations" aria-label={t`Delegated work`} className="m-0 -mt-1 mb-2 flex min-w-0 flex-col border-0 p-0 ps-4">
    {rows.map(row => <DelegationLine key={row.taskId} row={row} onOpen={() => onOpen(row.threadId)} onControl={onControl} />)}
  </fieldset>;
}

function MainChatLine({ active, onMain, onNew }: {
  active: boolean;
  onMain: () => void;
  onNew?: () => void;
}) {
  const { t } = useLingui();
  return <div className="group/main relative min-w-0">
    <Button size="sm" variant="ghost" aria-current={active ? "page" : undefined} className="aria-[current=page]:bg-sidebar-accent h-[30px] min-h-[30px] w-full justify-start gap-3 rounded-[10px] py-0 pe-9 ps-2 text-[13px] font-normal text-foreground/65" onClick={onMain}>
      <span className="flex w-9 shrink-0 justify-center"><House size={16} className="text-muted-foreground" aria-hidden="true" /></span><span className="min-w-0 truncate">{t`Main chat`}</span>
    </Button>
    {onNew && <Button size="icon-xs" variant="ghost" aria-label={t`New topic`} title={t`New topic`}
      className="absolute end-0.5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/main:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      onClick={onNew}><Plus size={14} aria-hidden="true" /></Button>}
  </div>;
}

/** A Mico's open tabs and what waits for the person, under its row without expanding it. */
export function OpenMicoConversations({ rows, tabIds, onMain, mainActive = false, activeThreadId, onOpen, onClose }: {
  rows: readonly ConversationRow[];
  tabIds: readonly string[];
  onMain?: () => void;
  mainActive?: boolean;
  activeThreadId?: string;
  onOpen: (threadId: string) => void;
  onClose?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const { shown, older } = openConversations(rows, tabIds, { all, activeThreadId });
  if (!shown.length && !older) return null;
  return <fieldset data-testid="sidebar-mico-open" aria-label={t`Conversations`} className="m-0 -mt-1 mb-2 flex min-w-0 flex-col border-0 p-0 ps-4">
    {onMain && <MainChatLine active={mainActive} onMain={onMain} />}
    {shown.map(row => <OpenLine key={row.threadId} row={row} active={row.threadId === activeThreadId} onOpen={onOpen} onClose={onClose} />)}
    {(older > 0 || all) && <Button size="xs" variant="ghost" className="h-7 self-start pe-2 ps-14 text-[13px] font-normal text-muted-foreground"
      aria-expanded={all} onClick={() => setAll(value => !value)}>
      {all ? t`Show less` : t`${older} more`}
    </Button>}
  </fieldset>;
}

/**
 * The conversations under an expanded Mico row: the main chat (with "New topic" on it), the open
 * tabs and what waits for the person, with "View all" for the rest.
 */
export function SidebarMicoConversations({ rows, tabIds = [], all, onToggleAll, activeThreadId, onOpen, onMain, mainActive = false, onNew, onClose, loading = false }: {
  rows: readonly ConversationRow[];
  tabIds?: readonly string[];
  mainActive?: boolean;
  all: boolean;
  onToggleAll: () => void;
  activeThreadId?: string;
  onOpen: (threadId: string) => void;
  loading?: boolean;
  onMain?: () => void;
  onNew?: () => void;
  onClose?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const tabs = new Set(tabIds);
  const open = pickerConversations(rows).open;
  const total = open.length;
  const listed = openConversations(rows, tabIds, { all: true }).shown;
  const shown = all ? [...listed, ...open.filter(row => !listed.includes(row))] : listed;
  return <fieldset data-testid="sidebar-mico-conversations" aria-label={t`Conversations`}
    className="m-0 -mt-1 mb-2 flex min-w-0 flex-col border-0 p-0 ps-4">
    {onMain && <MainChatLine active={mainActive} onMain={onMain} onNew={onNew} />}
    {shown.map(row => <OpenLine key={row.threadId} row={row} active={row.threadId === activeThreadId} onOpen={onOpen}
      onClose={tabs.has(row.threadId) ? onClose : undefined} />)}
    {!total && (loading || !onNew) ? <p className="py-1 pe-2 ps-14 text-[13px] text-muted-foreground">{loading ? t`Loading…` : t`No conversations yet`}</p> : null}
    {total > listed.length ? <Button size="xs" variant="ghost" className="self-start pe-2 ps-14 text-[13px] font-normal text-muted-foreground"
      aria-expanded={all} onClick={onToggleAll}>
      {all ? t`Show less` : t`View all (${total})`}
    </Button> : null}
  </fieldset>;
}

/**
 * The conversation part of a Mico's hover card: only what is already loaded (a hover never
 * reads anything new and never marks anything read), else the roster's summary.
 */
export function HoverConversations({ rows, summary, onOpen }: {
  rows: readonly ConversationRow[];
  summary?: MicoConversationSummary | null;
  onOpen: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const ranked = pickerConversations(rows).open;
  const total = ranked.length;
  const shown = ranked.slice(0, 6);
  if (!total && !summary?.open) return null;
  const open = total || summary?.open || 0;
  const count = summary?.waiting ?? 0;
  const unread = summary?.unread ?? 0;
  return <div data-testid="hover-conversations" className="mt-1 flex min-w-0 flex-col gap-0.5 border-t border-border pt-1.5">
    <p className="text-[11px] font-medium text-muted-foreground">{t`Conversations: ${open}`}</p>
    {shown.length ? shown.map(row => <ConversationLine key={row.threadId} row={row} active={false} compact onOpen={onOpen} />)
      : <p className="text-xs text-muted-foreground">
        {count ? t`Waiting for you: ${count}` : unread ? t`New replies in conversations` : t`Expand the row to see them`}
      </p>}
  </div>;
}
