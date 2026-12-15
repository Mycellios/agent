import { useLingui } from "@lingui/react/macro";
import type { NeedsYouItem, NeedsYouList, NeedsYouLevel } from "@mycellios/contracts";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@mycellios/ui-web/components/ui/sheet";
import { ListTodo, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { formatRelativeTime } from "../lib/relative-time";
import type { RpcClient } from "../lib/rpc";

/** While the list is offered, how often it is read again (only while the page is visible). */
const NEEDS_YOU_POLL_MS = 60_000;

type NeedsYouClient = { needsYou: Pick<RpcClient["needsYou"], "list"> };

/** Where an item leads: the chat (or conversation) to act in; a question opens its answer box. */
export function needsYouItemPath(item: Pick<NeedsYouItem, "botId" | "kind" | "threadId">): string {
  const params = new URLSearchParams();
  if (item.kind === "question" || item.kind === "approval") params.set("respond", "1");
  if (item.threadId) params.set("task", item.threadId);
  const query = params.toString();
  return `/app/${encodeURIComponent(item.botId)}${query ? `?${query}` : ""}`;
}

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
  const [list, setList] = useState<{ client: NeedsYouClient; data: NeedsYouList } | null>(null);
  const [more, setMore] = useState<NeedsYouItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    let loaded = false;
    let timer: number | undefined;
    const load = async () => {
      if (document.visibilityState === "visible") {
        try {
          const data = await rpc.needsYou.list({});
          if (!live) return;
          loaded = true;
          setList({ client: rpc, data });
          setMore([]);
          setCursor(data.nextCursor);
          setError(false);
          // Not offered on this server: stop asking until the page is opened again.
          if (!data.available) return;
        } catch {
          // A server that never answered (an older one without the list) is not asked again.
          if (!live || !loaded) return;
          setError(true);
        }
      }
      if (live) timer = window.setTimeout(() => void load(), NEEDS_YOU_POLL_MS);
    };
    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [rpc]);

  const data = list?.client === rpc ? list.data : null;
  if (!data?.available) return null;
  const items = [...data.items, ...more];
  const total = data.counts.now + data.counts.today;

  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await rpc.needsYou.list({ cursor });
      setMore((current) => [...current, ...page.items]);
      setCursor(page.nextCursor);
    } catch {
      setError(true);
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
