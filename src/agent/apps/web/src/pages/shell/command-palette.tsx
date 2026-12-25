import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Bot, Group, SearchFilter, SearchHit } from "@mycellios/contracts";
import { searchHitListKey } from "@mycellios/core";
import {
  BotAvatar,
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Kbd,
} from "@mycellios/ui-web";
import { ArrowDown, ArrowRightToLine, ArrowUp, CornerDownLeft, LoaderCircle, type LucideIcon, Search, Settings, Users } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  type UIEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Highlighted, ResultIcon, searchHitSection } from "../SpaceSearch";

/** Server results wait this long after the last keystroke; local results show at once. */
const SEARCH_DEBOUNCE_MS = 150;
/** "All" previews a few results of each kind; a tab shows every result of its kind. */
const ALL_SECTION_LIMIT = 5;
/** Without text, "All" mounts only the rows Cmd/Ctrl+1–9 can reach; tabs list everything. */
const SHORTCUT_ROWS = 9;
/** Pixels from the bottom of the list at which the next page of a kind loads. */
const LOAD_MORE_MARGIN = 120;

export type GlobalSearchPage = { hits: SearchHit[]; more?: boolean };
export type GlobalSearchSetting = { id: string; label: string; detail?: string; keywords?: string };
export type GlobalSearchAction = { id: string; label: string; detail?: string; keywords?: string; icon: LucideIcon; run: () => void };

/** Focus once the dialog has noted where to return it. Touch keeps the dialog's own focus, so no keyboard pops up. */
function focusSearchInput(input: HTMLInputElement | null) {
  if (!input || window.matchMedia?.("(pointer: coarse)").matches) return;
  queueMicrotask(() => input.focus({ preventScroll: true }));
}

function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  // platform is deprecated but still the most reliable Apple check in browsers.
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function fold(value: string) {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase().trim();
}

/** Exact name first, then names that start with the text, a word that does, the name, title, then the rest. */
export function botRank(bot: Bot, query: string): number | null {
  const needle = fold(query);
  if (!needle) return 0;
  const name = fold(bot.name);
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.split(/[\s\-_]+/u).some((word) => word.startsWith(needle))) return 2;
  if (name.includes(needle)) return 3;
  if (fold(bot.title).includes(needle)) return 4;
  if (fold(bot.description).includes(needle)) return 5;
  return fold(`${bot.name} ${bot.title} ${bot.description} ${bot.preview}`).includes(needle) ? 6 : null;
}

function textMatches(text: string, query: string) {
  const content = fold(text);
  return fold(query).split(/\s+/).every((word) => content.includes(word));
}

/** Today shows the time; other days the date. */
export function searchResultTime(iso: string | undefined, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const locale = i18n.locale || "en";
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }).format(date);
}

type Tab = "all" | "micos" | "groups" | "messages" | "files" | "routines";
const TABS: Tab[] = ["all", "micos", "groups", "messages", "files", "routines"];

function tabLabel(tab: Tab) {
  switch (tab) {
    case "all":
      return t`All`;
    case "micos":
      return t`Micos`;
    case "groups":
      return t`Groups`;
    case "messages":
      return t`Messages`;
    case "files":
      return t`Files`;
    case "routines":
      return t`Routines`;
  }
}

/** The server kind a tab asks for; Micos and groups are matched here instead. */
function serverFilter(tab: Tab): SearchFilter | null {
  if (tab === "micos" || tab === "groups") return null;
  return tab;
}

type SectionKey = "micos" | "groups" | "messages" | "files" | "links" | "routines" | "actions" | "settings";

function sectionLabel(key: SectionKey) {
  switch (key) {
    case "micos":
      return t`Micos`;
    case "groups":
      return t`Groups`;
    case "messages":
      return t`Messages`;
    case "files":
      return t`Files`;
    case "links":
      return t`Links`;
    case "routines":
      return t`Routines`;
    case "actions":
      return t`Actions`;
    case "settings":
      return t`Settings`;
  }
}

