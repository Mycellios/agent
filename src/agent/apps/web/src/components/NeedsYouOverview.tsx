import { useLingui } from "@lingui/react/macro";
import {
  NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX, type NeedsYouAction, type NeedsYouItem, type NeedsYouList,
} from "@mycellios/contracts";
import { BotAvatar, Button, Disclosure } from "@mycellios/ui-web";
import { needsYouPath } from "../lib/needs-you";
import { activityFeed, visiblePreview, type ActivityRoster } from "../lib/activity-feed";
import { IconTooltip } from "./IconTooltip";
import { NeedsYouGroup } from "../pages/shell/needs-you-group";
import { PendingAnswer } from "./PendingAnswer";
import { createSpaceRpc } from "../lib/rpc";
import { ArrowLeft, Bell, Check, Users, X, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatRelativeTime } from "../lib/relative-time";
import type { RpcClient } from "../lib/rpc";

/** While the list is offered, how often it is read again (only while the page is visible). */
const NEEDS_YOU_POLL_MS = 60_000;
/** After a failed read: the first retry, doubled each time up to the normal interval. */
const NEEDS_YOU_RETRY_MS = 5_000;
/** A read follows at most this many pages after the first to rebuild what the person opened. */
const NEEDS_YOU_REFRESH_PAGES = 5;
/** The most items a read rebuilds: the first page and the pages after it, each at most a full page. */
const NEEDS_YOU_EXTENT_MAX = NEEDS_YOU_PAGE_MAX * (NEEDS_YOU_REFRESH_PAGES + 1);

/** `update` is used only when the server says it takes it (`actions`). */
type NeedsYouClient = { needsYou: Pick<RpcClient["needsYou"], "list"> & Partial<Pick<RpcClient["needsYou"], "update">> };

/**
 * An explicit "not offered" answer: an older server without the list, or a caller who may not read
 * it (a Space member). Anything else (network, timeout, server error) is retried.
 */
export function needsYouUnavailable(cause: unknown): boolean {
  const code = cause && typeof cause === "object" && "code" in cause ? (cause as { code: unknown }).code : null;
  return code === "NOT_FOUND" || code === "FORBIDDEN" || code === "UNAUTHORIZED";
}

const isList = (value: unknown): value is NeedsYouList =>
  !!value && typeof value === "object" && typeof (value as NeedsYouList).available === "boolean"
  && Array.isArray((value as NeedsYouList).items) && !!(value as NeedsYouList).counts;

/** Appends a page, keeping the first of any key seen twice. */
function appendItems(current: readonly NeedsYouItem[], page: readonly NeedsYouItem[]): NeedsYouItem[] {
  const seen = new Set(current.map((item) => item.key));
  return [...current, ...page.filter((item) => !seen.has(item.key) && seen.add(item.key))];
}

/** Where an item leads: the chat (or conversation) to act in; a question opens its answer box. */
export function needsYouItemPath(item: Pick<NeedsYouItem, "botId" | "threadId"> & Partial<Pick<NeedsYouItem, "kind" | "key">>): string {
  const params = new URLSearchParams();
  if (item.kind === "question" || item.kind === "approval") params.set("respond", "1");
  if (item.kind === "takeover") params.set("respond", "takeover");
  if (item.threadId) params.set("task", item.threadId);
  // Roster-only decisions have no run key. Do not mistake their aggregate id for a run.
  if (params.has("respond") && item.key?.startsWith("run:") && item.key.length > 4) {
    params.set("run", item.key.slice(4));
  }
  const query = params.toString();
  return `/app/${encodeURIComponent(item.botId)}${query ? `?${query}` : ""}`;
}

type View = {
  client: NeedsYouClient; available: boolean; counts: NeedsYouList["counts"]; items: NeedsYouItem[]; nextCursor: string | null;
  /** Some items did not fit in the server's bounded reads; the list says so. */
  truncated: boolean;
  /** The server takes done, Useful / Not useful and raise anyway; older servers are read-only. */
  actions: boolean;
  /** Held back: items of a kind the person said twice were not useful from that Mico. */
  held: NeedsYouItem[];
};

