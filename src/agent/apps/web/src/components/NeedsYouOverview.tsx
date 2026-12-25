import { useLingui } from "@lingui/react/macro";
import {
  NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX, type NeedsYouAction, type NeedsYouItem, type NeedsYouList,
} from "@mycellios/contracts";
import { BotAvatar, Button, Disclosure } from "@mycellios/ui-web";
import { activityFeed, type ActivityRoster } from "../lib/activity-feed";
import { NeedsYouGroup } from "../pages/shell/needs-you-group";
import { ArrowLeft, Bell, Check, ChevronRight, ThumbsDown, ThumbsUp, Users } from "lucide-react";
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
export function needsYouItemPath(item: Pick<NeedsYouItem, "botId" | "threadId"> & Partial<Pick<NeedsYouItem, "kind">>): string {
  const params = new URLSearchParams();
  if (item.kind === "question" || item.kind === "approval") params.set("respond", "1");
  if (item.threadId) params.set("task", item.threadId);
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
    data?.items ?? [], fallback), [spaceId, bots, groups, tasks, homeAlerts, dismissedRunErrorIds, data, fallback]);
  return { feed, data, error, changed, incomplete, cursor, loadingMore, loadMore, pending, actionError, act };
}

type ActivityState = ReturnType<typeof useActivityFeed>;

export function ActivityButton({ state, mobile, open, onOpen }: {
  state: ActivityState; mobile: boolean; open: boolean; onOpen: () => void;
}) {
  const { t } = useLingui();
  const count = state.feed.count;
  return <Button variant="ghost" data-testid="needs-you-overview-open" aria-current={open ? "page" : undefined}
    className={`w-full justify-start gap-2 px-2 aria-[current=page]:bg-accent ${mobile ? "min-h-11 text-sm" : "min-h-9 text-[13px]"}`}
    onClick={onOpen}>
    <Bell aria-hidden size={16} />{t`Activity`}
    {count > 0 ? <span data-testid="activity-decisions" className="ms-auto rounded-full bg-warning/15 px-2 text-xs font-medium tabular-nums text-warning">
      {count}{state.incomplete || state.cursor ? "+" : ""}
    </span> : null}
  </Button>;
}

