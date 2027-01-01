import { useLingui } from "@lingui/react/macro";
import {
  NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX, type NeedsYouAction, type NeedsYouItem, type NeedsYouList,
} from "@mycellios/contracts";
import { BotAvatar, Button, Disclosure } from "@mycellios/ui-web";
import { needsYouPath } from "../lib/needs-you";
import { activityFeed, visiblePreview, type ActivityRoster } from "../lib/activity-feed";
import { NeedsYouGroup } from "../pages/shell/needs-you-group";
import { PendingAnswer } from "./PendingAnswer";
import { createSpaceRpc } from "../lib/rpc";
import { ArrowLeft, Bell, Check, X, ChevronRight } from "lucide-react";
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
  if (item.kind === "raised_look" && item.key?.startsWith("look:") && item.key.length > 5) {
    params.set("look", item.key.slice(5));
    return `/app/${encodeURIComponent(item.botId)}?${params}`;
  }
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
type UpdateRow = { item: NeedsYouItem; repeats: NeedsYouItem[] };
type ActivityGroup = {
  key: string; name: string; color: string; botId: string;
  rows: UpdateRow[]; failure?: Feed["rosterFailures"][number];
};

/** Insertion order follows the newest event, both across Micos and within each Mico. */
function activityGroups({ updates, rosterFailures }: Feed, level: NeedsYouItem["level"]) {
  const groups = new Map<string, ActivityGroup>();
  const failures = new Map<string, UpdateRow>();
  function groupFor(botId: string, name: string, color: string) {
    const key = botId;
    let entry = groups.get(key);
    if (!entry) {
      entry = { key, botId, name, color, rows: [] };
      groups.set(key, entry);
    }
    return entry;
  }
  const events = updates.filter(item => item.level === level).sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
  for (const event of events) {
    const group = groupFor(event.botId, event.botName, event.botColor);
    const row: UpdateRow = { item: event, repeats: [] };
    if (event.kind === "failed_work" || event.kind === "failed_routine") {
      const key = JSON.stringify([event.botId, event.kind, event.detail, event.cause, event.count]);
      const first = failures.get(key);
      if (first) {
        first.repeats.push(event);
        continue;
      }
      failures.set(key, row);
    }
    group.rows.push(row);
  }
  if (level === "today") {
    for (const failure of rosterFailures) groupFor(failure.botId, failure.name, failure.color).failure = failure;
  }
  return [...groups.values()];
}

export function pendingCount(state: ActivityState) {
  const { feed } = state;
  const groups = [...activityGroups(feed, "now"), ...activityGroups(feed, "today")];
  return feed.count + feed.alerts.filter(alert => !alert.providerGroup || !state.data?.actions).length + feed.rosterFailures.length +
    groups.reduce((sum, group) => sum + group.rows.length, 0);
}

export function SidebarDecisions({ state, onOpen, open, mini = false }: {
  mini?: boolean;
  state: ActivityState; onOpen: () => void; open: boolean;
}) {
  const { t } = useLingui();
  const count = pendingCount(state);
  if (!count && !state.incomplete && !state.cursor && !state.error && !state.data?.held.length && !open) return null;
  return <button type="button" data-testid="sidebar-decisions" onClick={onOpen} aria-expanded={open}
    aria-controls={open ? "pending-decisions" : undefined}
    className="mb-1 flex h-9 w-full shrink-0 items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent max-md:h-11 max-md:text-base max-md:focus-visible:bg-accent">
    {mini ? <span className="relative mx-auto" title={t`Waiting on you`}>
      <Bell size={16} aria-hidden />
      <span aria-hidden className="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-warning" />
      <span className="sr-only">{t`Waiting on you`} {count || null}</span>
    </span> : <>
    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
    <span className="truncate">{t`Waiting on you`}</span>
    <span data-testid="activity-decisions" className="ms-auto text-xs tabular-nums text-muted-foreground max-md:text-sm">{count || null}{state.incomplete || state.cursor ? "+" : ""}</span>
    <ChevronRight size={14} aria-hidden className="text-muted-foreground rtl:rotate-180" />
    </>}
  </button>;
}

