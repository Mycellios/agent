import { useLingui } from "@lingui/react/macro";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@mycellios/ui-web";
import {
  ArrowUpNarrowWide, Bot, Check, CheckCheck, ChevronLeft, ChevronRight, CircleDot, Clock, Folder, Hourglass, GripVertical, ListFilter, LoaderCircle, MessagesSquare,
  Rows3, Users, type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { setGeneralPreferences, useGeneralPreferences } from "../../lib/general-preferences";
import type { SidebarChatOrder } from "../../lib/sidebar-chat-order";
import {
  EMPTY_SIDEBAR_FILTER, type SidebarFilter, sidebarFilterActive, toggleSidebarFilter, useSidebarFilter, writeSidebarFilter,
} from "../../lib/sidebar-filter";
import { AdeSidebar, type AdeSource, useAdeRows } from "./ade-sidebar";

/** One option row: an icon, the label and a check while it is on. Filters and the sort share it. */
function Option({ selected, label, icon: Icon, onClick, children }: {
  selected: boolean; label: string; icon: LucideIcon; onClick: () => void; children?: ReactNode;
}) {
  return <button type="button" aria-pressed={selected} aria-label={label} onClick={onClick}
    className="flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-start text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted aria-pressed:font-medium motion-reduce:transition-none">
    <Icon size={15} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate" dir="auto">{children ?? label}</span>
    <Check size={14} strokeWidth={2.2} aria-hidden="true" className={`shrink-0 text-foreground ${selected ? "" : "invisible"}`} />
  </button>;
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="flex flex-col py-1">
    <div className="flex min-h-6 items-center justify-between gap-2 px-2 pb-0.5">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {action}
    </div>
    {children}
  </section>;
}

/** A row that opens another view of the same menu. */
function Drill({ label, icon: Icon, value, onClick }: { label: string; icon: LucideIcon; value?: ReactNode; onClick: () => void }) {
  return <button type="button" onClick={onClick}
    className="flex h-8 w-full min-w-0 shrink-0 items-center gap-2.5 rounded-md px-2 text-start text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted motion-reduce:transition-none">
    <Icon size={15} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-muted-foreground" />
    <span className="flex-1 whitespace-nowrap">{label}</span>
    {value !== undefined ? <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">{value}</span> : null}
    <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted-foreground rtl:rotate-180" />
  </button>;
}

const separator = <div className="mx-2 my-1 h-px shrink-0 bg-border" />;

function ConversationEntries({ source, onView }: { source: AdeSource; onView: (view: View) => void }) {
  const { t } = useLingui();
  const { rows, reads } = useAdeRows(source);
  const loading = reads.some(read => read.isPending);
  const count = (section: "waiting" | "working") => loading ? "…" : rows.filter(row => row.section === section).length;
  return <>
    <Drill label={t`Waiting for you`} icon={Hourglass} value={count("waiting")} onClick={() => onView("waiting")} />
    <Drill label={t`In progress`} icon={LoaderCircle} value={count("working")} onClick={() => onView("working")} />
    <Drill label={t`All conversations`} icon={MessagesSquare} onClick={() => onView("all")} />
  </>;
}

type View = "menu" | "waiting" | "working" | "all" | "folders" | "sort";

/** A folder path reads as its own name, with the folders above it quieter. */
function FolderLabel({ path }: { path: string }) {
  const parts = path.split(" · ");
  const name = parts.pop();
  return <>{parts.length ? <span className="text-muted-foreground">{parts.join(" · ")} · </span> : null}{name}</>;
}

/**
 * The sidebar's view menu: filters (Micos, groups, unread, working, folders), how chats are
 * sorted, and Mark all as read. Filters and sort are saved on this device and never change
 * folders, pins or the manual order.
 */
export function SidebarViewMenu({ folders, onMarkAllRead, hasUnread, mobile = false, conversations }: {
  folders: readonly { id: string; path: string }[];
  onMarkAllRead: () => Promise<void> | void;
  hasUnread: boolean;
  mobile?: boolean;
  /** Lists conversations by status from the same menu. */
  conversations?: AdeSource;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>("menu");
  const filter = useSidebarFilter();
  const { sidebarChatOrder } = useGeneralPreferences();
  const active = sidebarFilterActive(filter);
  const toggle = <K extends keyof SidebarFilter>(key: K, value: SidebarFilter[K][number]) =>
    writeSidebarFilter(toggleSidebarFilter(filter, key, value));
  const orders: Array<{ value: SidebarChatOrder; label: string; icon: LucideIcon }> = [
    { value: "inbox", label: t`Conversations`, icon: MessagesSquare },
    { value: "manual", label: t`Manual`, icon: GripVertical },
    { value: "recent", label: t`Recent activity`, icon: Clock },
    { value: "unread-first", label: t`Unread first`, icon: ArrowUpNarrowWide },
    { value: "unread-group", label: t`Group unread`, icon: Rows3 },
  ];
  const clear = active
    ? <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => writeSidebarFilter(EMPTY_SIDEBAR_FILTER)}>{t`Clear filters`}</button>
    : null;
  const titles: Record<Exclude<View, "menu">, string> = {
    waiting: t`Waiting for you`, working: t`In progress`, all: t`All conversations`, folders: t`Folders`, sort: t`Sort chats`,
  };
  const listing = view === "waiting" || view === "working" || view === "all";
  // The Unread tab beside the menu already offers this filter.
  const unreadRow = !conversations || filter.states.includes("unread");
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setView("menu"); }}>
    <PopoverTrigger render={<Button variant="ghost" size="icon-sm" />} data-testid="sidebar-view-menu"
      aria-label={active ? t`Filter and sort chats, filters on` : t`Filter and sort chats`}
      className={`app-no-drag relative shrink-0 text-muted-foreground ${mobile ? "size-10" : "size-7"}`}>
      <ListFilter size={mobile ? 18 : 15} strokeWidth={1.8} aria-hidden="true" />
      {active ? <span aria-hidden="true" data-sidebar-filter-on className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" /> : null}
    </PopoverTrigger>
    <PopoverContent align="end" aria-label={t`Filter and sort chats`}
      className={`app-no-drag max-h-[min(70dvh,var(--available-height))] max-w-[calc(100vw-24px)] gap-0 overflow-y-auto p-1 ${listing ? "w-72" : "w-60"}`}>
      {view !== "menu" ? <button type="button" onClick={() => setView("menu")} aria-label={t`Back`}
        className="mb-1 flex h-8 w-full shrink-0 items-center gap-1.5 rounded-md px-1.5 text-start text-sm font-medium outline-none hover:bg-muted focus-visible:bg-muted">
        <ChevronLeft size={15} aria-hidden="true" className="text-muted-foreground rtl:rotate-180" />{titles[view]}
      </button> : null}
      {listing && conversations ? <AdeSidebar {...conversations} section={view === "all" ? undefined : view} onSelect={() => setOpen(false)} /> : null}
      {view === "folders" ? folders.map(folder => <Option key={folder.id} selected={filter.folders.includes(folder.id)} label={folder.path}
        icon={Folder} onClick={() => toggle("folders", folder.id)}><FolderLabel path={folder.path} /></Option>) : null}
      {view === "sort" ? <div role="group" aria-label={t`Sort chats`} className="flex flex-col">
        {orders.map(order => <Option key={order.value} selected={sidebarChatOrder === order.value} label={order.label} icon={order.icon}
          onClick={() => { try { setGeneralPreferences({ sidebarChatOrder: order.value }); } catch { /* Settings explain storage failures. */ } }} />)}
      </div> : null}
      {view === "menu" ? <>
        {conversations ? <><ConversationEntries source={conversations} onView={setView} />{separator}</> : null}
        <Section title={t`Show`} action={clear}>
          <Option selected={!active} label={t`All chats`} icon={MessagesSquare} onClick={() => writeSidebarFilter(EMPTY_SIDEBAR_FILTER)} />
          <Option selected={filter.kinds.includes("bot")} label={t`Micos`} icon={Bot} onClick={() => toggle("kinds", "bot")} />
          <Option selected={filter.kinds.includes("group")} label={t`Groups`} icon={Users} onClick={() => toggle("kinds", "group")} />
          {unreadRow ? <Option selected={filter.states.includes("unread")} label={t`Unread`} icon={CircleDot} onClick={() => toggle("states", "unread")} /> : null}
          <Option selected={filter.states.includes("working")} label={t`Working`} icon={LoaderCircle} onClick={() => toggle("states", "working")} />
          {folders.length ? <Drill label={t`Folders`} icon={Folder} value={filter.folders.length || undefined} onClick={() => setView("folders")} /> : null}
          <Drill label={t`Sort chats`} icon={ArrowUpNarrowWide} value={orders.find(order => order.value === sidebarChatOrder)?.label} onClick={() => setView("sort")} />
        </Section>
        {separator}
        <Button size="sm" variant="ghost" className="h-8 w-full shrink-0 justify-start gap-2.5 px-2 font-normal"
          disabled={!hasUnread || busy}
          onClick={() => {
            setBusy(true);
            void Promise.resolve(onMarkAllRead()).finally(() => { setBusy(false); setOpen(false); });
          }}>
          <CheckCheck size={15} strokeWidth={1.8} aria-hidden="true" className="text-muted-foreground" />{t`Mark all as read`}
        </Button>
      </> : null}
    </PopoverContent>
  </Popover>;
}
