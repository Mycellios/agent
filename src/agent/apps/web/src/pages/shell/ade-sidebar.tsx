import { useLingui } from "@lingui/react/macro";
import type { AdeResult, Bot, ProjectSummary, SideThread } from "@mycellios/contracts";
import { BotAvatar, Button, InputGroup, InputGroupAddon, InputGroupInput } from "@mycellios/ui-web";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Search } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ThreadStatusMark } from "../../components/ThreadStatusMark";
import { formatRelativeTime } from "../../lib/relative-time";
import { rpcForSpace } from "../../lib/rpc";
import { adeRows, createAdeQueue, sections, type AdeRow, type AdeSection } from "./ade-conversations";

const pageSize = 40;
type GroupView = { collapsed: boolean; limit: number };
type AdeView = { scope: string; query: string; groups: Partial<Record<AdeSection, GroupView>> };
const AdeViewContext = createContext<[AdeView | null, (view: AdeView) => void] | null>(null);

type FileDraft = { file: string; original: AdeResult; text: string };
export const AdeDrafts = createContext<Map<string, FileDraft> | null>(null);

// The review workspace remounts per thread. Keep only the current Space's controls in memory.
export function AdeViewProvider({ children }: { children: ReactNode }) {
  const state = useState<AdeView | null>(null);
  const [drafts] = useState(() => new Map<string, FileDraft>());
  return <AdeDrafts.Provider value={drafts}>
    <AdeViewContext.Provider value={state}>{children}</AdeViewContext.Provider>
  </AdeDrafts.Provider>;
}

function AdeGroup({ title, rows, active, search, bare = false, onSelect, view, onChange }: {
  title: string; rows: AdeRow[]; active?: AdeRow; search: boolean; bare?: boolean; onSelect: (row: AdeRow) => void;
  view?: GroupView; onChange: (view: GroupView) => void;
}) {
  const { t } = useLingui();
  const { collapsed, limit } = view ?? { collapsed: rows[0]?.section === "archived" && !active, limit: pageSize };
  const open = bare || search || !collapsed;
  const visible = rows.slice(0, limit);
  if (active && rows.includes(active) && !visible.includes(active)) visible.push(active);
  const hidden = rows.length - visible.length;
  return <section>
    {!bare && <Button variant="ghost" size="sm" aria-expanded={open} disabled={search}
      className="mt-2 w-full justify-start gap-1 px-2 text-xs text-muted-foreground disabled:opacity-100"
      onClick={() => onChange({ collapsed: !collapsed, limit })}>
      <ChevronDown size={13} className={open ? "" : "-rotate-90"} />{title}
      <span className="ms-auto tabular-nums">{rows.length}</span>
    </Button>}
    {open && visible.map(row => <Button key={row.threadId} variant="ghost" size="sm"
      aria-current={active === row ? "page" : undefined} data-ade-thread={row.threadId}
      className="h-auto min-h-12 w-full justify-start rounded-lg px-2 py-1.5 text-start font-normal aria-[current=page]:bg-sidebar-accent"
      onClick={() => onSelect(row)}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          {row.status && <ThreadStatusMark status={row.status} />}
          <span dir="auto" className="min-w-0 truncate text-[13px] font-medium" title={row.title}>{row.title}</span>
          {row.updatedAt && <time className="ms-auto shrink-0 text-[11px] text-muted-foreground" dateTime={row.updatedAt}>{formatRelativeTime(row.updatedAt)}</time>}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <BotAvatar color={row.bot.color} identity={row.bot.id} size={16} />
          <span className="truncate">{[row.bot.name, row.project].filter(Boolean).join(" · ")}</span>
        </span>
      </span>
    </Button>)}
    {open && hidden > 0 && <Button size="xs" variant="ghost" onClick={() => onChange({ collapsed, limit: limit + pageSize })}>{t`Show ${hidden} more`}</Button>}
  </section>;
}

export type AdeSource = {
  userId: string; spaceId: string; bots: Bot[]; projects: ProjectSummary[];
  activeBotId?: string; activeThreadId?: string; onOpen: (spaceId: string, path: string) => void;
};

