import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { MicoConversationSummary } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { Check, House, MessageCircle, MessageCircleQuestion, Plus } from "lucide-react";
import { formatShortRelativeTime } from "../lib/relative-time";
import { isPendingConversation, pendingConversations, sidebarConversationRows } from "../lib/sidebar-conversations";
import { type ConversationRow, conversationStatus } from "../lib/thread-tabs";
import { ThreadStatusMark } from "./ThreadStatusMark";

function ConversationLine({ row, active, compact = false, onOpen }: {
  row: ConversationRow; active: boolean; compact?: boolean; onOpen: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const status = conversationStatus(row);
  const name = row.title || t`New conversation`;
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

/** Pending rows shown under a Mico before "N more". */
const PENDING_SHOWN = 2;

/** A conversation that still asks something of the person, with "Done" where its age is. */
function PendingLine({ row, active, onOpen, onDone }: {
  row: ConversationRow; active: boolean; onOpen: (threadId: string) => void; onDone?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const waiting = conversationStatus(row) === "waiting";
  const name = row.title || t`New conversation`;
  const title = name.replace(/https?:\/\/\S+/g, "").trim() || name;
  return <div className="group/pending relative min-w-0">
    <Button size="sm" variant="ghost" data-sidebar-conversation={row.threadId} data-pending={waiting ? "waiting" : "unread"}
      aria-current={active ? "page" : undefined} title={name} onClick={() => onOpen(row.threadId)}
      className={`h-[34px] min-h-[34px] w-full min-w-0 justify-start gap-3 rounded-[10px] py-0 pe-11 ps-2 text-start aria-[current=page]:bg-sidebar-accent ${waiting ? "font-normal text-foreground/90" : "font-semibold text-foreground"}`}>
      <span className="flex w-9 shrink-0 justify-center">
        {waiting ? <MessageCircleQuestion size={14} className="text-warning" aria-label={t`Needs you`} />
          : <span role="img" aria-label={t`Unread`} className="size-2 rounded-full bg-unread" />}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm leading-[18px]" dir="auto">{title}</span>
    </Button>
    {row.updatedAt ? <time dateTime={row.updatedAt}
      className={`pointer-events-none absolute end-1 top-1/2 w-8 -translate-y-1/2 text-end text-xs tabular-nums text-muted-foreground ${onDone ? "group-hover/pending:invisible group-focus-within/pending:invisible pointer-coarse:invisible" : ""}`}>
      {formatShortRelativeTime(row.updatedAt)}</time> : null}
    {onDone && <Button size="icon-xs" variant="ghost" aria-label={t`Mark as done`} title={t`Mark as done`} data-pending-done={row.threadId}
      className="absolute end-1.5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground group-hover/pending:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      onClick={() => onDone(row.threadId)}><Check size={14} aria-hidden="true" /></Button>}
  </div>;
}

/** What a Mico still asks of the person, shown under its row without expanding it. */
export function PendingMicoConversations({ rows, activeThreadId, onOpen, onDone }: {
  rows: readonly ConversationRow[];
  activeThreadId?: string;
  onOpen: (threadId: string) => void;
  onDone?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const pending = pendingConversations(rows);
  const shown = all ? pending : pending.slice(0, PENDING_SHOWN);
  const more = pending.length - PENDING_SHOWN;
  if (!pending.length) return null;
  return <fieldset data-testid="sidebar-mico-pending" aria-label={t`Pending`} className="m-0 mb-1 flex min-w-0 flex-col gap-px border-0 p-0">
    {shown.map(row => <PendingLine key={row.threadId} row={row} active={row.threadId === activeThreadId} onOpen={onOpen} onDone={onDone} />)}
    {more > 0 && <Button size="xs" variant="ghost" className="h-7 self-start pe-2 ps-14 text-[13px] font-normal text-muted-foreground"
      aria-expanded={all} onClick={() => setAll(value => !value)}>
      {all ? t`Show less` : t`${more} more`}
    </Button>}
  </fieldset>;
}

/**
 * The conversations under an expanded Mico row: the main chat (with "New topic" on it) and three
 * conversations, with "Show N more" / "Show less". A click opens the conversation.
 */
export function SidebarMicoConversations({ rows, all, onToggleAll, activeThreadId, onOpen, onMain, onNew, onDone, loading = false }: {
  rows: readonly ConversationRow[];
  all: boolean;
  onToggleAll: () => void;
  activeThreadId?: string;
  onOpen: (threadId: string) => void;
  loading?: boolean;
  onMain?: () => void;
  onNew?: () => void;
  onDone?: (threadId: string) => void;
}) {
  const { t } = useLingui();
  const { shown, live, hidden, total } = sidebarConversationRows(rows, all, activeThreadId);
  return <fieldset data-testid="sidebar-mico-conversations" aria-label={t`Conversations`}
    className="m-0 flex min-w-0 flex-col gap-px border-0 p-0 pb-1">
    {onMain && <div className="group/main relative min-w-0">
      <Button size="sm" variant="ghost" className="h-[34px] min-h-[34px] w-full justify-start gap-3 rounded-[10px] py-0 pe-9 ps-2 text-sm font-normal text-foreground/75" onClick={onMain}>
        <span className="flex w-9 shrink-0 justify-center"><House size={16} className="text-muted-foreground" aria-hidden="true" /></span>{t`Main chat`}
      </Button>
      {onNew && <Button size="icon-xs" variant="ghost" aria-label={t`New topic`} title={t`New topic`}
        className="absolute end-0.5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/main:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        onClick={onNew}><Plus size={14} aria-hidden="true" /></Button>}
    </div>}
    {shown.map(row => isPendingConversation(row)
      ? <PendingLine key={row.threadId} row={row} active={row.threadId === activeThreadId} onOpen={onOpen} onDone={onDone} />
      : <ConversationLine key={row.threadId} row={row} active={row.threadId === activeThreadId} onOpen={onOpen} />)}
    {!total && (loading || !onNew) ? <p className="py-1 pe-2 ps-14 text-[13px] text-muted-foreground">{loading ? t`Loading…` : t`No conversations yet`}</p> : null}
    {hidden > 0 || all && total > live ? <Button size="xs" variant="ghost" className="self-start pe-2 ps-14 text-[13px] font-normal text-muted-foreground"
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
  const { shown: ranked, total } = sidebarConversationRows(rows, true);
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