/** One read shared by the sidebar badge and the central view, scoped to the current Space. */
export function useActivityFeed(rpc: NeedsYouClient, roster: ActivityRoster, open = false) {
  const [view, setView] = useState<View | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  /** The item being changed (one at a time) and the item whose last change failed. */
  const [pending, setPending] = useState<{ key: string; action: NeedsYouAction } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The last change was refused because the item is no longer what the screen showed. */
  const [changed, setChanged] = useState(false);
  /**
   * Each read takes a new number. Only the newest read may change anything: its answer, its
   * failure, a "not offered" answer and the next timer. An older read's outcome is dropped whole.
   */
  const generation = useRef(0);
  /** How many items the person asked to see: the first page, plus one more page per "Show more". */
  const extent = useRef(0);
  /**
   * Reads the list again from the first page up to `extent`; the same read serves "Show more".
   * True only when this read brought a list (false when it failed, was superseded or the list is no
   * longer offered).
   */
  const reload = useRef<(() => Promise<boolean>) | null>(null);

  useEffect(() => {
    let live = true;
    if (!roster.spaceId) return;
    let failures = 0;
    let timer: number | undefined;
    extent.current = 0;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      if (live) timer = window.setTimeout(() => void poll(), ms);
    };
    /** Not offered (switched off, or no longer allowed): hide the list and stop asking until the page opens again. */
    const unavailable = (): false => {
      window.clearTimeout(timer);
      setView({ client: rpc, available: false, counts: { now: 0, today: 0 }, items: [], nextCursor: null, truncated: false, actions: false, held: [] });
      setError(false);
      return false;
    };
    const poll = () => (document.visibilityState === "visible" ? read() : schedule(NEEDS_YOU_POLL_MS));
    /**
     * Rebuilds the list from the first page, so an item that moved between two pages is back in its
     * place; every page gets the same treatment of "not offered" and lost authorization.
     */
    const read = async (): Promise<boolean> => {
      window.clearTimeout(timer);
      const mine = ++generation.current;
      const newest = () => live && mine === generation.current;
      const want = Math.min(extent.current, NEEDS_YOU_EXTENT_MAX);
      try {
        const first: unknown = await rpc.needsYou.list(want > NEEDS_YOU_PAGE_DEFAULT ? { limit: Math.min(want, NEEDS_YOU_PAGE_MAX) } : {});
        if (!newest()) return false;
        if (!isList(first)) throw new Error("needs_you_invalid_answer");
        if (!first.available) return unavailable();
        let { items, nextCursor, counts } = first;
        let truncated = first.truncated === true;
        const actions = first.actions === true && typeof rpc.needsYou.update === "function";
        const held = actions && Array.isArray(first.held) ? first.held : [];
        for (let pages = 0; nextCursor && items.length < want && pages < NEEDS_YOU_REFRESH_PAGES; pages += 1) {
          const page: unknown = await rpc.needsYou.list({ cursor: nextCursor, limit: Math.min(want - items.length, NEEDS_YOU_PAGE_MAX) });
          if (!newest()) return false;
          if (!isList(page)) throw new Error("needs_you_invalid_answer");
          if (!page.available) return unavailable();
          items = appendItems(items, page.items);
          ({ nextCursor, counts } = page);
          truncated ||= page.truncated === true;
        }
        failures = 0;
        setView({ client: rpc, available: true, counts, items, nextCursor, truncated, actions, held });
        setError(false);
        schedule(NEEDS_YOU_POLL_MS);
        return true;
      } catch (cause) {
        if (!newest()) return false;
        if (needsYouUnavailable(cause)) return unavailable();
        failures += 1;
        setError(true);
        schedule(Math.min(NEEDS_YOU_POLL_MS, NEEDS_YOU_RETRY_MS * 2 ** (failures - 1)));
        return false;
      }
    };
    reload.current = read;
    void read();
    return () => {
      live = false;
      generation.current += 1;
      reload.current = null;
      window.clearTimeout(timer);
    };
  }, [rpc, roster.spaceId]);

  const data = view?.client === rpc ? view : null;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && data?.available) void reload.current?.();
    wasOpen.current = open;
  }, [open, data]);
  const items = data?.items ?? [];
  const nextCursor = data?.nextCursor;
  /** "Show more" stops at the most one read rebuilds; past it the list says it is incomplete. */
  const atExtentMax = items.length >= NEEDS_YOU_EXTENT_MAX;
  const cursor = atExtentMax ? null : nextCursor;
  const incomplete = data?.truncated || (atExtentMax && !!nextCursor);

  async function loadMore() {
    const read = reload.current;
    if (!cursor || loadingMore || !read) return;
    extent.current = Math.min(Math.max(extent.current, items.length) + NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_EXTENT_MAX);
    setLoadingMore(true);
    try {
      await read();
    } finally {
      setLoadingMore(false);
    }
  }

  /**
   * The person's own action on one item, sent with the kind and count the screen shows, so it
   * applies only to what they saw. On success the list is read again (a done item leaves it, a
   * raised one comes back); an item that is gone, a list no longer offered or an item that changed
   * since (another kind, more things, already done) is read again too, and a change says so only
   * once that read brought the new list; if it failed, only the refresh error shows.
   */
  async function act(item: NeedsYouItem, action: NeedsYouAction) {
    const update = rpc.needsYou.update;
    if (!update || pending) return;
    setPending({ key: item.key, action });
    setActionError(null);
    setChanged(false);
    try {
      await update({ key: item.key, since: item.since, kind: item.kind, count: item.count, action });
      await reload.current?.();
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? (cause as { code: unknown }).code : null;
      if (code === "CONFLICT") {
        const refreshed = await reload.current?.();
        setChanged(refreshed === true);
      } else if (needsYouUnavailable(cause)) await reload.current?.();
      else setActionError(item.key);
    } finally {
      setPending(null);
    }
  }

  const fallback = !data?.available || incomplete || !!nextCursor || error;
  const { spaceId, bots, groups, tasks, homeAlerts, dismissedRunErrorIds } = roster;
  const feed = useMemo(() => activityFeed({ spaceId, bots, groups, tasks, homeAlerts, dismissedRunErrorIds },
    data?.items ?? [], fallback, !!data?.actions), [spaceId, bots, groups, tasks, homeAlerts, dismissedRunErrorIds, data, fallback]);
  return { feed, data, error, changed, incomplete, cursor, loadingMore, loadMore, pending, actionError, act, refresh: () => reload.current?.() };
}

