import { useLingui } from "@lingui/react/macro";
import {
  NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX, type NeedsYouAction, type NeedsYouItem, type NeedsYouList, type NeedsYouLevel,
} from "@mycellios/contracts";
import { BotAvatar, Button, Disclosure } from "@mycellios/ui-web";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@mycellios/ui-web/components/ui/sheet";
import { Check, ChevronRight, ListTodo, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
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
export function needsYouItemPath(item: Pick<NeedsYouItem, "botId" | "kind" | "threadId">): string {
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

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3): one place, grouped Now and Today,
 * that says what needs the person across their Micos and which Mico raised it. It is absent unless
 * the server offers it (MYCELLIOS_CHIEF_OF_STAFF, on unless turned off); the sidebar's own "Needs you" rows stay as they are.
 */
export function NeedsYouOverview({ rpc, openChat, mobile = false }: {
  rpc: NeedsYouClient;
  /** Opens a chat path in the current Space. */
  openChat: (path: string) => void;
  mobile?: boolean;
}) {
  const { t } = useLingui();
  const headingPrefix = useId();
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState(false);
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
    let loaded = false;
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
        loaded = true;
        failures = 0;
        setView({ client: rpc, available: true, counts, items, nextCursor, truncated, actions, held });
        setError(false);
        schedule(NEEDS_YOU_POLL_MS);
        return true;
      } catch (cause) {
        if (!newest()) return false;
        if (needsYouUnavailable(cause)) return unavailable();
        failures += 1;
        // Shown only once the list was there; before that it simply has not appeared yet.
        if (loaded) setError(true);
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
  }, [rpc]);

  const data = view?.client === rpc ? view : null;
  if (!data?.available) return null;
  const { items, nextCursor } = data;
  const total = data.counts.now + data.counts.today;
  /** "Show more" stops at the most one read rebuilds; past it the list says it is incomplete. */
  const atExtentMax = items.length >= NEEDS_YOU_EXTENT_MAX;
  const cursor = atExtentMax ? null : nextCursor;
  const incomplete = data.truncated || (atExtentMax && !!nextCursor);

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

  const describe = (item: NeedsYouItem) => {
    switch (item.kind) {
      case "approval":
        return t`Waiting for your approval`;
      case "question":
        return item.detail ?? t`Waiting for your answer`;
      case "takeover":
        return t`Waiting for you to take over`;
      case "failed_work":
        return t`A turn stopped with an error`;
      case "failed_routine":
        return item.detail ? t`Routine failed: ${item.detail}` : t`A routine failed`;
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
  const renderItem = (item: NeedsYouItem, held: boolean) => {
    const text = describe(item);
    const busy = pending?.key === item.key;
    const disabled = pending !== null;
    return <li key={item.key} className="flex flex-col">
      <div className="flex items-start gap-1">
        <button type="button" data-needs-you-item={item.kind}
          aria-label={`${item.botName}: ${text}`}
          className="flex min-h-11 min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            setOpen(false);
            openChat(needsYouItemPath(item));
          }}>
          <BotAvatar color={item.botColor} identity={item.botId} size={28} />
          <span className="grid min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-body2 font-medium" dir="auto">{item.botName}</span>
              <time dateTime={item.since} className="shrink-0 text-[10.5px] text-muted-foreground">{formatRelativeTime(item.since)}</time>
            </span>
            <span className="line-clamp-2 break-words text-xs leading-4 text-muted-foreground" dir="auto">{text}</span>
          </span>
        </button>
        {data.actions ? <fieldset aria-label={t`Actions for ${text}`} aria-busy={busy || undefined}
          data-needs-you-actions={item.key} className="m-0 flex min-w-0 shrink-0 items-center border-0 p-0 pt-1">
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

  const levels: { level: NeedsYouLevel; title: string; hint: string }[] = [
    { level: "now", title: t`Now`, hint: t`Decisions and problems that cannot wait.` },
    { level: "today", title: t`Today`, hint: t`Can wait until you next look at this list.` },
  ];

  return <section aria-label={t`What needs you`} className="px-1 pt-2">
    <Button variant="ghost" data-testid="needs-you-overview-open" aria-haspopup="dialog" aria-expanded={open}
      className={`w-full justify-start gap-2 px-1.5 ${mobile ? "min-h-11 text-[13px]" : "min-h-7 text-xs"}`}
      onClick={() => setOpen(true)}>
      <ListTodo aria-hidden="true" size={14} />
      <span className="min-w-0 truncate">{t`View all pending items`}</span>
      <ChevronRight aria-hidden className="ms-auto size-3.5 text-muted-foreground" />
    </Button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side={mobile ? "bottom" : "right"} showCloseButton={false}
        className={`gap-0 overflow-hidden motion-reduce:transition-none ${mobile ? "max-h-[85dvh] rounded-t-2xl" : ""}`}>
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <SheetTitle className="flex items-center gap-2">{t`Needs you`}
            {total > 0 ? <span className="rounded-full bg-muted px-1.5 text-[10.5px] font-medium leading-4 tabular-nums" aria-label={t`${total} items`}>{total}</span> : null}
          </SheetTitle>
          <SheetClose render={<Button variant="ghost" size="icon" className="size-11" aria-label={t`Close`} />}>
            <X aria-hidden="true" />
          </SheetClose>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetDescription className="text-xs text-muted-foreground">
            {t`What your Micos need from you, without opening each chat. Each item says which Mico raised it.`}
          </SheetDescription>
          {error ? <p role="alert" className="text-xs text-destructive">{t`Could not refresh this list.`}</p> : null}
          {changed ? <p role="status" data-testid="needs-you-overview-changed" className="text-xs text-muted-foreground">
            {t`This item changed since you looked, so the list was updated. Check it and try again.`}
          </p> : null}
          {incomplete ? <p data-testid="needs-you-overview-incomplete" className="text-xs text-muted-foreground">
            {t`This list is incomplete: some items only appear in each Mico's chat.`}
          </p> : null}
          {/* An incomplete list never says that nothing needs the person: the notice above stands instead. */}
          {items.length === 0
            ? incomplete ? null : <p data-testid="needs-you-overview-empty" className="py-6 text-center text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p>
            : levels.map(({ level, title, hint }) => {
              const inLevel = items.filter((item) => item.level === level);
              if (inLevel.length === 0) return null;
              const count = data.counts[level];
              const headingId = `${headingPrefix}-${level}`;
              return <section key={level} aria-labelledby={headingId} data-needs-you-level={level}>
                <h3 id={headingId} className="flex items-baseline gap-2 text-sm font-semibold">
                  <span>{title}</span>
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">{count}</span>
                </h3>
                <p className="mb-1 text-xs text-muted-foreground">{hint}</p>
                <ul className="flex flex-col gap-0.5">
                  {inLevel.map((item) => renderItem(item, false))}
                </ul>
              </section>;
            })}
          {cursor ? <Button variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>{t`Show more`}</Button> : null}
          {data.actions && data.held.length > 0
            ? <Disclosure data-testid="needs-you-overview-held" className="border-t border-border pt-3"
              summary={<span className="text-sm font-semibold">{t`Held back`} <span className="text-xs font-normal text-muted-foreground tabular-nums">{data.held.length}</span></span>}>
              <p className="mb-1 mt-1 text-xs text-muted-foreground">
                {t`Kinds of items you said twice were not useful from that Mico. Approvals and questions are never held back.`}
              </p>
              <ul className="flex flex-col gap-0.5">{data.held.map((item) => renderItem(item, true))}</ul>
            </Disclosure>
            : null}
        </div>
      </SheetContent>
    </Sheet>
  </section>;
}