export function NeedsYouOverview({ state, mobile = false, openChat, onBack, openMicoPc, openModels, dismissRunErrors,
  tasksLoading, tasksError }: {
  state: ActivityState; mobile?: boolean; openChat: (path: string) => void; onBack: () => void;
  openMicoPc?: (spaceId: string, botId: string) => void; openModels?: () => void;
  dismissRunErrors?: (ids: readonly string[]) => void; tasksLoading?: boolean; tasksError?: boolean;
}) {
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
        return item.detail ?? t`Waiting for your answer`;
      case "takeover":
        return t`Waiting for you to take over`;
      case "failed_work": {
        const cause = causeText(item);
        const count = item.count;
        if (cause) return count > 1 ? `${cause} (${count})` : cause;
        return count > 1 ? t`${count} turns stopped with an error` : t`A turn stopped with an error`;
      }
      case "failed_routine": {
        const failed = item.detail ? t`Routine failed: ${item.detail}` : t`A routine failed`;
        const cause = causeText(item);
        return cause ? `${failed} · ${cause}` : failed;
      }
      case "raised_look": {
        return t`Its proactive look found something for you`;
      }
      case "forgotten": {
        const count = item.count;
        const title = item.detail ?? "";
        return count > 1 ? t`${count} open items untouched for a day, such as: ${title}` : t`Open item untouched for a day: ${title}`;
      }
    }
  };
  const renderItem = (item: NeedsYouItem, held: boolean, fallback = false) => {
    const text = describe(item);
    const busy = pending?.key === item.key;
    const disabled = pending !== null;
    return <li key={item.key} className="flex flex-col">
      <div className="flex items-center gap-1 max-sm:flex-wrap">
        <button type="button" data-needs-you-item={item.kind} data-needs-you-bot={item.botId}
          aria-label={`${item.botName}: ${text}`}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            openChat(needsYouItemPath(item));
          }}>
          <BotAvatar color={item.botColor} identity={item.botId} size={mobile ? 28 : 36} />
          <span className="grid min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-body2 font-medium" dir="auto">{item.botName}</span>
              <time dateTime={item.since} className="ms-auto shrink-0 text-[10.5px] text-muted-foreground">{formatRelativeTime(item.since)}</time>
            </span>
            <span className="my-0.5 line-clamp-2 break-words text-[13px] font-medium" dir="auto">{text}</span>
            <span className="truncate text-xs text-muted-foreground" dir="auto">{item.threadId ? feed.titleFor(item) || t`Conversations` : t`Main chat`}</span>
          </span>
          <ChevronRight aria-hidden size={16} className="shrink-0 text-muted-foreground" />
        </button>
        {data?.actions && !fallback ? <fieldset aria-label={t`Actions for ${text}`} aria-busy={busy || undefined}
          data-needs-you-actions={item.key} className="m-0 flex min-w-0 shrink-0 items-center max-sm:ms-auto max-sm:basis-full max-sm:justify-end border-0 p-0 pt-1">
          {held
            ? <Button variant="ghost" size="sm" className={mobile ? "min-h-11" : ""} disabled={disabled}
              onClick={() => void act(item, "raise_anyway")}>{t`Raise anyway`}</Button>
            : <>
              <Button variant="ghost" size={mobile ? "icon-lg" : "icon-sm"} disabled={disabled} aria-pressed={item.feedback === "useful"}
                aria-label={t`Useful`} title={t`Useful`} onClick={() => void act(item, "useful")}>
                <ThumbsUp aria-hidden="true" className={item.feedback === "useful" ? "fill-current" : ""} />
              </Button>
              <Button variant="ghost" size={mobile ? "icon-lg" : "icon-sm"} disabled={disabled} aria-pressed={item.feedback === "not_useful"}
                aria-label={t`Not useful`} title={t`Not useful`} onClick={() => void act(item, "not_useful")}>
                <ThumbsDown aria-hidden="true" className={item.feedback === "not_useful" ? "fill-current" : ""} />
              </Button>
              <Button variant="ghost" size={mobile ? "icon-lg" : "icon-sm"} disabled={disabled}
                aria-label={t`Mark as done`} title={t`Mark as done`} onClick={() => void act(item, "done")}>
                <Check aria-hidden="true" />
              </Button>
            </>}
        </fieldset> : null}
      </div>
      {busy ? <p role="status" className="px-2 text-[10.5px] text-muted-foreground">{t`Saving…`}</p> : null}
      {actionError === item.key && !busy
        ? <p role="alert" className="px-2 text-[10.5px] text-destructive">{t`Could not save this change. Try again.`}</p>
        : null}
    </li>;
  };

  const { count, decisions, extra, reviews, updates, news, alerts, missing } = feed;
  const chats = news.length;
  const partial = incomplete || !!cursor || feed.tasksMayBeTruncated || (!tasksLoading && missing.length > 0) || tasksError;
  const loading = (!data && !error) || tasksLoading;
  // Side conversations and groups expose a flag only. Never infer a message count from it.
  const newMessageCount = news.every(row => row.count && row.count < 100)
    ? news.reduce((sum, row) => sum + (row.count ?? 0), 0) : 0;
  const summary = [
    count ? (count === 1 ? t`1 pending decision` : t`${count} pending decisions`) : "",
    newMessageCount ? (newMessageCount === 1 ? t`1 new message` : t`${newMessageCount} new messages`) : "",
    chats ? (chats === 1 ? t`1 unread chat` : t`${chats} unread chats`) : "",
  ].filter(Boolean).join(" · ");
  const hasUpdates = news.length + updates.length + alerts.length + missing.length > 0;

  return <section data-testid="activity-feed" aria-label={t`Activity`} className="flex min-h-0 flex-1 flex-col">
    <header className="rk-window-buttons-clear shrink-0 border-b border-border px-4 py-3 md:px-6">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-lg" className="app-no-drag -ms-2" aria-label={t`Back to Micos`} onClick={onBack}>
          <ArrowLeft aria-hidden />
        </Button>
        <h1 className="text-2xl font-semibold tracking-tight">{t`Activity`}</h1>
      </div>
      {summary && <p className="mt-1 text-[13px] text-muted-foreground">{summary}</p>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5">
      <div className="mx-auto max-w-3xl space-y-4 pt-4">
          {loading ? <p role="status" className="text-xs text-muted-foreground">{t`Loading…`}</p> : null}
          {error || tasksError ? <p role="alert" className="text-xs text-destructive">{t`Could not refresh this list.`}</p> : null}
          {changed ? <p role="status" data-testid="needs-you-overview-changed" className="text-xs text-muted-foreground">
            {t`This item changed since you looked, so the list was updated. Check it and try again.`}
          </p> : null}
          {partial ? <p data-testid="needs-you-overview-incomplete" className="text-xs text-muted-foreground">
            {t`This list is incomplete: some items only appear in each Mico's chat.`}
          </p> : null}
          {!count && !hasUpdates && !partial && !loading && !error ?
            <p data-testid="needs-you-overview-empty" className="py-6 text-center text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p> : null}
          {count > 0 && <section data-needs-you-level="now" className="rounded-2xl border border-border bg-card px-2 pt-3">
            <h2 className="flex items-center gap-2 px-2 text-[13px] font-semibold text-warning">
              <span aria-hidden className="size-1.5 rounded-full bg-warning" />{t`Waiting for your reply`}
            </h2>
            <ul className="divide-y divide-border">
              {decisions.map(item => renderItem(item, false))}
              {extra.map(item => renderItem(item, false, true))}
              {reviews.map(({ bot, count }) => <li key={bot.id}>
                <Button variant="ghost" className="min-h-11 w-full justify-start" onClick={() => openChat(`/app/${encodeURIComponent(bot.id)}`)}>
                  <span className="truncate">{bot.name}</span>{count > 1 ? t`${count} conversations wait for you` : t`A conversation waits for you`}
                </Button>
              </li>)}
            </ul>
          </section>}
          {hasUpdates && <section data-needs-you-level="today">
            <h2 className="px-2 text-[13px] font-semibold">{t`What's new`}</h2>
            <ul className="divide-y divide-border">
              {updates.map(item => renderItem(item, false))}
              {news.map(row => {
                const path = row.group ? `/app/g/${encodeURIComponent(row.botId)}`
                  : needsYouItemPath(row);
                const newMessageCount = row.count;
                return <li key={path}><button type="button" data-activity-thread={path}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-start hover:bg-accent"
                  onClick={() => openChat(path)}>
                  {row.group ? <Users aria-hidden size={28} /> : <BotAvatar color={row.color} identity={row.botId} size={mobile ? 28 : 36} />}
                  <span className="grid min-w-0 flex-1">
                    <span className="flex items-baseline gap-2"><b className="truncate text-xs" dir="auto">{row.name}</b>
                      <time dateTime={row.since} className="ms-auto shrink-0 text-[11px] text-muted-foreground">{formatRelativeTime(row.since)}</time>
                    </span>
                    <span className="my-0.5 line-clamp-2 break-words text-[13px] font-medium" dir="auto">{row.title || t`New messages`}</span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span aria-hidden className="size-1.5 rounded-full bg-unread" />
                      {row.threadId ? t`Conversations` : row.group ? t`Group` : t`Main chat`}
                      {newMessageCount ? <span>· {newMessageCount >= 100 ? "99+" : newMessageCount === 1 ? t`1 new message` : t`${newMessageCount} new messages`}</span> : null}
                    </span>
                  </span>
                  <ChevronRight aria-hidden size={16} className="text-muted-foreground" />
                </button></li>;
              })}
              {!tasksLoading && missing.map(bot => <li key={bot.id}><Button variant="ghost" className="min-h-11 w-full justify-start"
                onClick={() => openChat(`/app/${encodeURIComponent(bot.id)}`)}>
                <span className="truncate">{bot.name}</span>{t`Conversations, new replies`}
              </Button></li>)}
            </ul>
            {alerts.length > 0 && <NeedsYouGroup groups={[]} activityEntries={alerts} mobile={mobile}
              openSpaceChat={(_, path) => openChat(path)} openMicoPc={openMicoPc} openModels={openModels} dismissRunErrors={dismissRunErrors} />}
          </section>}
          {cursor ? <Button variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>{t`Show more`}</Button> : null}
          {data?.actions && data.held.length > 0
            ? <Disclosure data-testid="needs-you-overview-held" className="border-t border-border pt-3"
              summary={<span className="text-sm font-semibold">{t`Held back`} <span className="text-xs font-normal text-muted-foreground tabular-nums">{data.held.length}</span></span>}>
              <p className="mb-1 mt-1 text-xs text-muted-foreground">
                {t`Kinds of items you said twice were not useful from that Mico. Approvals and questions are never held back.`}
              </p>
              <ul className="flex flex-col gap-0.5">{data.held.map((item) => renderItem(item, true))}</ul>
            </Disclosure>
            : null}
        </div>
    </div>
  </section>;
}