type ActivityState = ReturnType<typeof useActivityFeed>;

type Feed = ActivityState["feed"];
type News = Feed["news"][number];
type UpdateRow = { item: NeedsYouItem; repeats: NeedsYouItem[] };
type ActivityGroup = {
  key: string; name: string; color: string; botId: string; group?: boolean;
  rows: (UpdateRow | News)[]; missing?: boolean; failure?: Feed["rosterFailures"][number];
};

/** Insertion order follows the newest event, both across Micos and within each Mico. */
function activityGroups({ updates, news, missing, rosterFailures }: Feed, tasksLoading?: boolean) {
  const groups = new Map<string, ActivityGroup>();
  const failures = new Map<string, UpdateRow>();
  function groupFor(botId: string, name: string, color: string, group = false) {
    const key = group ? `group:${botId}` : `bot:${botId}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = { key, botId, name, color, group, rows: [] };
      groups.set(key, entry);
    }
    return entry;
  }
  const events = [...updates, ...news].sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  for (const event of events) {
    if (!("kind" in event)) {
      groupFor(event.botId, event.name, event.color, event.group).rows.push(event);
      continue;
    }
    const group = groupFor(event.botId, event.botName, event.botColor);
    const row: UpdateRow = { item: event, repeats: [] };
    if (event.kind === "failed_work" || event.kind === "failed_routine") {
      const key = JSON.stringify([event.botId, event.kind, event.detail]);
      const first = failures.get(key);
      if (first) {
        first.repeats.push(event);
        continue;
      }
      failures.set(key, row);
    }
    group.rows.push(row);
  }
  for (const failure of rosterFailures) groupFor(failure.botId, failure.name, failure.color).failure = failure;
  if (!tasksLoading) {
    for (const bot of missing) groupFor(bot.id, bot.name, bot.color).missing = true;
  }
  return [...groups.values()];
}

export function SidebarDecisions({ state, onOpen, open }: {
  state: ActivityState; onOpen: () => void; open: boolean;
}) {
  const { t } = useLingui();
  const { count } = state.feed;
  if (!count) return null;
  return <button type="button" data-testid="sidebar-decisions" onClick={onOpen} aria-expanded={open}
    aria-controls={open ? "pending-decisions" : undefined}
    className="mb-1 flex h-9 w-full shrink-0 items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent">
    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
    <span className="truncate">{t`Waiting on you`}</span>
    <span data-testid="activity-decisions" className="ms-auto text-xs tabular-nums text-muted-foreground">{count}{state.incomplete || state.cursor ? "+" : ""}</span>
    <ChevronRight size={14} aria-hidden className="text-muted-foreground rtl:rotate-180" />
  </button>;
}

export function DecisionPanel({ state, spaceId, openChat, onClose }: {
  state: ActivityState; spaceId: string; openChat: (path: string) => void; onClose: () => void;
}) {
  const { t } = useLingui();
  const [selected, select] = useState<string | null>(null);
  const { decisions, extra, reviews, titleFor } = state.feed;
  const items = [...decisions, ...extra];
  const current = items.find(item => item.key === selected);
  const botId = current?.botId;
  const threadId = current?.threadId;
  const client = useMemo(() => createSpaceRpc(spaceId, botId && threadId
    ? { botId, taskThreadId: threadId } : undefined), [spaceId, botId, threadId]);
  const heading = t`Waiting on you`;
  return <aside id="pending-decisions" aria-label={heading} data-testid="decision-panel"
    className="app-no-drag z-10 flex h-full min-h-0 w-[clamp(320px,31vw,440px)] shrink-0 flex-col border-s border-border bg-background max-[1100px]:absolute max-[1100px]:end-0 max-[1100px]:inset-y-0">
    <header className="flex min-h-12 items-center gap-2 border-b border-border px-3">
      {current && <Button variant="ghost" size="icon-sm" aria-label={t`Back`} onClick={() => select(null)}><ArrowLeft size={16} /></Button>}
      {current && <BotAvatar identity={current.botId} color={current.botColor} size={26} />}
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">{current?.botName ?? heading}</h2>
      <Button variant="ghost" size="icon-sm" aria-label={t`Close`} onClick={onClose}><X size={16} /></Button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {current ? <PendingAnswer key={current.key} item={current} client={client}
        onResolved={() => { select(null); void state.refresh(); }}
        onOpenInChat={() => openChat(needsYouItemPath(current))} /> : <>
        {state.error && <p role="alert" className="text-sm text-destructive">{t`Could not refresh this list.`}</p>}
        {items.map(item => {
          const action = item.kind === "takeover" ? t`Take over` : item.kind === "question" ? t`Reply` : t`Review`;
          const detail = visiblePreview(item.detail) || (item.threadId ? visiblePreview(titleFor(item)) || t`Conversations` : t`Main chat`);
          return <button type="button" key={item.key} data-sidebar-decision={item.botId}
            onClick={() => select(item.key)} className="flex w-full items-start gap-2 rounded-lg px-2 py-3 text-start hover:bg-accent">
            <BotAvatar identity={item.botId} color={item.botColor} size={30} />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">{item.botName}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{action}</span>
              </span>
              <span className="line-clamp-2 text-sm text-foreground/80 [overflow-wrap:anywhere]" dir="auto">{detail}</span>
            </span>
          </button>;
        })}
        {reviews.map(({bot}) => <Button key={bot.id} variant="ghost" className="w-full justify-start"
          onClick={() => openChat('/app/' + encodeURIComponent(bot.id))}>{bot.name} · {t`Review`}</Button>)}
        {!items.length && !reviews.length && !state.error && <p className="p-3 text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p>}
        {state.cursor && <Button variant="ghost" disabled={state.loadingMore} onClick={() => void state.loadMore()}>{t`Show more`}</Button>}
      </>}
    </div>
  </aside>;
}

export function ActivityButton({ state, mobile, open, onOpen }: {
  state: ActivityState; mobile: boolean; open: boolean; onOpen: () => void;
}) {
  const { t } = useLingui();
  const count = state.feed.count;
  const label = t`Activity`;
  const badge = count > 0 ? `${count}${state.incomplete || state.cursor ? "+" : ""}` : "";
  const button = <Button variant="ghost" size={mobile ? "default" : "icon"} data-testid="needs-you-overview-open"
    aria-label={badge ? `${label} ${badge}` : label} aria-current={open ? "page" : undefined}
    className={mobile ? "w-full justify-start gap-2 px-2 aria-[current=page]:bg-accent min-h-11 text-sm" : "app-no-drag rk-rail-button"}
    onClick={onOpen}>
    <Bell aria-hidden size={mobile ? 16 : 20} strokeWidth={mobile ? 2 : 1.6} />{mobile && label}
    {badge && <span data-testid="activity-decisions" className={mobile
      ? "ms-auto rounded-full bg-warning/15 px-2 text-xs font-medium tabular-nums text-warning"
      : "absolute -end-1 top-0 min-w-4 rounded-full bg-amber-400 px-1 text-[10px] font-semibold leading-4 tabular-nums text-amber-950"}>
      {badge}
    </span>}
  </Button>;
  return mobile ? button : <IconTooltip label={label} side="right">{button}</IconTooltip>;
}

export function NeedsYouOverview({ state, mobile = false, openChat, onBack, openMicoPc, openModels, dismissRunErrors,
  tasksLoading, tasksError }: {
  state: ActivityState; mobile?: boolean; openChat: (path: string) => void; onBack: () => void;
  openMicoPc?: (spaceId: string, botId: string) => void; openModels?: () => void;
  dismissRunErrors?: (ids: readonly string[]) => void; tasksLoading?: boolean; tasksError?: boolean;
}) {
  const { t } = useLingui();
  const { data, error, changed, incomplete, cursor, loadingMore, loadMore, pending, actionError, act, feed } = state;

  const describe = (item: NeedsYouItem) => {
    switch (item.kind) {
      case "approval":
        return t`Waiting for your approval`;
      case "question":
        return visiblePreview(item.detail) ?? t`Waiting for your answer`;
      case "takeover":
        return t`Waiting for you to take over`;
      case "failed_work":
        return t`A turn stopped with an error`;
      case "failed_routine":
        return visiblePreview(item.detail) ? t`Routine failed: ${item.detail}` : t`A routine failed`;
      case "raised_look": {
        return t`Its proactive look found something for you`;
      }
      case "forgotten": {
        const count = item.count;
        const title = visiblePreview(item.detail) || item.botName;
        return count > 1 ? t`${count} open items untouched for a day, such as: ${title}` : t`Open item untouched for a day: ${title}`;
      }
    }
  };
  const { count, decisions, extra, reviews, alerts, missing } = feed;
  const groups = useMemo(() => activityGroups(feed, tasksLoading), [feed, tasksLoading]);
  const partial = incomplete || !!cursor || feed.tasksMayBeTruncated || (!tasksLoading && missing.length > 0) || tasksError;
  const loading = (!data && !error) || tasksLoading;
  const hasUpdates = groups.length > 0 || alerts.length > 0;
  // Every desktop timestamp ends before the action (128 + 12 gap) and check (32 + 4 gap).
  const actionClass = "inline-flex min-h-11 max-w-full items-center justify-center rounded-lg bg-muted px-2 text-[13px] font-medium text-primary @min-[600px]/activity:h-8 @min-[600px]/activity:min-h-8 @min-[600px]/activity:w-[128px] @min-[600px]/activity:shrink-0";
  const rowClass = "flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md py-2 text-start text-sm font-normal text-foreground/85 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
  const updateClass = `${rowClass} @min-[600px]/activity:pe-[140px] @min-[600px]/activity:py-1`;
  const headingClass = "pb-1 pt-4 text-sm font-semibold";
  const identityClass = `${rowClass} @min-[600px]/activity:min-h-[60px]`;
  const time = (since: string) => <time dateTime={since} className="shrink-0 whitespace-nowrap text-xs font-normal text-muted-foreground">
    {formatRelativeTime(since)}
  </time>;
  const renderItem = (item: NeedsYouItem, mode: "decision" | "fallback" | "held" | "update" | "repeat") => {
    const text = describe(item);
    const busy = pending?.key === item.key;
    const decision = mode === "decision" || mode === "fallback";
    const label = !decision ? "" : item.kind === "question" ? t`Reply` : item.kind === "takeover" ? t`Take over` : t`Review`;
    const thread = item.threadId ? visiblePreview(feed.titleFor(item)) || t`Conversations` : t`Main chat`;
    const identity = decision || mode === "held";
    const actionsLabel = t`Actions for ${text}`;
    const canAct = data?.actions && mode !== "fallback";
    return <li key={item.key}>
      <div className={mode === "held" ? "flex items-center gap-1" : "group/entry flex items-center gap-1 @min-[600px]/activity:grid @min-[600px]/activity:grid-cols-[minmax(0,1fr)_32px]"}>
        <button type="button" data-needs-you-item={item.kind} data-needs-you-bot={item.botId}
          aria-label={[label, item.botName, text, thread, formatRelativeTime(item.since)].filter(Boolean).join(" · ")}
          className={decision
            ? `${identityClass} cursor-pointer @min-[600px]/activity:col-start-1 @min-[600px]/activity:col-end-3 @min-[600px]/activity:row-start-1 @min-[600px]/activity:pe-9`
            : identity ? identityClass : updateClass} onClick={() => openChat(needsYouItemPath(item))}>
          {identity && <BotAvatar color={item.botColor} identity={item.botId} size={32} className="shrink-0 self-start @min-[600px]/activity:self-center" />}
          {identity ? <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @min-[600px]/activity:flex">
            <span className="contents @min-[600px]/activity:grid @min-[600px]/activity:min-w-0 @min-[600px]/activity:flex-1 @min-[600px]/activity:gap-0.5">
              <span className="contents @min-[600px]/activity:flex @min-[600px]/activity:min-w-0 @min-[600px]/activity:items-baseline @min-[600px]/activity:gap-1.5">
                <span className="min-w-0 truncate font-semibold text-foreground" dir="auto">{item.botName}</span>
                <span aria-hidden className="hidden text-xs text-muted-foreground @min-[600px]/activity:inline">·</span>
                <span className="col-span-2 row-start-3 min-w-0 truncate text-xs text-muted-foreground" dir="auto">{thread}</span>
              </span>
              <span className="col-span-2 row-start-2 line-clamp-2 @min-[600px]/activity:col-auto @min-[600px]/activity:row-auto [overflow-wrap:anywhere] @min-[600px]/activity:block @min-[600px]/activity:truncate" dir="auto">{text}</span>
            </span>
            {time(item.since)}
            {label && <span data-activity-action className={`${actionClass} col-span-2 mt-1 justify-self-start @min-[600px]/activity:mt-0`}>{label}</span>}
          </span> : <>
            <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
              {mode !== "repeat" && <span className="line-clamp-2 @min-[600px]/activity:block @min-[600px]/activity:truncate" dir="auto">{text}</span>}
              <span className={mode === "repeat" ? "@min-[600px]/activity:truncate" : "text-xs text-muted-foreground @min-[600px]/activity:truncate"} dir="auto">{thread}</span>
            </span>
            {time(item.since)}
          </>}
        </button>
        {canAct && <fieldset aria-label={`${actionsLabel} · ${item.botName} · ${thread}`} aria-busy={busy || undefined}
          data-needs-you-actions={item.key} className={`m-0 min-w-0 border-0 p-0 ${decision ? "@min-[600px]/activity:relative @min-[600px]/activity:col-start-2 @min-[600px]/activity:row-start-1" : ""}`}>
          {mode === "held"
            ? <Button variant="ghost" size="sm" className="min-h-11 whitespace-normal" disabled={!!pending}
              onClick={() => void act(item, "raise_anyway")}>{t`Raise anyway`}</Button>
            : <Button variant="ghost" size="icon-sm" className={mobile ? "size-11 text-muted-foreground" : "size-11 text-muted-foreground @min-[600px]/activity:size-8 [@media(hover:hover)]:opacity-0 group-hover/entry:opacity-100 group-focus-within/entry:opacity-100"} disabled={!!pending}
              aria-label={t`Mark as done`} title={t`Mark as done`} onClick={() => void act(item, "done")}>
              <Check aria-hidden />
            </Button>}
        </fieldset>}
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">{t`Saving…`}</p>}
      {actionError === item.key && !busy && <p role="alert" className="text-xs text-destructive">{t`Could not save this change. Try again.`}</p>}
    </li>;
  };

  const renderUpdate = (row: UpdateRow | News) => {
    if ("item" in row) {
      const { item, repeats } = row;
      if (!repeats.length) return renderItem(item, "update");
      return <li key={item.key}>
        <Disclosure summaryClassName="relative min-h-11 w-full text-sm @min-[600px]/activity:pe-[176px] @min-[600px]/activity:[&>svg]:absolute @min-[600px]/activity:[&>svg]:end-2"
          summary={<>
            <span className="min-w-0 font-normal text-foreground/85 [overflow-wrap:anywhere] @min-[600px]/activity:truncate" dir="auto">{describe(item)}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">×{repeats.length + 1}</span>
            <span className="ms-auto shrink-0">{time(item.since)}</span>
          </>}>
          <ul className="border-s border-border ps-3">{[item, ...repeats].map(entry => renderItem(entry, "repeat"))}</ul>
        </Disclosure>
      </li>;
    }
    const path = row.group ? `/app/g/${encodeURIComponent(row.botId)}` : needsYouItemPath(row);
    const newMessageCount = row.count;
    return <li key={path}><button type="button" data-activity-thread={path}
      className={`${rowClass} w-full @min-[600px]/activity:pe-[176px] @min-[600px]/activity:py-1`} onClick={() => openChat(path)}>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="sr-only">{row.name} · </span>
        <span className="line-clamp-2 [overflow-wrap:anywhere] @min-[600px]/activity:block @min-[600px]/activity:truncate" dir="auto">{visiblePreview(row.title) || t`New messages`}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-unread" />
          {row.threadId ? t`Conversations` : row.group ? t`Group` : t`Main chat`}
          {newMessageCount ? <span>· {newMessageCount >= 100 ? "99+" : newMessageCount === 1 ? t`1 new message` : t`${newMessageCount} new messages`}</span> : null}
        </span>
      </span>
      {time(row.since)}
    </button></li>;
  };

  return <section data-testid="activity-feed" aria-label={t`Activity`} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="rk-window-buttons-clear shrink-0 px-4 py-3 md:px-6">
      <div className="mx-auto flex max-w-[720px] items-center gap-2">
        <Button variant="ghost" size="icon-lg" className="app-no-drag -ms-2 max-sm:size-11" aria-label={t`Back to Micos`} onClick={onBack}>
          <ArrowLeft aria-hidden />
        </Button>
        <h1 className="text-xl font-semibold tracking-tight">{t`Activity`}</h1>
      </div>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6">
      <div className={`mx-auto max-w-[720px] ${mobile ? "" : "@container/activity"}`}>
        {loading && <p role="status" className="text-xs text-muted-foreground">{t`Loading…`}</p>}
        {(error || tasksError) && <p role="alert" className="text-sm text-destructive">{t`Could not refresh this list.`}</p>}
        {changed && <p role="status" data-testid="needs-you-overview-changed" className="text-xs text-muted-foreground">
          {t`This item changed since you looked, so the list was updated. Check it and try again.`}
        </p>}
        {!count && !hasUpdates && !partial && !loading && !error &&
          <p data-testid="needs-you-overview-empty" className="py-6 text-center text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p>}
        {count > 0 && <section data-needs-you-level="now">
          <h2 className={headingClass}>{t`Waiting on you`}</h2>
          <ul className="divide-y divide-border">
            {decisions.map(item => renderItem(item, "decision"))}
            {extra.map(item => renderItem(item, "fallback"))}
            {reviews.map(({ bot, count }) => <li key={bot.id} className="@min-[600px]/activity:pe-9">
              <button type="button" className={`${identityClass} w-full`} onClick={() => openChat(`/app/${encodeURIComponent(bot.id)}`)}>
                <BotAvatar color={bot.color} identity={bot.id} size={32} />
                <span className="flex min-w-0 flex-1 flex-col items-start gap-2 @min-[600px]/activity:flex-row @min-[600px]/activity:items-center @min-[600px]/activity:gap-3">
                  <span className="grid min-w-0 flex-1 [overflow-wrap:anywhere] @min-[600px]/activity:truncate">
                    <span className="truncate font-semibold text-foreground" dir="auto">{bot.name}</span>
                    {count > 1 ? t`${count} conversations wait for you` : t`A conversation waits for you`}
                  </span>
                  <span data-activity-action className={actionClass}>{t`Review`}</span>
                </span>
              </button>
            </li>)}
          </ul>
        </section>}
        {hasUpdates && <section data-needs-you-level="today">
          <h2 className={headingClass}>{t`What's new`}</h2>
          <ul className="divide-y divide-border">
            {groups.map(group => <li key={group.key} className="flex gap-3 py-2">
              {group.group ? <Users aria-hidden size={32} className="shrink-0 text-muted-foreground" />
                : <BotAvatar color={group.color} identity={group.botId} size={32} />}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <h3 dir="auto" className="min-w-0 truncate text-sm font-semibold">{group.name}</h3>
                  {group.missing && <button type="button" aria-label={`${t`Conversations, new replies`} · ${group.name}`}
                    className="min-h-11 rounded-md text-start text-xs font-normal text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring @min-[600px]/activity:min-h-6"
                    onClick={() => openChat(`/app/${encodeURIComponent(group.botId)}`)}>{t`New messages`}</button>}
                </div>
                <ul>
                  {group.rows.map(renderUpdate)}
                  {group.failure && <li><button type="button" data-needs-you="error" data-needs-you-bot={group.botId}
                    className={`${rowClass} w-full`} onClick={() => openChat(needsYouPath(group.failure!))}>
                    {t`A turn stopped with an error`}{group.failure.count > 1 && <span className="text-xs text-muted-foreground">×{group.failure.count}</span>}
                  </button></li>}
                </ul>
              </div>
            </li>)}
          </ul>
          {feed.rosterFailures.length > 1 && dismissRunErrors && <Button variant="ghost" size="sm"
            onClick={() => dismissRunErrors(feed.rosterFailures.flatMap(entry => entry.runIds ?? []))}>{t`Hide these alerts`}</Button>}
          {alerts.length > 0 && <NeedsYouGroup groups={[]} activityEntries={alerts} mobile={mobile}
            openSpaceChat={(_, path) => openChat(path)} openMicoPc={openMicoPc} openModels={openModels} dismissRunErrors={dismissRunErrors} />}
        </section>}
        {cursor && <Button variant="ghost" className="min-h-11" disabled={loadingMore} onClick={() => void loadMore()}>{t`Show more`}</Button>}
        {data?.actions && data.held.length > 0 &&
          <Disclosure data-testid="needs-you-overview-held" className="border-t border-border pt-3" summaryClassName="min-h-11"
            summary={<span className="text-sm font-semibold">{t`Held back`} <span className="text-xs font-normal text-muted-foreground tabular-nums">{data.held.length}</span></span>}>
            <p className="my-1 text-xs text-muted-foreground">
              {t`Kinds of items you said twice were not useful from that Mico. Approvals and questions are never held back.`}
            </p>
            <ul className="divide-y divide-border">{data.held.map(item => renderItem(item, "held"))}</ul>
          </Disclosure>}
        {partial && <footer data-testid="needs-you-overview-incomplete" className="border-t border-border py-4 text-xs text-muted-foreground">
          {t`This list is incomplete: some items only appear in each Mico's chat.`}
        </footer>}
      </div>
    </div>
  </section>;
}