export function DecisionPanel({ state, spaceId, openChat, onClose, selection, ...options }: Omit<DecisionListProps, "onSelect"> & {
  spaceId: string; onClose: () => void; selection?: string | null;
}) {
  const { t } = useLingui();
  const [selected, select] = useState<string | null>(null);
  const { decisions, extra } = state.feed;
  const items = [...decisions, ...extra];
  const current = items.find(item => item.key === (selection ?? selected));
  const botId = current?.botId;
  const threadId = current?.threadId;
  const client = useMemo(() => createSpaceRpc(spaceId, botId && threadId
    ? { botId, taskThreadId: threadId } : undefined), [spaceId, botId, threadId]);
  useEffect(() => {
    if (selection && !current) onClose();
  }, [selection, current, onClose]);
  if (selection && !current) return null;
  const heading = t`Waiting on you`;
  return <aside id="pending-decisions" aria-label={heading} data-testid="decision-panel"
    className="app-no-drag z-30 flex max-w-full h-full min-h-0 w-[clamp(320px,31vw,440px)] shrink-0 flex-col border-s border-border bg-background max-md:w-full max-md:border-s-0 max-[1101px]:absolute max-[1101px]:end-0 max-[1101px]:inset-y-0">
    <header className="flex min-h-12 items-center gap-2 border-b border-border px-3">
      {current && !selection && <Button variant="ghost" size="icon-sm" className="max-md:size-11" aria-label={t`Back`} onClick={() => select(null)}><ArrowLeft size={16} /></Button>}
      {current && <BotAvatar identity={current.botId} color={current.botColor} size={26} />}
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">{current?.botName ?? heading}</h2>
      <Button variant="ghost" size="icon-sm" className="max-md:size-11" aria-label={t`Close`} onClick={onClose}><X size={16} /></Button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {current ? <PendingAnswer key={current.key} item={current} client={client}
        onResolved={() => { if (selection) onClose(); else select(null); void state.refresh(); }}
        onOpenInChat={() => openChat(needsYouItemPath(current))} /> :
        <DecisionList state={state} openChat={openChat} onSelect={select} {...options} />}
    </div>
  </aside>;
}

type DecisionListProps = {
  state: ActivityState; mobile?: boolean; openChat: (path: string) => void; onSelect: (key: string) => void;
  openMicoPc?: (spaceId: string, botId: string) => void; openModels?: () => void;
  dismissRunErrors?: (ids: readonly string[]) => void; tasksLoading?: boolean; tasksError?: boolean;
};