type Row = { key: string; run: () => void; content: ReactNode };
type Section = { key: SectionKey; total: number; more: boolean; rows: Row[] };

function NamedRow({ name, detail, time, query, extra }: { name: string; detail?: string; time?: string; query: string; extra?: ReactNode }) {
  return (
    <>
      <span className="max-w-[45%] shrink-0 truncate font-medium text-foreground" dir="auto">
        <Highlighted text={name} query={query} />
      </span>
      {extra}
      {detail ? (
        <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
          <Highlighted text={detail} query={query} />
        </span>
      ) : (
        <span className="flex-1" />
      )}
      {time ? <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{time}</span> : null}
    </>
  );
}

function IconBox({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground" aria-hidden>
      <Icon size={15} />
    </span>
  );
}

function hitOwner(hit: SearchHit) {
  return hit.groupName ?? hit.botName ?? "";
}

/**
 * Global search: one window that finds Micos, groups, messages, files, routines, actions and
 * settings. Micos, groups, actions and settings match here at once; messages, files and
 * routines come from the server a moment after typing stops, and page as the list scrolls.
 */
export function CommandPalette({
  open,
  onOpenChange,
  bots,
  groups = [],
  onSelectBot,
  onSelectGroup,
  search,
  onSelectHit,
  settings = [],
  onSelectSetting,
  actions = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bots: Bot[];
  groups?: Group[];
  onSelectBot: (botId: string) => void;
  onSelectGroup?: (groupId: string) => void;
  search?: (q: string, filter: SearchFilter, offset?: number) => Promise<GlobalSearchPage>;
  onSelectHit?: (hit: SearchHit) => void;
  settings?: GlobalSearchSetting[];
  onSelectSetting?: (id: string) => void;
  actions?: GlobalSearchAction[];
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  // Server results carry the request they answer, so an older answer is never shown or opened.
  const [result, setResult] = useState<{ key: string; search: typeof search; hits: SearchHit[]; more: boolean; failed: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const [modKey, setModKey] = useState("⌘");
  const [selected, setSelected] = useState("");
  const request = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const needle = query.trim();
  const visibleTabs = search ? TABS : (["all", "micos", "groups"] as Tab[]);

  useEffect(() => {
    setModKey(isApplePlatform() ? "⌘" : "Ctrl");
  }, []);

  useEffect(() => {
    if (open) return;
    setQuery("");
    setTab("all");
  }, [open]);

  const filter = serverFilter(tab);
  // Messages and the mixed list need text; files and routines also list without it.
  const wantsServer = Boolean(search) && open && filter !== null && (needle.length > 0 || filter === "files" || filter === "routines");
  const resultKey = `${filter}\n${needle}`;
  const current = wantsServer && result?.key === resultKey && result.search === search ? result : null;
  const hits = useMemo(() => current?.hits ?? [], [current]);
  const more = current?.more ?? false;
  const failed = current?.failed ?? false;
  const loading = wantsServer && !current;
  useEffect(() => {
    const sequence = ++request.current;
    setResult(null);
    setLoadingMore(false);
    if (!wantsServer || !search || !filter) return;
    const answer = { key: `${filter}\n${needle}`, search };
    const timer = window.setTimeout(() => {
      search(needle, filter).then(
        (page) => {
          if (sequence !== request.current) return;
          setResult({ ...answer, hits: page.hits, more: filter !== "all" && Boolean(page.more), failed: false });
        },
        () => {
          if (sequence !== request.current) return;
          setResult({ ...answer, hits: [], more: false, failed: true });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [wantsServer, search, needle, filter, retry]);

  const loadMore = useCallback(() => {
    if (!search || !filter || filter === "all" || !more || loading || loadingMore) return;
    const sequence = request.current;
    setLoadingMore(true);
    search(needle, filter, hits.length).then(
      (page) => {
        if (sequence !== request.current) return;
        setResult((previous) => {
          if (!previous) return previous;
          const seen = new Set(previous.hits.map(searchHitListKey));
          return {
            ...previous,
            hits: [...previous.hits, ...page.hits.filter((hit) => !seen.has(searchHitListKey(hit)))],
            more: Boolean(page.more),
          };
        });
        setLoadingMore(false);
      },
      () => {
        if (sequence !== request.current) return;
        setLoadingMore(false);
        setResult((previous) => previous && { ...previous, failed: true });
      },
    );
  }, [search, filter, more, loading, loadingMore, needle, hits.length]);

  function onListScroll(event: UIEvent<HTMLDivElement>) {
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight < LOAD_MORE_MARGIN) loadMore();
  }

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const botColor = useCallback((id: string) => bots.find((bot) => bot.id === id)?.color, [bots]);

  const sections = useMemo<Section[]>(() => {
    const preview = tab === "all" && needle.length > 0;
    const cap = <T,>(items: T[]) => (preview ? items.slice(0, ALL_SECTION_LIMIT) : items);
    const blankAll = tab === "all" && !needle;
    const list: Section[] = [];

    if (tab === "all" || tab === "micos") {
      const ranked = !needle
        ? bots
        : bots
            .map((bot) => ({ bot, rank: botRank(bot, needle) }))
            .filter((entry): entry is { bot: Bot; rank: number } => entry.rank !== null)
            .sort((left, right) => left.rank - right.rank)
            .map((entry) => entry.bot);
      list.push({
        key: "micos",
        total: ranked.length,
        more: false,
        rows: (blankAll ? ranked.slice(0, SHORTCUT_ROWS) : cap(ranked)).map((bot) => ({
          key: `bot:${bot.id}`,
          run: () => onSelectBot(bot.id),
          content: (
            <>
              <BotAvatar color={bot.color} identity={bot.id} size={20} status={bot.status} />
              <NamedRow name={bot.name} detail={bot.title.trim() || bot.preview.trim()} query={needle} />
            </>
          ),
        })),
      });
    }

    if ((tab === "all" || tab === "groups") && onSelectGroup) {
      const matched = groups.filter((group) => !group.archivedAt && (!needle || textMatches(`${group.name} ${group.purpose ?? ""}`, needle)));
      list.push({
        key: "groups",
        total: matched.length,
        more: false,
        // Groups fill whatever numbered rows the Micos left free.
        rows: (blankAll ? matched.slice(0, Math.max(ALL_SECTION_LIMIT, SHORTCUT_ROWS - (list[0]?.rows.length ?? 0))) : cap(matched)).map((group) => ({
          key: `group:${group.id}`,
          run: () => onSelectGroup(group.id),
          content: (
            <>
              <IconBox icon={Users} />
              <NamedRow name={group.name} detail={group.purpose?.trim() || group.preview.trim()} query={needle} />
            </>
          ),
        })),
      });
    }

    // Micos and groups are listed above, so the server's name matches would repeat them.
    const serverHits = hits.filter((hit) => hit.kind !== "conversation");
    for (const key of ["messages", "files", "links", "routines"] as const) {
      const items = serverHits.filter((hit) => searchHitSection(hit) === key);
      list.push({
        key,
        total: items.length,
        more: tab !== "all" && more,
        rows: cap(items).map((hit) => ({
          key: `hit:${searchHitListKey(hit)}`,
          run: () => onSelectHit?.(hit),
          content:
            hit.kind === "message" ? (
              <>
                <ResultIcon hit={hit} colorFor={botColor} />
                <span className="max-w-[30%] shrink-0 truncate font-medium text-foreground" dir="auto">
                  {hitOwner(hit) || hit.title}
                </span>
                {hit.fromUser ? (
                  <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground">{t`You`}</span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
                  <Highlighted text={hit.snippet} query={needle} />
                </span>
                <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{searchResultTime(hit.at)}</span>
              </>
            ) : hit.kind === "file" ? (
              <>
                <ResultIcon hit={hit} colorFor={botColor} />
                <NamedRow name={hit.title} detail={hitOwner(hit)} time={searchResultTime(hit.at)} query={needle} />
              </>
            ) : hit.kind === "routine" && hit.botId ? (
              <>
                <BotAvatar color={botColor(hit.botId) ?? bots[0]?.color ?? ""} identity={hit.botId} size={20} />
                <NamedRow name={hit.title} detail={hitOwner(hit)} query={needle} />
              </>
            ) : (
              <>
                <ResultIcon hit={hit} colorFor={botColor} />
                <NamedRow name={hit.title} detail={hitOwner(hit)} query={needle} />
              </>
            ),
        })),
      });
    }

    if (tab === "all" && needle) {
      const matchedActions = actions.filter((action) => textMatches(`${action.label} ${action.detail ?? ""} ${action.keywords ?? ""}`, needle));
      list.push({
        key: "actions",
        total: matchedActions.length,
        more: false,
        rows: matchedActions.map((action) => ({
          key: `action:${action.id}`,
          run: action.run,
          content: (
            <>
              <IconBox icon={action.icon} />
              <NamedRow name={action.label} detail={action.detail} query={needle} />
            </>
          ),
        })),
      });
      const matchedSettings = settings.filter((setting) => textMatches(`${setting.label} ${setting.detail ?? ""} ${setting.keywords ?? ""}`, needle));
      list.push({
        key: "settings",
        total: matchedSettings.length,
        more: false,
        rows: matchedSettings.map((setting) => ({
          key: `setting:${setting.id}`,
          run: () => onSelectSetting?.(setting.id),
          content: (
            <>
              <IconBox icon={Settings} />
              <NamedRow name={setting.label} detail={setting.detail ?? t`Settings`} query={needle} />
            </>
          ),
        })),
      });
    }
    return list.filter((section) => section.rows.length > 0);
  }, [tab, needle, bots, groups, hits, more, actions, settings, botColor, onSelectBot, onSelectGroup, onSelectHit, onSelectSetting]);

  const flatRows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);

  // Keep the first result selected as the list changes, like typing into a command palette.
  useEffect(() => {
    setSelected(flatRows[0]?.key ?? "");
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [tab, needle]);
  useEffect(() => {
    if (!flatRows.some((row) => row.key === selected)) setSelected(flatRows[0]?.key ?? "");
  }, [flatRows, selected]);

  function activate(row: Row) {
    row.run();
    close();
  }

  function cycleTab(step: 1 | -1) {
    const index = visibleTabs.indexOf(tab);
    setTab(visibleTabs[(index + step + visibleTabs.length) % visibleTabs.length] ?? "all");
  }

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      cycleTab(event.shiftKey ? -1 : 1);
      return;
    }
    // Cmd/Ctrl+1–9 opens that result.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
      const row = flatRows[Number(event.key) - 1];
      if (!row) return;
      event.preventDefault();
      activate(row);
    }
  }

  const searching = loading && flatRows.length === 0;
  const nothing = !loading && !failed && flatRows.length === 0 && (needle.length > 0 || tab !== "all");
  const typeToSearch = tab === "messages" && !needle;

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Search`}
      description={t`Search Micos, messages, files, routines and settings`}
      className="sm:max-w-2xl"
    >
      <Command
        shouldFilter={false}
        loop
        value={selected}
        onValueChange={setSelected}
        className="rounded-xl! bg-popover"
        data-testid="command-palette"
      >
        <CommandInput
          ref={focusSearchInput}
          value={query}
          onValueChange={setQuery}
          onKeyDown={onInputKeyDown}
          placeholder={t`Search`}
          autoCapitalize="none"
          spellCheck={false}
          data-testid="command-palette-search"
        />
        <div role="tablist" aria-label={t`Show results`} data-testid="search-filters" className="flex flex-wrap gap-1 border-b border-border px-3 py-2">
          {visibleTabs.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setTab(value)}
              className={`rounded-full px-2.5 py-1 text-[12px] transition-colors ${
                tab === value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {tabLabel(value)}
            </button>
          ))}
        </div>
        <CommandList ref={listRef} onScroll={onListScroll} className="max-h-[26rem]" aria-label={t`Results`} data-testid="command-palette-list">
          {sections.map((section) => (
            <CommandGroup
              key={section.key}
              data-testid={`search-section-${section.key}`}
              heading={
                <span className="flex w-full items-baseline justify-between">
                  <span>{sectionLabel(section.key)}</span>
                  <span className="tabular-nums">{section.more ? `${section.total}+` : section.total}</span>
                </span>
              }
            >
              {section.rows.map((row, index) => (
                <CommandItem
                  key={row.key}
                  value={row.key}
                  onSelect={() => activate(row)}
                  data-search-row
                  className="group/row items-center gap-2.5 rounded-lg px-2.5 py-2 text-[14px]"
                >
                  {row.content}
                  <Kbd className="hidden shrink-0 group-data-[selected=true]/row:inline-flex" aria-hidden>
                    <CornerDownLeft size={12} />
                  </Kbd>
                  {!needle && section.key === "micos" && index < 9 && tab === "all" ? (
                    <Kbd className="shrink-0 group-data-[selected=true]/row:hidden" aria-hidden>{`${modKey}${index + 1}`}</Kbd>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
          {searching || loadingMore ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-muted-foreground" aria-live="polite">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              <Trans>Searching…</Trans>
            </div>
          ) : null}
          {failed && !loading ? (
            <div className="flex items-center justify-between gap-2 px-3 py-3 text-[13px] text-muted-foreground" role="alert">
              <Trans>Search failed</Trans>
              <button type="button" className="rounded-md px-2 py-1 hover:bg-accent hover:text-foreground" onClick={() => setRetry((value) => value + 1)}>
                <Trans>Retry</Trans>
              </button>
            </div>
          ) : null}
          {typeToSearch ? (
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-[13px] text-muted-foreground">
              <Search size={20} aria-hidden />
              <Trans>Type to search messages</Trans>
            </div>
          ) : nothing && !searching ? (
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-[13px] text-muted-foreground" data-testid="search-empty">
              <Search size={20} aria-hidden />
              <Trans>No results</Trans>
            </div>
          ) : null}
        </CommandList>
        <div className="hidden flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-2 text-[12px] text-muted-foreground md:flex" aria-hidden>
          <span className="flex items-center gap-1"><Kbd><ArrowUp size={12} /></Kbd><Kbd><ArrowDown size={12} /></Kbd><Trans>Navigate</Trans></span>
          <span className="flex items-center gap-1"><Kbd><CornerDownLeft size={12} /></Kbd><Trans>Open</Trans></span>
          <span className="flex items-center gap-1"><Kbd><ArrowRightToLine size={12} /></Kbd><Trans>Filter</Trans></span>
          <span className="flex items-center gap-1"><Kbd>{modKey}</Kbd><Kbd>1–9</Kbd><Trans>Jump</Trans></span>
          <span className="flex items-center gap-1"><Kbd>Esc</Kbd><Trans>Close</Trans></span>
        </div>
      </Command>
    </CommandDialog>
  );
}

export type CommandPaletteHandle = { open: () => void; toggle: () => void };

/** Owns the open state, so opening the palette does not render the screen behind it. */
export function CommandPaletteHost({
  ref,
  ...props
}: Omit<Parameters<typeof CommandPalette>[0], "open" | "onOpenChange"> & { ref?: Ref<CommandPaletteHandle> }) {
  const [open, setOpen] = useState(false);
  useImperativeHandle(ref, () => ({ open: () => setOpen(true), toggle: () => setOpen((value) => !value) }), []);
  return <CommandPalette {...props} open={open} onOpenChange={setOpen} />;
}

export { isCommandPaletteHotkey } from "./command-palette-hotkey";
