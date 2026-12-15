import { useLingui } from "@lingui/react/macro";
import { NEEDS_YOU_PAGE_DEFAULT, NEEDS_YOU_PAGE_MAX, type NeedsYouItem, type NeedsYouList, type NeedsYouLevel } from "@mycellios/contracts";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@mycellios/ui-web/components/ui/sheet";
import { ListTodo, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { formatRelativeTime } from "../lib/relative-time";
import type { RpcClient } from "../lib/rpc";

/** While the list is offered, how often it is read again (only while the page is visible). */
const NEEDS_YOU_POLL_MS = 60_000;
/** After a failed read: the first retry, doubled each time up to the normal interval. */
const NEEDS_YOU_RETRY_MS = 5_000;
/** A refresh reads back at most this many extra pages to keep what the person already opened. */
const NEEDS_YOU_REFRESH_PAGES = 5;

type NeedsYouClient = { needsYou: Pick<RpcClient["needsYou"], "list"> };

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

type View = { client: NeedsYouClient; available: boolean; counts: NeedsYouList["counts"]; items: NeedsYouItem[]; nextCursor: string | null };

/**
 * The merged "Needs you" list (specs/proactive-micos, phase 3): one place, grouped Now and Today,
 * that says what needs the person across their Micos and which Mico raised it. It is absent unless
 * the server offers it (MYCELLIOS_CHIEF_OF_STAFF); the sidebar's own "Needs you" rows stay as they are.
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
  /** Each read takes a new number; an answer that is no longer the newest read is dropped. */
  const generation = useRef(0);
  /** How many items the person has on screen, so a refresh keeps the pages they opened. */
  const visible = useRef(0);
  const shown = view?.client === rpc ? view.items.length : 0;
  useEffect(() => {
    visible.current = shown;
  }, [shown]);

  useEffect(() => {
    let live = true;
    let loaded = false;
    let failures = 0;
    let timer: number | undefined;
    const schedule = (ms: number) => {
      if (live) timer = window.setTimeout(() => void load(), ms);
    };
    const load = async () => {
      if (document.visibilityState !== "visible") return schedule(NEEDS_YOU_POLL_MS);
      const mine = ++generation.current;
      const want = visible.current;
      try {
        const first: unknown = await rpc.needsYou.list(want > NEEDS_YOU_PAGE_DEFAULT ? { limit: Math.min(want, NEEDS_YOU_PAGE_MAX) } : {});
        if (!isList(first)) throw new Error("needs_you_invalid_answer");
        let items = first.items;
        let nextCursor = first.nextCursor;
        for (let pages = 0; first.available && nextCursor && items.length < want && pages < NEEDS_YOU_REFRESH_PAGES; pages += 1) {
          const page: unknown = await rpc.needsYou.list({ cursor: nextCursor, limit: Math.min(want - items.length, NEEDS_YOU_PAGE_MAX) });
          if (!isList(page)) throw new Error("needs_you_invalid_answer");
          items = appendItems(items, page.items);
          nextCursor = page.nextCursor;
        }
        if (!live) return;
        loaded = true;
        failures = 0;
        // A newer read (or a "Show more") started meanwhile: its answer wins; keep polling.
        if (mine === generation.current) {
          setView({ client: rpc, available: first.available, counts: first.counts, items, nextCursor });
          setError(false);
        }
        // Not offered on this server: stop asking until the page is opened again.
        if (!first.available) return;
        schedule(NEEDS_YOU_POLL_MS);
      } catch (cause) {
        if (!live) return;
        if (needsYouUnavailable(cause)) {
          setView({ client: rpc, available: false, counts: { now: 0, today: 0 }, items: [], nextCursor: null });
          return;
        }
        failures += 1;
        // Shown only once the list was there; before that it simply has not appeared yet.
        if (loaded) setError(true);
        schedule(Math.min(NEEDS_YOU_POLL_MS, NEEDS_YOU_RETRY_MS * 2 ** (failures - 1)));
      }
    };
    void load();
    return () => {
      live = false;
      generation.current += 1;
      window.clearTimeout(timer);
    };
  }, [rpc]);

  const data = view?.client === rpc ? view : null;
  if (!data?.available) return null;
  const { items, nextCursor: cursor } = data;
  const total = data.counts.now + data.counts.today;

  async function loadMore() {
    if (!cursor || loadingMore) return;
    const mine = ++generation.current;
    setLoadingMore(true);
    try {
      const page: unknown = await rpc.needsYou.list({ cursor });
      if (!isList(page)) throw new Error("needs_you_invalid_answer");
      // A refresh replaced the list meanwhile: this page belongs to the old one.
      if (mine !== generation.current) return;
      setView((current) => current && current.client === rpc
        ? { ...current, items: appendItems(current.items, page.items), nextCursor: page.nextCursor }
        : current);
    } catch {
      if (mine === generation.current) setError(true);
    } finally {
      setLoadingMore(false);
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
  const levels: { level: NeedsYouLevel; title: string; hint: string }[] = [
    { level: "now", title: t`Now`, hint: t`Decisions and problems that cannot wait.` },
    { level: "today", title: t`Today`, hint: t`Can wait until you next look at this list.` },
  ];

  return <section aria-label={t`What needs you`} className="px-1 pt-2">
    <Button variant="ghost" data-testid="needs-you-overview-open" aria-haspopup="dialog" aria-expanded={open}
      className={`w-full justify-start gap-2 px-1.5 ${mobile ? "min-h-11 text-[13px]" : "min-h-7 text-xs"}`}
      onClick={() => setOpen(true)}>
      <ListTodo aria-hidden="true" size={14} />
      <span className="min-w-0 truncate">{t`Everything that needs you`}</span>
      {total > 0 ? <span className="ms-auto rounded-full bg-muted px-1.5 text-[10.5px] font-medium leading-4 tabular-nums" aria-label={t`${total} items`}>{total}</span> : null}
    </Button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side={mobile ? "bottom" : "right"} showCloseButton={false}
        className={`gap-0 overflow-hidden motion-reduce:transition-none ${mobile ? "max-h-[85dvh] rounded-t-2xl" : ""}`}>
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <SheetTitle>{t`Needs you`}</SheetTitle>
          <SheetClose render={<Button variant="ghost" size="icon" className="size-11" aria-label={t`Close`} />}>
            <X aria-hidden="true" />
          </SheetClose>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetDescription className="text-xs text-muted-foreground">
            {t`What your Micos need from you, without opening each chat. Each item says which Mico raised it.`}
          </SheetDescription>
          {error ? <p role="alert" className="text-xs text-destructive">{t`Could not refresh this list.`}</p> : null}
          {items.length === 0
            ? <p data-testid="needs-you-overview-empty" className="py-6 text-center text-sm text-muted-foreground">{t`Nothing needs you right now.`}</p>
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
                  {inLevel.map((item) => {
                    const text = describe(item);
                    return <li key={item.key}>
                      <button type="button" data-needs-you-item={item.kind}
                        aria-label={`${item.botName}: ${text}`}
                        className="flex min-h-11 w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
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
                    </li>;
                  })}
                </ul>
              </section>;
            })}
          {cursor ? <Button variant="ghost" disabled={loadingMore} onClick={() => void loadMore()}>{t`Show more`}</Button> : null}
        </div>
      </SheetContent>
    </Sheet>
  </section>;
}