export function DecisionList({ state, mobile = false, openChat, onSelect, openMicoPc, openModels, dismissRunErrors,
  tasksLoading, tasksError }: DecisionListProps) {
  const { t } = useLingui();
  const { data, error, changed, incomplete, cursor, loadingMore, loadMore, pending, actionError, act, feed } = state;
  const causeText = (item: NeedsYouItem) => {
    if (item.cause === "usage_limit") return t`Stopped: its AI reached a usage limit`;
    if (item.cause === "sign_in") return t`Stopped: its AI account needs you to sign in again`;
    return null;
  };
  const describe = (item: NeedsYouItem) => {
    switch (item.kind) {
      case "approval":
        return t`Waiting for your approval`;
      case "question":
        return visiblePreview(item.detail) ?? t`Waiting for your answer`;
      case "takeover":
        return t`Waiting for you to take over`;
      case "failed_work": {
        const cause = causeText(item);
        const count = item.count;
        if (cause) return count > 1 ? `${cause} (${count})` : cause;
        return count > 1 ? t`${count} turns stopped with an error` : t`A turn stopped with an error`;
      }
      case "failed_routine": {
        const failed = visiblePreview(item.detail) ? t`Routine failed: ${item.detail}` : t`A routine failed`;
        const cause = causeText(item);
        return cause ? `${failed} · ${cause}` : failed;
      }
      case "raised_look": {
        if (item.level === "now") return t`A decision or risk needs your attention`;
        if (item.source === "gmail" || item.source === "outlook_mail" || item.source === "jmail")
          return t`Check a new email update`;
        if (item.source === "calendar" || item.source === "outlook_calendar")
          return t`Check a calendar update`;
        if (item.source === "jchat") return t`Check a new chat message`;
        return t`Its proactive look found something for you`;
      }
      case "forgotten": {
        const count = item.count;
        const title = visiblePreview(item.detail) || item.botName;
        return count > 1 ? t`${count} open items untouched for a day, such as: ${title}` : t`Open item untouched for a day: ${title}`;
      }
    }
  };
  const { count, decisions, extra, reviews, alerts } = feed;
  const groupsByLevel = useMemo(() => ({ now: activityGroups(feed, "now"), today: activityGroups(feed, "today") }), [feed]);
  const partial = incomplete || !!cursor || feed.tasksMayBeTruncated || tasksError;
  const loading = (!data && !error) || tasksLoading;
  const hasUpdates = groupsByLevel.now.length > 0 || groupsByLevel.today.length > 0 || alerts.length > 0;
  // Keep the source, title and time aligned with the chat list.
  const rowClass = `grid w-full min-w-0 grid-cols-[32px_minmax(0,1fr)_auto] gap-x-2 rounded-lg px-2 py-1.5 text-start font-normal hover:bg-accent focus-visible:bg-accent`;
  const nameClass = `truncate font-semibold leading-5 text-foreground ${mobile ? "text-sm" : "text-[13px]"}`;
  const previewClass = `leading-4 text-muted-foreground [overflow-wrap:anywhere] ${mobile ? "text-sm leading-5" : "text-xs"}`;
  const pillClass = "inline-flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-full border border-border bg-background px-2 text-[11px] font-medium text-foreground";
  const time = (since: string) => <time dateTime={since} className="shrink-0 whitespace-nowrap text-[11px] font-normal leading-5 text-muted-foreground">
    {formatRelativeTime(since)}
  </time>;
  const avatar = (botId: string, color: string) => <span aria-hidden="true" className="col-start-1 flex justify-center pt-0.5">
    <BotAvatar color={color} identity={botId} size={mobile ? 28 : 26} />
  </span>;
  const sourceNames = {
    gmail: t`Gmail`,
    calendar: t`Calendar`,
    outlook_mail: "Outlook · " + t`Mail`,
    outlook_calendar: "Outlook · " + t`Calendar`,
    jmail: "JMail",
    jchat: "JChat",
    multiple: t`Multiple sources`,
  };
  const renderItem = (item: NeedsYouItem, mode: "decision" | "fallback" | "held" | "update" | "repeat") => {
    const text = describe(item);
    const busy = pending?.key === item.key;
    const decision = mode === "decision" || mode === "fallback";
    const label = item.kind === "raised_look" ? t`Review` : !decision ? "" : item.kind === "question" ? t`Reply` : item.kind === "takeover" ? t`Take over` : t`Review`;
    const title = item.kind !== "raised_look" && item.threadId ? visiblePreview(feed.titleFor(item)) : null;
    const thread = item.threadId ? title || t`Conversations` : t`Main chat`;
    const identity = mode !== "repeat";
    const actionsLabel = t`Actions for ${text}`;
    const canAct = data?.actions && mode !== "fallback";
    const source = item.source && sourceNames[item.source];
    const origin = [item.botName, source].filter(Boolean).join(" · ");
    return <li key={item.key} className="group/entry relative">
      <button type="button" data-needs-you-item={item.kind} data-needs-you-bot={item.botId}
        aria-label={[label, origin, text, thread, formatRelativeTime(item.since)].filter(Boolean).join(" · ")}
        data-sidebar-decision={decision ? item.botId : undefined}
        className={`${rowClass} min-h-11`}
        onClick={() => decision ? onSelect(item.key) : openChat(needsYouItemPath(item))}>
        {identity && avatar(item.botId, item.botColor)}
        <span className="col-start-2 flex min-w-0 flex-col">
          {identity && <span className={previewClass} dir="auto">{origin}</span>}
          <span className="line-clamp-2 text-sm font-semibold leading-5 [overflow-wrap:anywhere]" dir="auto">{mode === "repeat" ? thread : text}</span>
          {title && mode !== "repeat" && title !== text && <span className={previewClass} dir="auto">{title}</span>}
        </span>
        <span className="col-start-3 flex flex-col items-end justify-between gap-1">
          {time(item.since)}
          {label && <span data-activity-action className={pillClass}>{label}</span>}
        </span>
      </button>
      {canAct && <fieldset aria-label={`${actionsLabel} · ${origin} · ${thread}`} aria-busy={busy || undefined}
        data-needs-you-actions={item.key} className="ms-10 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0">
        {mode === "held" ? <Button variant="outline" size="sm" className="max-md:min-h-11" disabled={!!pending}
          onClick={() => void act(item, "raise_anyway")}>{t`Raise anyway`}</Button> : <>
          <Button variant="ghost" size="icon-sm" className="text-muted-foreground max-md:size-11" disabled={!!pending}
            aria-label={t`Mark as done`} title={t`Mark as done`} onClick={() => void act(item, "done")}><Check aria-hidden /></Button>
          {(["useful", "not_useful"] as const).map(action =>
            <Button key={action} variant="ghost" size="sm" className="max-md:min-h-11 aria-pressed:bg-accent" disabled={!!pending}
              aria-pressed={item.feedback === action} onClick={() => void act(item, action)}>
              {action === "useful" ? t`Useful` : t`Not useful`}
            </Button>)}
        </>}
      </fieldset>}
      {busy && <p role="status" className="ps-12 text-xs text-muted-foreground">{t`Saving…`}</p>}
      {actionError === item.key && !busy && <p role="alert" className="ps-12 text-xs text-destructive">{t`Could not save this change. Try again.`}</p>}
    </li>;
  };

  const renderUpdate = (row: UpdateRow) => {
    const { item, repeats } = row;
    if (!repeats.length) return renderItem(item, "update");
    return <li key={item.key}>
      <Disclosure summaryClassName={`${rowClass} relative min-h-[52px] [&>svg]:absolute [&>svg]:end-2 [&>svg]:bottom-2`}
        summary={<>
          {avatar(item.botId, item.botColor)}
          <span className="col-start-2 flex min-w-0 flex-col">
            <span className={previewClass} dir="auto">{item.botName}</span>
            <span className="line-clamp-2 text-sm font-semibold" dir="auto">{describe(item)}</span>
          </span>
          <span className="col-start-3 flex flex-col items-end justify-between gap-0.5">
            {time(item.since)}
            <span className="pe-5 text-[11px] font-normal tabular-nums text-muted-foreground">×{repeats.length + 1}</span>
          </span>
        </>}>
        <ul className="ps-10">{[item, ...repeats].map(entry => renderItem(entry, "repeat"))}</ul>
      </Disclosure>
    </li>;
  };

  return <div data-testid="decision-list">
    {loading && <p role="status" className="text-xs text-muted-foreground">{t`Loading…`}</p>}
    {(error || tasksError) && <p role="alert" className="text-sm text-destructive">{t`Could not refresh this list.`}</p>}
    {changed && <p role="status" data-testid="needs-you-overview-changed" className="text-xs text-muted-foreground">
      {t`This item changed since you looked, so the list was updated. Check it and try again.`}
    </p>}
    {!count && !hasUpdates && !partial && !loading && !error &&
      <p data-testid="needs-you-overview-empty" className="py-6 text-center text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p>}
    {(["now", "today"] as const).map(level => {
      const items = decisions.filter(item => item.level === level);
      const urgent = level === "now";
      if (!items.length && !groupsByLevel[level].length && !(urgent ? extra.length || reviews.length : alerts.length)) return null;
      return <section key={level} data-needs-you-level={level} className="mb-3">
        <h2 className="mb-1 px-2 text-sm font-semibold">{urgent ? t`Now` : t`Today`}</h2>
        <ul className="flex flex-col gap-0.5">
          {items.map(item => renderItem(item, "decision"))}
          {urgent && extra.map(item => renderItem(item, "fallback"))}
          {urgent && reviews.map(({ bot, count }) => <li key={bot.id}>
            <button type="button" className={`${rowClass} min-h-[52px]`} onClick={() => openChat(`/app/${encodeURIComponent(bot.id)}`)}>
              {avatar(bot.id, bot.color)}
              <span className="col-start-2 flex min-w-0 flex-col">
                <span className={nameClass} dir="auto">{bot.name}</span>
                <span className={`${previewClass} line-clamp-2`}>{count > 1 ? t`${count} conversations wait for you` : t`A conversation waits for you`}</span>
              </span>
              <span className="col-start-3 flex items-end"><span data-activity-action className={pillClass}>{t`Review`}</span></span>
            </button>
          </li>)}
          {groupsByLevel[level].map(group => <li key={group.key}>
            <h3 className="sr-only">{group.name}</h3>
            <ul>
              {group.rows.map(renderUpdate)}
              {group.failure && <li><button type="button" data-needs-you="error" data-needs-you-bot={group.botId}
                className={`${rowClass} ${group.rows.length ? "min-h-11" : "min-h-[52px]"}`} onClick={() => openChat(needsYouPath(group.failure!))}>
                {!group.rows.length && avatar(group.botId, group.color)}
                <span className="col-start-2 flex min-w-0 flex-col">
                  {!group.rows.length && <span className={nameClass} dir="auto">{group.name}</span>}
                  <span className={`${previewClass} line-clamp-2`}>{t`A turn stopped with an error`}</span>
                </span>
                <span className="col-start-3 flex items-end text-[11px] tabular-nums text-muted-foreground">{group.failure.count > 1 ? `×${group.failure.count}` : null}</span>
              </button></li>}
            </ul>
          </li>)}
        </ul>
        {!urgent && feed.rosterFailures.length > 1 && dismissRunErrors && <Button variant="ghost" size="sm" className="max-md:min-h-11"
          onClick={() => dismissRunErrors(feed.rosterFailures.flatMap(entry => entry.runIds ?? []))}>{t`Hide these alerts`}</Button>}
        {!urgent && alerts.length > 0 && <NeedsYouGroup groups={[]} activityEntries={alerts} mobile={mobile}
          openSpaceChat={(_, path) => openChat(path)} openMicoPc={openMicoPc} openModels={openModels} dismissRunErrors={dismissRunErrors} />}
      </section>;
    })}
    {cursor && <Button variant="ghost" size="sm" className="ms-10 min-h-9 text-xs max-md:min-h-11" disabled={loadingMore} onClick={() => void loadMore()}>{t`Show more`}</Button>}
    {data?.actions && data.held.length > 0 &&
      <Disclosure data-testid="needs-you-overview-held" className="border-t border-border pt-3" summaryClassName="min-h-11"
        summary={<span className="text-sm font-semibold">{t`Held back`} <span className="text-xs font-normal text-muted-foreground tabular-nums">{data.held.length}</span></span>}>
        <p className="my-1 text-xs text-muted-foreground">
          {t`Kinds of items you said twice were not useful from that Mico. Approvals and questions are never held back.`}
        </p>
        <ul className="flex flex-col gap-0.5">{data.held.map(item => renderItem(item, "held"))}</ul>
      </Disclosure>}
    {partial && <footer data-testid="needs-you-overview-incomplete" className="px-2 py-3 text-center text-[11px] text-muted-foreground">
      {t`This list is incomplete: some items only appear in each Mico's chat.`}
    </footer>}
  </div>;
}