/** Every conversation of the Space's Micos. Reads only while something that shows them is mounted. */
export function useAdeRows({ userId, spaceId, bots, projects }: AdeSource) {
  const { t } = useLingui();
  const client = useQueryClient();
  const [queue] = useState(createAdeQueue);
  const scoped = bots.filter(bot => bot.spaceId === spaceId && !bot.archivedAt);
  const reads = useQueries({ queries: scoped.map(bot => ({
    queryKey: ["ade-conversations", userId, spaceId, bot.id, bot.conversations?.revision],
    placeholderData: () => client.getQueryCache()
      .findAll({ queryKey: ["ade-conversations", userId, spaceId, bot.id] })
      .filter(entry => entry.state.data !== undefined)
      .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0]?.state.data as SideThread[] | undefined,
    queryFn: ({ signal }: { signal: AbortSignal }) => queue(signal, () =>
      rpcForSpace(spaceId).development.list({ botId: bot.id }, { signal })),
    retry: false, refetchOnMount: true, refetchOnWindowFocus: true, staleTime: 15_000, gcTime: 60_000,
  })) });
  const rows = adeRows(scoped, reads.map(read => read.isError ? undefined : read.data), projects, t`Main chat`, t`New conversation`);
  return { rows, reads };
}

export function AdeSidebar({ section: only, onSelect, ...source }: AdeSource & { section?: AdeSection; onSelect?: () => void }) {
  const { userId, spaceId, activeBotId, activeThreadId, onOpen } = source;
  const { t } = useLingui();
  const context = useContext(AdeViewContext);
  if (!context) throw new Error("AdeSidebar requires AdeViewProvider");
  const [saved, setView] = context;
  const scope = JSON.stringify([userId, spaceId]);
  const view: AdeView = saved?.scope === scope ? saved : { scope, query: "", groups: {} };
  const query = only ? "" : view.query;
  const setQuery = (query: string) => setView({ ...view, query });
  const { rows, reads } = useAdeRows(source);
  const active = rows.find(row => row.bot.id === activeBotId && (activeThreadId ? row.threadId === activeThreadId : row.main));
  const term = query.trim().toLowerCase();
  const filtered = rows.filter(row => [row.title, row.project, row.bot.name].some(value => value?.toLowerCase().includes(term)));
  const labels: Record<AdeSection, string> = {
    waiting: t`Waiting for you`, working: t`In progress`, recent: t`Recent`, archived: t`Archived conversations`,
  };
  const failed = reads.filter(read => read.isError);
  function select(row: AdeRow) {
    onSelect?.();
    if (row === active) return;
    onOpen(spaceId, `/app/${encodeURIComponent(row.bot.id)}${row.main ? "" : `?task=${encodeURIComponent(row.threadId)}`}`);
  }
  return <>
    {!only && <InputGroup className="h-8 shrink-0 rounded-full">
      <InputGroupAddon><Search size={15} aria-hidden="true" /></InputGroupAddon>
      <InputGroupInput type="search" aria-label={t`Search`} placeholder={t`Search`} value={query}
        onChange={event => setQuery(event.target.value)} />
    </InputGroup>}
    {(only ? [only] : sections).map(section => {
      const group = filtered.filter(row => row.section === section);
      return group.length ? <AdeGroup key={section} title={labels[section]} rows={group} search={!!term} bare={!!only}
        view={view.groups[section]} onChange={groupView => setView({ ...view, groups: { ...view.groups, [section]: groupView } })}
        active={active?.section === section ? active : undefined} onSelect={select} /> : null;
    })}
    {reads.some(read => read.isPending) ? <p className="p-2 text-xs text-muted-foreground">{t`Loading…`}</p>
      : !filtered.some(row => !only || row.section === only) && <p className="p-2 text-xs text-muted-foreground">{t`No results`}</p>}
    {failed.length > 0 && <div className="p-2 text-xs text-muted-foreground">{t`Could not load all conversations.`}
      <Button variant="ghost" size="xs" onClick={() => failed.forEach(read => void read.refetch())}>{t`Retry`}</Button>
    </div>}
  </>;
}
