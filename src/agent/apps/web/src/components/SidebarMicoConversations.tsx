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

// The first icon sits under the Mico's name (8px inset + 32px avatar + 12px gap).
const childList = "m-0 ms-11 mb-1 flex min-w-0 flex-col gap-1 border-0 p-0";
const childButton = "h-6 min-h-6 min-w-0 justify-start gap-1.5 rounded-md border-0 px-2 py-0 text-start text-xs leading-4 pointer-coarse:h-11 pointer-coarse:min-h-11";
const moreButton = `${childButton} w-full ps-7 font-normal text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-accent`;
const childAction = "size-6 text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground group-hover/child:opacity-100 group-focus-within/child:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100 motion-reduce:transition-none";

function HoverLine({ row, onOpen }: {
  row: ConversationRow; onOpen: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const status = conversationStatus(row);
  const name = visibleTitle(row.title) || t`New conversation`;
  const title = name.replace(/https?:\/\/\S+/g, "").trim() || name;
  return <Button size="sm" variant="ghost" data-sidebar-conversation={row.threadId}
    className={`h-7 min-h-7 w-full min-w-0 justify-start gap-2 rounded-[10px] px-1.5 py-0 text-start font-normal ${status === "unread" ? "text-foreground" : "text-foreground/75"}`}
    title={row.updatedAt ? `${name} · ${formatShortRelativeTime(row.updatedAt)}` : name} onClick={() => onOpen(row.threadId)}>
    {status ? <ThreadStatusMark status={status} /> : <MessageCircle size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />}
    <span className="min-w-0 flex-1 truncate text-[13px]" dir="auto">{title}</span>
  </Button>;
}

/** An open conversation under a Mico, with "Close tab" where its age is. */
function OpenLine({ row, active, currentRef, onOpen, onClose }: {
  currentRef?: (node: HTMLElement | null) => void;
  row: ConversationRow; active: boolean; onOpen: (threadId: string) => void; onClose?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const status = conversationStatus(row);
  const waiting = status === "waiting";
  // A conversation that waits for the person stays until they answer.
  const close = waiting ? undefined : onClose;
  const name = visibleTitle(row.title) || t`New conversation`;
  const title = name.replace(/https?:\/\/\S+/g, "").trim() || name;
  return <div className="group/child relative min-w-0">
    <Button size="sm" variant="ghost" data-sidebar-conversation={row.threadId}
      ref={active ? currentRef : undefined} data-roster-active={active ? "true" : undefined}
      aria-current={active ? "page" : undefined} title={name} onClick={() => onOpen(row.threadId)}
      className={`${childButton} w-full aria-[current=page]:bg-sidebar-accent ${active || row.unread ? "font-semibold text-foreground" : "font-normal text-foreground/75"} ${close ? "pointer-coarse:pe-11" : ""}`}>
      {status ? <ThreadStatusMark status={status} /> : <MessageCircle className="size-3.5 text-muted-foreground" aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate" dir="auto">{title}</span>
      {row.updatedAt ? <time dateTime={row.updatedAt}
        className={`shrink-0 whitespace-nowrap text-end text-[11px] font-normal tabular-nums text-muted-foreground ${close ? "min-w-6 group-hover/child:invisible group-focus-within/child:invisible pointer-coarse:hidden" : ""}`}>
        {formatShortRelativeTime(row.updatedAt)}</time> : close ? <span className="w-6 shrink-0 pointer-coarse:hidden" /> : null}
    </Button>
    {close && <Button size="icon-xs" variant="ghost" aria-label={t`Close tab`} title={t`Close tab`} data-close-conversation={row.threadId}
      className={`${childAction} absolute end-0 top-0`}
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
  return <div className="group/child flex min-w-0 items-center">
    <Button size="sm" variant="ghost" data-sidebar-delegation={row.taskId} onClick={onOpen}
      title={failed ? t`The list could not be updated. Try again.` : title}
      className={`${childButton} flex-1 font-normal text-foreground/75`}>
      {stopped ? <Pause size={14} className="text-muted-foreground" aria-label={t`Stopped`} />
        : WAITS_FOR_PERSON.has(row.status) ? <MessageCircleQuestion size={14} className="text-muted-foreground" aria-label={t`Needs you`} />
        : <LoaderCircle size={14} className={`text-muted-foreground ${row.status === "running" ? "motion-safe:animate-spin" : ""}`} aria-label={t`Working`} />}
      <span className={`min-w-0 flex-1 truncate ${failed ? "text-destructive" : ""}`} dir="auto">{title}</span>
    </Button>
    <div className="flex shrink-0">
      {actions.map(({ action, label, Icon }) => <Button key={action} size="icon-xs" variant="ghost" aria-label={label} title={label}
        disabled={busy} className={childAction} onClick={() => act(action)}>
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
  return <fieldset data-testid="sidebar-mico-delegations" aria-label={t`Delegated work`} className={childList}>
    {rows.map(row => <DelegationLine key={row.taskId} row={row} onOpen={() => onOpen(row.threadId)} onControl={onControl} />)}
  </fieldset>;
}

/** A Mico's open tabs and what waits for the person, under its row without expanding it. */
export function OpenMicoConversations({ rows, tabIds, activeThreadId, currentRef, onOpen, onClose }: {
  rows: readonly ConversationRow[];
  tabIds: readonly string[];
  activeThreadId?: string;
  currentRef?: (node: HTMLElement | null) => void;
  onOpen: (threadId: string) => void;
  onClose?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const { shown, older } = openConversations(rows, tabIds, { all, activeThreadId });
  if (!shown.length && !older) return null;
  return <fieldset data-testid="sidebar-mico-open" aria-label={t`Conversations`} className={childList}>
    {shown.map(row => <OpenLine key={row.threadId} row={row} active={row.threadId === activeThreadId} currentRef={currentRef} onOpen={onOpen} onClose={onClose} />)}
    {(older > 0 || all) && <Button size="xs" variant="ghost" className={moreButton}
      aria-expanded={all} onClick={() => setAll(value => !value)}>
      <span className="truncate">{all ? t`Show less` : t`${older} more`}</span>
    </Button>}
  </fieldset>;
}

/**
 * The conversations under an expanded Mico row: the main chat (with "New topic" on it), the open
 * tabs and what waits for the person, with "View all" for the rest.
 */
export function SidebarMicoConversations({ rows, tabIds = [], all, onToggleAll, activeThreadId, currentRef, onOpen, onMain, onNew, onClose, loading = false }: {
  rows: readonly ConversationRow[];
  tabIds?: readonly string[];
  all: boolean;
  onToggleAll: () => void;
  activeThreadId?: string;
  currentRef?: (node: HTMLElement | null) => void;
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
    className={childList}>
    {onMain && <div className="group/child flex min-w-0 items-center">
      <Button size="sm" variant="ghost" className={`${childButton} flex-1 font-normal text-foreground/75`} onClick={onMain}>
        <House className="size-3.5 text-muted-foreground" aria-hidden="true" /><span className="truncate">{t`Main chat`}</span>
      </Button>
      {onNew && <Button size="icon-xs" variant="ghost" aria-label={t`New topic`} title={t`New topic`}
        className={childAction}
        onClick={onNew}><Plus size={14} aria-hidden="true" /></Button>}
    </div>}
    {shown.map(row => <OpenLine key={row.threadId} row={row} active={row.threadId === activeThreadId} currentRef={currentRef} onOpen={onOpen}
      onClose={tabs.has(row.threadId) ? onClose : undefined} />)}
    {!total && (loading || !onNew) ? <p className="py-1 pe-2 ps-7 text-xs text-muted-foreground">{loading ? t`Loading…` : t`No conversations yet`}</p> : null}
    {total > listed.length ? <Button size="xs" variant="ghost" className={moreButton}
      aria-expanded={all} onClick={onToggleAll}>
      <span className="truncate">{all ? t`Show less` : t`View all (${total})`}</span>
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
    {shown.length ? shown.map(row => <HoverLine key={row.threadId} row={row} onOpen={onOpen} />)
      : <p className="text-xs text-muted-foreground">
        {count ? t`Waiting for you: ${count}` : unread ? t`New replies in conversations` : t`Expand the row to see them`}
      </p>}
  </div>;
}
