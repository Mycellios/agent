import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import {
  type DashboardEntry,
  dashboardSections,
  readDashboardSnapshot,
  resolveDashboardBoard,
  boardNarrative,
} from "@mycellios/contracts";
import { withSandboxedArtifactCsp } from "@mycellios/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@mycellios/ui-web";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  Code2,
  Ellipsis,
  FileText,
  FolderOpen,
  GripVertical,
  LayoutDashboard,
  ListChecks,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  Target,
} from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import { ArtifactShareButton } from "../components/ArtifactShareButton";
import { newClientId } from "../lib/client-id";
import { DashboardChat, type DashboardChatTarget, type DashboardChatProps } from "./DashboardChat";
import { desktopDragClass } from "../lib/desktop";
import { useSpaceQueries } from "../lib/query";
import type { RpcClient } from "../lib/rpc";
import { DashboardBoard } from "./DashboardBoard";
import { ChartExplorer, ChartSelection, ChartToggle, DashboardChart } from "./DashboardChart";
import { EmptyField } from "./DashboardMotion";
import { ink, monotone } from "./DashboardPlot";
import { composeLayout, type Layout, nearestSize, readLayout, sizesFor } from "./dashboard-layout";
import { useDashboardSync } from "./DashboardSync";
import { DashboardSchedule } from "./DashboardSchedule";
import "./dashboard.css";

type Props = DashboardChatProps & {
  scope: string;
  activeBotId?: string;
  client: RpcClient;
  onOpenNavigation: () => void;
  onCreateBot: () => void;
};

function isReport(item: DashboardEntry) {
  return item.content.kind === "markdown" || item.content.kind === "html";
}

function alignTabIndicator(panel: HTMLElement) {
  const active = panel.querySelector<HTMLElement>('.panel-tabs [role="tab"][aria-selected="true"]');
  const list = active?.parentElement;
  if (!active || !list) return;
  list.style.setProperty("--tab-left", active.offsetLeft + "px");
  list.style.setProperty("--tab-width", active.offsetWidth + "px");
  list.style.setProperty("--tab-height", active.offsetHeight + "px");
}

export function DashboardWorkspace(props: Props) {
  const { t, i18n } = useLingui();
  const { client, bots, scope } = props;
  const availableBots = bots.filter((bot) => !bot.archivedAt);
  const defaultBotId = availableBots.find((bot) => bot.id === props.activeBotId)?.id ?? availableBots[0]?.id;
  const [params, setParams] = useSearchParams();
  const [chat, setChat] = useState<DashboardChatTarget>();
  const [open, setOpen] = useState(false);
  const origin = useRef<HTMLElement | null>(null);
  const launch = useRef<HTMLButtonElement>(null);
  function fold() {
    setOpen(false);
    requestAnimationFrame(() => (origin.current?.isConnected ? origin.current : launch.current)?.focus({ preventScroll: true }));
  }
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const listing = useQuery({
    queryKey: ["dashboard", scope],
    queryFn: () => client.artifacts.dashboard(),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const refs = listing.data ?? [];
  const [schedule, setSchedule] = useState<DashboardEntry>();
  const readings = useQuery({
    queryKey: ["dashboard-readings", scope],
    queryFn: () => client.artifacts.dashboardReadings(),
    enabled: refs.length > 0,
    refetchInterval: 30000,
  });
  const readingFor = (id: string) => readings.data?.find((row) => row.familyId === id);
  const versions = useQueries({
    queries: refs.map((ref) => ({
      queryKey: ["dashboard-version", scope, ref.id],
      staleTime: Infinity,
      refetchOnMount: false as const,
      queryFn: async () => {
        const file = await client.artifacts.getById({ artifactId: ref.id });
        if (file.botId !== ref.botId || file.id !== ref.id)
          throw Error("Dashboard version mismatch");
        return { ...readDashboardSnapshot(file.contentBase64), runId: file.runId };
      },
    })),
  });
  // Keep the previous, fully bound version mounted until its replacement is ready.
  const previousItems = useRef(new Map<string, DashboardEntry>());
  const items = refs.flatMap((ref, index) => {
    const data = versions[index]?.data;
    const previous = previousItems.current.get(ref.familyId);
    return data ? [{ ...data, ...ref }] : previous && previous.botId === ref.botId && versions[index]?.isPending ? [previous] : [];
  });
  useLayoutEffect(() => {
    previousItems.current = new Map(items.map(item => [item.familyId, item]));
  });
  const layoutKey = "mycellios.dashboard:" + scope;
  const [layout, setLayout] = useState(() => readLayout(layoutKey));
  const [notice, setNotice] = useState("");
  function visibleLayout(next: Pick<Layout, "order" | "sizes" | "main">) {
    const valid = new Set(refs.map((item) => item.familyId));
    return {
      order: next.order.filter((id) => valid.has(id)),
      sizes: Object.fromEntries(Object.entries(next.sizes).filter(([id]) => valid.has(id))),
      main: next.main && valid.has(next.main) ? next.main : null,
    };
  }
  const layoutSync = useDashboardSync(
    client,
    layoutKey,
    { kind: "layout" },
    { order: layout.order, sizes: layout.sizes, main: layout.main ?? null },
    !!layout.order.length || !!Object.keys(layout.sizes).length,
    (value) => setLayout((old) => ({ ...old, ...value })),
    listing.isSuccess && refs.length > 0,
    visibleLayout,
  );
  const [removing, setRemoving] = useState<DashboardEntry>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drag, setDrag] = useState<{
    id: string;
    target?: string;
    size?: string;
  }>();
  const pointer = useRef<{
    x: number;
    y: number;
    size: string;
    type: "move" | "size";
  } | null>(null);
  const [tables, setTables] = useState<Record<string, boolean>>({});
  const reports = items.filter(isReport);
  const tabOrder = [...new Set([...layout.tabs, ...reports.map((r) => r.familyId)])];
  reports.sort((a, b) => tabOrder.indexOf(a.familyId) - tabOrder.indexOf(b.familyId));
  const live = items.filter((i) => i.content.kind === "live");
  const updates = useQueries({
    queries: live.map((item) => {
      const seconds = item.content.kind === "live" ? (item.content.refreshSeconds ?? 30) : 30;
      return {
        queryKey: ["dashboard-live", scope, item.id],
        initialData: item.liveValue,
        initialDataUpdatedAt: listing.dataUpdatedAt,
        staleTime: seconds * 1000,
        refetchInterval: seconds * 1000,
        retry: false,
        queryFn: async () => {
          const next = await client.artifacts.dashboardCard({
            familyId: item.familyId,
          });
          if (!next || next.id !== item.id) {
            void listing.refetch();
            throw Error("Version changed");
          }
          if (next.liveValue === null) throw Error("Missing value");
          return next.liveValue;
        },
      };
    }),
  });
  function moveTab(id: string, offset: number) {
    const tabs = reports.map((r) => r.familyId);
    const i = tabs.indexOf(id);
    if (i < 0 || i + offset < 0 || i + offset >= tabs.length) return;
    tabs.splice(i, 1);
    tabs.splice(i + offset, 0, id);
    save({ ...layout, tabs }, t`Tab moved`);
  }
  function closeTab(id: string) {
    save({ ...layout, closed: [...new Set([...layout.closed, id])] }, t`Tab closed`);
    select("cards");
  }

  const split = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || drag) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (!(event.target instanceof Node) || !split.current?.contains(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      fold();
    }
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [open, drag]);

  const root = useRef<HTMLElement>(null);
  const [available, setAvailable] = useState(0);
  const [previewTopic, setPreviewTopic] = useState<number | null>(null);
  const suggestions = [
    { topic: t`Messages with my Mico`, icon: MessageCircle },
    { topic: t`Open tasks`, icon: ListChecks },
    { topic: t`My goals this month`, icon: Target },
    { topic: t`A weekly report`, icon: FileText },
  ];
  useLayoutEffect(() => {
    const el = root.current!;
    const observer = new ResizeObserver(() => {
      setAvailable(el.clientWidth);
      alignTabIndicator(el);
    });
    observer.observe(el);
    // The font can change tab widths without resizing the workspace itself.
    const list = el.querySelector(".panel-tabs [role=tablist]");
    if (list) observer.observe(list);
    setAvailable(el.clientWidth);
    return () => observer.disconnect();
  }, []);
  const placement = composeLayout(
    items.filter((item) => !isReport(item)),
    drag?.size ? { ...layout, sizes: { ...layout.sizes, [drag.id]: drag.size } } : layout,
    available,
  );
  const cards = placement.map((p) => p.item);
  const seenVersions = useRef(new WeakMap<HTMLElement, string>());
  useLayoutEffect(() => {
    for (const element of root.current!.querySelectorAll<HTMLElement>("[data-version]")) {
      const before = seenVersions.current.get(element);
      const version = element.dataset.version!;
      seenVersions.current.set(element, version);
      if (before && before !== version && !matchMedia("(prefers-reduced-motion: reduce)").matches)
        element.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    }
  });
  const previous = useRef(new Map<string, number[]>());
  useLayoutEffect(() => {
    const next = new Map<string, number[]>();
    const panel = root.current!;
    for (const el of panel.querySelectorAll<HTMLElement>("[data-panel-id]")) {
      const id = el.dataset.panelId!;
      const before = previous.current.get(id);
      const pos = [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
      next.set(id, pos);
      if (
        before &&
        pos.some((v, i) => before[i] !== v) &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        el.animate(
          [
            {
              transform: `translate(${before[0]! - pos[0]!}px,${before[1]! - pos[1]!}px) scale(${before[2]! / pos[2]!},${before[3]! / pos[3]!})`,
            },
            { transform: "none" },
          ],
          { duration: 290, easing: "cubic-bezier(.16,1,.3,1)" },
        );
      }
    }
    previous.current = next;
    alignTabIndicator(panel);
  });
  const tab = params.get("report") || "cards";
  const selected = reports.find((item) => item.familyId === tab || item.id === tab);
  const board = useMemo(
    () => selected?.content.kind === "markdown" ? resolveDashboardBoard(selected.content) : undefined,
    [selected?.content],
  );
  const printBoard = useRef<(() => void) | null>(null);
  // Only follow a newly created dashboard from our own confirmed side-chat send.
  // A background routine, another conversation or an old version must never switch tabs.
  const [requested, setRequested] = useState<{
    runId: string;
    botId: string;
    threadId: string;
    task?: string;
    scope: string;
    tab: string;
  }>();
  useEffect(() => {
    if (!requested) return;
    if (
      !chat ||
      requested.scope !== scope ||
      requested.tab !== tab ||
      requested.botId !== chat.botId ||
      requested.task !== chat.task ||
      chat.fresh
    ) {
      setRequested(undefined);
      return;
    }
    const created = refs.find((ref, index) => {
      if (ref.version !== 1 || ref.botId !== requested.botId || ref.threadId !== requested.threadId)
        return false;
      const result = versions[index]?.data;
      return (
        result?.runId === requested.runId &&
        result.content.kind === "markdown" &&
        !!resolveDashboardBoard(result.content)
      );
    });
    if (created) {
      setRequested(undefined);
      select(created.familyId);
    }
  }, [requested, scope, tab, chat, refs, versions]);

  // Seed from the listing, before individual report snapshots finish loading.
  const [seenFamilies, setSeenFamilies] = useState<Set<string>>();
  const selectedFamily = selected?.familyId;
  useEffect(() => {
    if (!listing.data) return;
    const entries = listing.data;
    setSeenFamilies((seen) => {
      if (!seen) return new Set(entries.map((entry) => entry.familyId));
      if (!selectedFamily || seen.has(selectedFamily)) return seen;
      return new Set(seen).add(selectedFamily);
    });
  }, [listing.data, selectedFamily]);
  const closed = reports.filter((r) => layout.closed.includes(r.familyId) && r !== selected);
  const cardTarget = params.get("card");
  const target = cards.find(
    (item) => item.familyId === cardTarget || item.id === cardTarget,
  )?.familyId;
  const pending = listing.isPending || versions.some((version) => version.isPending);
  useLayoutEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries)
        if (entry.isIntersecting) {
          entry.target.setAttribute("data-entered", "true");
          observer.unobserve(entry.target);
        }
    });
    root.current?.querySelectorAll(".panel-card:not([data-entered])").forEach((el) => {
      observer.observe(el);
    });
    return () => observer.disconnect();
  });
  const error = listing.isError || versions.some((version) => version.isError);
  const botName = (item: DashboardEntry) =>
    bots.find((bot) => bot.id === item.botId)?.name ?? "Mico";
  const stamp = (item: DashboardEntry) =>
    new Date(item.content.kind === "live" ? listing.dataUpdatedAt : item.createdAt).toLocaleString(
      i18n.locale || "en",
      {
        dateStyle: "medium",
        timeStyle: "short",
      },
    );

  useEffect(() => {
    if (target && !pending) document.getElementById("panel-" + target)?.focus();
  }, [target, pending]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === layoutKey) {
        const { tabs, closed } = readLayout(layoutKey);
        setLayout((previous) => ({ ...previous, tabs, closed }));
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [layoutKey]);

  function select(id: string) {
    const next = new URLSearchParams(params);
    next.delete("card");
    if (id === "cards") next.delete("report");
    else next.set("report", id);
    setParams(next);
  }
  function save(next: Layout, message: string) {
    setLayout(next);
    if (next.order !== layout.order || next.sizes !== layout.sizes || next.main !== layout.main) {
      layoutSync.save(visibleLayout(next));
    }
    try {
      localStorage.setItem(layoutKey, JSON.stringify(next));
      setNotice(message);
    } catch {
      setNotice(t`Changes are only saved in this window.`);
    }
  }
  function move(id: string, index: number) {
    const ids = cards.map((card) => card.familyId);
    if (!ids.includes(id)) return;
    ids.splice(ids.indexOf(id), 1);
    ids.splice(index, 0, id);
    save(
      { ...layout, main: layout.main === ids[0] ? layout.main : null, order: ids },
      t`Card moved`,
    );
  }
  function resize(id: string, size: string) {
    save({ ...layout, sizes: { ...layout.sizes, [id]: size } }, t`Card resized`);
  }
  function start(event: PointerEvent<HTMLButtonElement>, id: string, type: "move" | "size") {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = {
      x: event.clientX,
      y: event.clientY,
      type,
      size: placement.find((p) => p.item.familyId === id)!.size,
    };
    setDrag({ id });
  }
  function track(event: PointerEvent) {
    const from = pointer.current;
    if (!from || !drag || !event.isPrimary) return;
    if (from.type === "move") {
      const hovered = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-panel-id]");
      setDrag({ id: drag.id, target: hovered?.dataset.panelId });
    } else {
      const item = cards.find((card) => card.familyId === drag.id);
      if (!item) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      const rtl =
        event.currentTarget instanceof Element && event.currentTarget.matches(":dir(rtl)");
      setDrag({
        id: drag.id,
        size: nearestSize(
          from.size,
          Math.round((dx * (rtl ? -1 : 1)) / 90),
          Math.round(dy / 100),
          sizesFor(item),
        ),
      });
    }
  }
  function finish(commit: boolean) {
    if (commit && drag?.size) resize(drag.id, drag.size);
    const targetIndex = cards.findIndex((card) => card.familyId === drag?.target);
    if (commit && drag && targetIndex >= 0 && drag.target !== drag.id) move(drag.id, targetIndex);
    pointer.current = null;
    setDrag(undefined);
  }
  function ask(source: HTMLElement | null, item?: DashboardEntry, topic?: string, update = false) {
    origin.current = source;
    if (!item && !topic && chat) {
      setOpen(true);
      return;
    }
    const botId = item?.botId ?? defaultBotId;
    if (!botId) return props.onCreateBot();
    const key = item?.key;
    const prompt = update ? t`Update dashboard item “${key}” with the dashboard tool.`
      : topic ? t`Use the dashboard tool to create a card or report about` + " " + topic : undefined;
    setChat({ botId, task: item?.task ? item.threadId : undefined, source: item?.threadId, prompt });
    setOpen(true);
  }
  function createBoard(source: HTMLElement) {
    const botId = chat?.botId ?? defaultBotId;
    if (!botId) return props.onCreateBot();
    origin.current = source;
    setChat({
      ...chat,
      botId,
      prompt: t`Create a complete dashboard with filters, metrics, charts and a data table. Use real data and ask me for anything missing.`,
    });
    setOpen(true);
  }
  async function remove() {
    if (!removing || busy) return;
    setBusy(true);
    try {
      await client.artifacts.remove({ artifactId: removing.familyId });
      setRemoving(undefined);
      if (isReport(removing)) select("cards");
      setNotice(t`Removed from dashboard`);
      await Promise.all([
        listing.refetch(),
        cache.invalidateQueries({
          queryKey: queries.artifacts.listSpace.key(),
        }),
        cache.invalidateQueries({
          queryKey: queries.artifacts.hasDashboard.key(),
        }),
      ]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function reload() {
    void listing.refetch();
    for (const update of updates) void update.refetch();
    for (const version of versions) if (version.isError) void version.refetch();
  }
  function menu(item: DashboardEntry, index?: number) {
    const id = item.familyId;
    const trigger = () => root.current?.querySelector<HTMLElement>(`[data-chat-source="${CSS.escape(id)}"]`) ?? null;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button data-chat-source={id} size="icon" variant="ghost" aria-label={t`More options`} />}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <div className="px-2 py-1 text-xs text-muted-foreground">
            {botName(item)} · {new Date(item.createdAt).toLocaleString(i18n.locale || "en")}
          </div>
          {index === undefined && (
            <>
              <DropdownMenuItem
                disabled={reports[0] === item}
                onClick={() => moveTab(id, -1)}
              >{t`Move earlier`}</DropdownMenuItem>
              <DropdownMenuItem
                disabled={reports.at(-1) === item}
                onClick={() => moveTab(id, 1)}
              >{t`Move later`}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => closeTab(id)}>{t`Close tab`}</DropdownMenuItem>
            </>
          )}
          {index === undefined && item === selected && board && (
            <DropdownMenuItem
              onClick={() => {
                // Let the menu close and return focus before opening the system dialog.
                const print = printBoard.current;
                requestAnimationFrame(() => {
                  if (print && printBoard.current === print) print();
                });
              }}
            >
              {t`Print view or save as PDF`}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => ask(trigger(), item)}>{t`Talk to its Mico`}</DropdownMenuItem>
          {item.content.kind !== "live" && (
            <DropdownMenuItem onClick={() => ask(trigger(), item, undefined, true)}>{t`Request update`}</DropdownMenuItem>
          )}
          {item.content.kind !== "live" && (
            <DropdownMenuItem onClick={() => setSchedule(item)}>{t`Scheduled refresh`}</DropdownMenuItem>
          )}
          {index !== undefined && (
            <>
              <DropdownMenuItem
                disabled={index === 0}
                onClick={() => move(id, index - 1)}
              >{t`Move earlier`}</DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === cards.length - 1}
                onClick={() => move(id, index + 1)}
              >{t`Move later`}</DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  save(
                    {
                      ...layout,
                      main: id,
                      order: [id, ...cards.map((c) => c.familyId).filter((other) => other !== id)],
                    },
                    t`Main card saved`,
                  )
                }
              >
                {t`Set as main card`}
                {layout.main === id && <Check />}
              </DropdownMenuItem>
              {sizesFor(item).map((size) => (
                <DropdownMenuItem key={size} onClick={() => resize(id, size)}>
                  {size.replace("x", " × ")}
                  {placement[index]?.size === size && <Check className="ms-auto" />}
                </DropdownMenuItem>
              ))}
            </>
          )}
          <DropdownMenuItem
            className="text-destructive"
            onClick={() => {
              setFailed(false);
              setRemoving(item);
            }}
          >{t`Remove`}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <div ref={split} className="dashboard-split relative flex min-h-0 h-full min-w-0 flex-1" data-chat-open={open || undefined}>
    <section ref={root} className="mico-panel" data-testid="dashboard">
      <Tabs value={selected?.familyId ?? "cards"} onValueChange={(id) => select(String(id))}>
        <header
          className={
            desktopDragClass() +
            " rk-page-header rk-window-buttons-clear flex items-center gap-2 px-4 py-1 md:px-6"
          }
        >
          <Button
            size="icon"
            variant="ghost"
            className="app-no-drag md:hidden"
            aria-label={t`Open navigation`}
            onClick={props.onOpenNavigation}
          >
            <ArrowLeft />
          </Button>
          <h1 className="text-heading2 font-semibold">{t`Dashboard`}</h1>{" "}
          <div className="app-no-drag panel-tabs overflow-x-auto flex items-center">
            {closed.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon" aria-label={t`Reopen tab`} />}
                >
                  <FolderOpen />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {closed.map((r) => (
                    <DropdownMenuItem
                      key={r.familyId}
                      onClick={() => {
                        save(
                          {
                            ...layout,
                            closed: layout.closed.filter((id) => id !== r.familyId),
                          },
                          "",
                        );
                        select(r.familyId);
                      }}
                    >
                      {r.title}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <TabsList variant="line" aria-label={t`Dashboard`}>
              <TabsTrigger value="cards">
                <LayoutDashboard />
                {t`Cards`}
              </TabsTrigger>
              {reports
                .filter((r) => !closed.includes(r))
                .map((report) => (
                  <TabsTrigger
                    key={report.familyId}
                    value={report.familyId}
                    onKeyDown={(e) => {
                      if (e.key === "Delete") {
                        e.preventDefault();
                        closeTab(report.familyId);
                      }
                      if (e.altKey && ["ArrowRight", "ArrowLeft"].includes(e.key)) {
                        e.preventDefault();
                        e.stopPropagation();
                        moveTab(
                          report.familyId,
                          (e.key === "ArrowRight" ? 1 : -1) *
                            (e.currentTarget.matches(":dir(rtl)") ? -1 : 1),
                        );
                      }
                    }}
                  >
                    {report.content.kind === "html" ? <Code2 /> : <FileText />}
                    <span className="truncate max-w-56">{report.title}</span>
                    {seenFamilies && !seenFamilies.has(report.familyId) && report !== selected && (
                      <span className="panel-new-report">{t`New`}</span>
                    )}
                  </TabsTrigger>
                ))}
            </TabsList>
          </div>
          {items.length > 0 && (
            <>
              <Button
                className="app-no-drag panel-new-board"
                variant="ghost"
                aria-label={t`New dashboard`}
                title={t`New dashboard`}
                onClick={(event) => createBoard(event.currentTarget)}
              >
                <Plus />
                <span>{t`New dashboard`}</span>
              </Button>
              <Button ref={launch} className="app-no-drag" aria-expanded={open} onClick={event => open ? fold() : ask(event.currentTarget)} aria-label={t`Ask Mico`}>
                <MessageCircle />
                <span className="max-md:hidden">{t`Ask Mico`}</span>
                <span className="md:hidden">{t`Chat`}</span>
              </Button>
            </>
          )}
        </header>
        <div className="panel-scroll" key={selected?.familyId ?? "cards"}>
          {layoutSync.warning}{" "}
          {error && (
            <div role="alert">
              {t`Some items could not be loaded.`}{" "}
              <Button variant="ghost" onClick={reload}>{t`Retry`}</Button>
            </div>
          )}
          {!error && !pending && ((tab !== "cards" && !selected) || (cardTarget && !target)) && (
            <p role="status">{t`This dashboard item is unavailable.`}</p>
          )}
          <TabsContent value="cards">
            {pending && !cards.length ? (
              <Skeleton className="panel-stage-skeleton w-full" role="status" aria-busy="true">
                <span className="sr-only">{t`Loading…`}</span>
              </Skeleton>
            ) : !cards.length && !error ? (
              <div className="panel-empty">
                <div className="panel-empty-stage">
                  <div className="panel-empty-copy">
                    <h2 className="font-semibold">{t`What would you like to track?`}</h2>
                    <p>{t`Ask your Mico for a chart, a number, a note or a report.`}</p>
                    {!items.length && (
                      <div className="panel-empty-actions">
                        {defaultBotId && (
                          <Button size="lg" onClick={(event) => createBoard(event.currentTarget)}>
                            <LayoutDashboard />
                            {t`Create full dashboard`}
                          </Button>
                        )}
                        <Button
                          ref={launch}
                          size="lg"
                          variant={defaultBotId ? "ghost" : "default"}
                          onClick={(event) => ask(event.currentTarget)}
                        >
                          {defaultBotId ? <MessageCircle /> : <Plus />}
                          {defaultBotId ? t`Ask Mico` : t`Create a Mico`}
                        </Button>
                      </div>
                    )}
                  </div>
                  <EmptyField mode={previewTopic} />
                </div>
                {defaultBotId && (
                  <div className="panel-suggestions">
                    {suggestions.map(({ topic, icon: Icon }, i) => (
                      <Button
                        key={topic}
                        variant="ghost"
                        onPointerEnter={() => setPreviewTopic(i)}
                        onPointerCancel={() => setPreviewTopic(null)}
                        onFocus={() => setPreviewTopic(i)}
                        onBlur={() => setPreviewTopic(null)}
                        onPointerLeave={(event) => {
                          if (!event.currentTarget.matches(":focus-visible")) setPreviewTopic(null);
                        }}
                        onClick={(event) => ask(event.currentTarget, undefined, topic)}
                      >
                        <span aria-hidden="true">
                          <Icon />
                        </span>
                        {topic}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="panel-grid">
                {cards.map((item, index) => {
                  const id = item.familyId;
                  const { size, row, column, width, feature } = placement[index]!;
                  const accent =
                    item.content.kind === "chart"
                      ? 0
                      : item.content.kind === "note"
                        ? 3
                        : Array.from(id).reduce((v, ch) => (v * 31 + ch.charCodeAt(0)) >>> 0, 0) %
                          6;
                  const update = updates[live.indexOf(item)];
                  const card = (
                    <article
                      key={id}
                      id={"panel-" + id}
                      tabIndex={-1}
                      className="panel-card"
                      data-panel-id={id}
                      data-version={item.id}
                      data-target={drag?.target === id || target === id}
                      data-size={size}
                      data-kind={item.content.kind}
                      data-compact={
                        item.content.kind === "number" &&
                        String(item.content.value).length + (item.content.unit?.length ?? 0) > 5
                      }
                      data-feature={feature}
                      data-moving={drag?.id === id}
                      style={
                        {
                          gridColumn: column + " / span " + width,
                          "--ink": ink(accent),
                          "--delay": Math.min(index, 8) * 25 + "ms",
                          gridRow: row + " / span " + size[2],
                        } as CSSProperties
                      }
                    >
                      <header className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="panel-drag"
                          title={t`Move card`}
                          aria-label={t`Move card`}
                          onPointerDown={(e) => start(e, id, "move")}
                          onPointerMove={track}
                          onPointerUp={() => finish(true)}
                          onPointerCancel={() => finish(false)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") return finish(false);
                            const rtl = e.currentTarget.matches(":dir(rtl)");
                            if (
                              e.key === (rtl ? "ArrowRight" : "ArrowLeft") ||
                              e.key === "ArrowUp"
                            ) {
                              e.preventDefault();
                              move(id, Math.max(index - 1, 0));
                            }
                            if (
                              e.key === (rtl ? "ArrowLeft" : "ArrowRight") ||
                              e.key === "ArrowDown"
                            ) {
                              e.preventDefault();
                              move(id, Math.min(index + 1, cards.length - 1));
                            }
                          }}
                        >
                          <GripVertical />
                        </Button>
                        <h2 className="font-medium me-auto line-clamp-2" title={item.title}>
                          {item.title}
                        </h2>
                        {item.content.kind === "chart" && (
                          <>
                            <ChartExplorer title={item.title} chart={item.content} />
                            <ChartToggle
                              table={!!tables[id]}
                              toggle={() => setTables({ ...tables, [id]: !tables[id] })}
                            />
                          </>
                        )}
                        {update && (
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={update.isFetching}
                            aria-label={t`Refresh`}
                            onClick={() => void update.refetch()}
                          >
                            <RefreshCw
                              className={update.isFetching ? "motion-safe:animate-spin" : ""}
                            />
                          </Button>
                        )}
                        {menu(item, index)}
                      </header>
                      {item.content.kind === "chart" ? (
                        <DashboardChart
                          key={item.id}
                          title={item.title}
                          chart={item.content}
                          feature={feature}
                          table={!!tables[id]}
                        />
                      ) : (
                        <CardBody
                          reading={readingFor(id)}
                          updated={update?.dataUpdatedAt}
                          item={item}
                          liveValue={update?.data}
                          failed={!!update?.isError}
                        />
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="panel-resize"
                        title={t`Resize card`}
                        aria-label={t`Resize card`}
                        onPointerDown={(e) => start(e, id, "size")}
                        onPointerMove={track}
                        onPointerUp={() => finish(true)}
                        onPointerCancel={() => finish(false)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") return finish(false);
                          const rtl = e.currentTarget.matches(":dir(rtl)");
                          const dx =
                            (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) *
                            (rtl ? -1 : 1);
                          const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                          if (dx || dy) {
                            e.preventDefault();
                            resize(id, nearestSize(size, dx, dy, sizesFor(item)));
                          }
                        }}
                        onClick={(e) => {
                          if (!e.detail) resize(id, size === "4x4" ? sizesFor(item)[0]! : "4x4");
                        }}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          aria-hidden="true"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        >
                          <path d="M3 13 13 3M8 13l5-5" />
                        </svg>
                      </Button>
                    </article>
                  );
                  return item.content.kind === "chart" ? (
                    <ChartSelection key={item.id} count={item.content.points.length}>
                      {card}
                    </ChartSelection>
                  ) : (
                    card
                  );
                })}
              </div>
            )}
          </TabsContent>
          {selected && (
            <TabsContent key={selected.familyId} value={selected.familyId}>
              <article className="panel-report" data-version={selected.id}>
                <header className="panel-masthead flex flex-wrap items-center gap-2">
                  <div className="panel-byline me-auto min-w-0">
                    <h2 className="text-xl font-semibold">{selected.title}</h2>
                    <p className="text-xs text-muted-foreground">
                      <span aria-hidden="true">{botName(selected).slice(0, 1)}</span>
                      {botName(selected)} · {stamp(selected)}
                    </p>
                  </div>
                  <ArtifactShareButton
                    label={t`Share report`}
                    scopeNote={
                      board
                        ? t`The link shows the saved report without your filters. It may include data you can’t see right now.`
                        : undefined
                    }
                    familyId={selected.familyId}
                    versionId={selected.id}
                    version={selected.version}
                  />
                  {menu(selected)}
                  {!board && selected.content.kind === "markdown" &&
                    selected.content.panels?.find((p) => p.chart)?.chart && (
                      <DashboardChart
                        feature
                        chart={selected.content.panels.find((p) => p.chart)!.chart!}
                        title={selected.title}
                      />
                    )}
                </header>
                {selected.content.kind === "markdown" && board && (
                  <DashboardBoard
                    key={selected.id}
                    board={board}
                    report={selected}
                    printRef={printBoard}
                  />
                )}
                <ReportReply
                  item={selected}
                  hasBoard={!!board}
                  client={client}
                  scope={scope}
                  name={botName(selected)}
                />
              </article>
            </TabsContent>
          )}
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {notice}
          </p>
        </div>
      </Tabs>{" "}
      {schedule && (
        <DashboardSchedule
          item={schedule}
          scope={scope}
          client={client}
          reading={readingFor(schedule.familyId)}
          close={() => {
            setSchedule(undefined);
            void readings.refetch();
          }}
        />
      )}
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoving(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>{t`Remove this item?`}</DialogTitle>
          <DialogDescription>{t`All versions will be deleted from the library and any shared link will stop working.`}</DialogDescription>
          {failed && <p role="alert">{t`Could not remove this item.`}</p>}
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setRemoving(undefined)}
            >{t`Cancel`}</Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void remove()}
            >{t`Remove`}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
    {chat && <DashboardChat {...props} target={chat} open={open} onClose={fold} onSelect={setChat}
      onSent={(runId, threadId) => {
        setRequested({
          runId, threadId, botId: chat.botId, scope, tab,
          task: chat.fresh ? threadId : chat.task,
        });
      }}
      onActivity={() => {
        void cache.invalidateQueries({ queryKey: ["dashboard", scope] });
        void cache.invalidateQueries({ queryKey: ["dashboard-readings", scope] });
        void cache.invalidateQueries({ queryKey: ["dashboard-live", scope] });
      }} />}
    </div>
  );
}

function CardBody({
  updated,
  item,
  liveValue,
  reading,
  failed,
}: {
  item: DashboardEntry;
  updated?: number;
  liveValue?: number | null;
  reading?: { last: number | null; at: string | null; failed: boolean; paused: boolean };
  failed: boolean;
}) {
  const { i18n, t } = useLingui();
  const c = item.content;
  const fmt = new Intl.NumberFormat(i18n.locale || "en", {
    maximumSignificantDigits: 15,
  });
  if (c.kind === "number" && reading)
    return (
      <div className="panel-body">
        <strong className="panel-value">
          {reading.last === null ? "—" : fmt.format(reading.last)} {c.unit}
        </strong>
        <p className="text-xs text-muted-foreground">
          {reading.at
            ? new Date(reading.at).toLocaleString(i18n.locale)
            : t`Awaiting first reading`}
        </p>
        {(reading.failed || reading.paused) && (
          <p role="alert" className="text-xs">
            {reading.paused ? t`Refresh paused` : t`Refresh failed`}
          </p>
        )}
      </div>
    );
  if (c.kind === "note")
    return <p className="panel-body whitespace-pre-wrap leading-relaxed">{c.body}</p>;
  if (c.kind === "live") {
    const seconds = c.refreshSeconds ?? 30;
    const labels = {
      messages: t`Chat messages`,
      completed_runs: t`Completed runs`,
      open_tasks: t`Open tasks`,
      model_usage: t`Model calls`,
    };
    return (
      <div className="panel-body">
        <div className="panel-live">
          <strong key={liveValue} className="panel-value">
            {liveValue == null ? "—" : fmt.format(liveValue)}
          </strong>
          <svg
            key={updated}
            width="24"
            height="24"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="var(--ink)"
            strokeWidth="3"
          >
            <circle cx="12" cy="12" r="9" opacity=".2" />
            <circle
              className="panel-clock"
              style={{ animationDuration: seconds + "s" }}
              cx="12"
              cy="12"
              r="9"
              pathLength="1"
              strokeDasharray="1"
              transform="rotate(-90 12 12)"
            />
          </svg>
        </div>
        <p className="text-xs text-muted-foreground">
          {labels[c.source]} · {seconds} s
        </p>
        {failed && <p role="alert" className="text-xs text-destructive">{t`Refresh failed`}</p>}
      </div>
    );
  }
  if (c.kind !== "number" && c.kind !== "group") return null;
  const metrics = c.kind === "group" ? c.metrics : [{ ...c, label: "", max: undefined }];
  const max = Math.max(1, ...metrics.map((m) => Math.abs(m.value)));
  return (
    <div className="panel-body panel-metrics flex gap-3">
      {metrics.map((m, i) => {
        const fraction = Math.min(1, Math.abs(m.value) / (m.max ?? max));
        const trend = m.trend;
        const lo = trend ? Math.min(...trend) : 0;
        const range = trend ? Math.max(...trend) - lo || 1 : 1;
        return (
          <div className="panel-metric-item" key={i}>
            {c.kind === "group" && c.style === "rings" && m.max ? (
              <div className="panel-gauge">
                <svg
                  width="88"
                  height="48"
                  viewBox="0 0 88 48"
                  fill="none"
                  strokeWidth="8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 44A40 40 0 0 1 84 44" stroke="currentColor" opacity=".1" />
                  <path
                    className="panel-arc"
                    d="M4 44A40 40 0 0 1 84 44"
                    stroke={ink(i)}
                    pathLength="1"
                    strokeDasharray={fraction + " 1"}
                  />
                </svg>
                <span>
                  <b>{fmt.format(m.value)}</b>/{fmt.format(m.max)}
                </span>
              </div>
            ) : (
              <div className="panel-metric">
                <strong className={c.kind === "number" ? "panel-value" : "text-lg"}>
                  {fmt.format(m.value)}
                </strong>
              </div>
            )}
            {m.label && <span className="panel-label">{m.label}</span>}
            {m.unit && <span className="panel-unit">{m.unit}</span>}
            {m.delta != null && (
              <span className="panel-delta">
                {m.delta > 0 ? "↗ +" : m.delta < 0 ? "↘ " : ""}
                {fmt.format(m.delta)}
              </span>
            )}
            {c.kind === "group" && (c.style === "bars" || !m.max) && (
              <div className="bg-muted rounded-full">
                <div
                  className="h-1 rounded-full"
                  style={{ background: ink(i), width: fraction * 100 + "%" }}
                />
              </div>
            )}
            {trend && (
              <svg
                width="100%"
                height="20"
                viewBox="0 0 100 20"
                preserveAspectRatio="none"
                role="img"
                aria-label={trend.map((v) => fmt.format(v)).join(", ")}
              >
                <path
                  d={
                    monotone(
                      trend.map((v) => 18 - (16 * (v - lo)) / range),
                      (j) => (100 * j) / (trend.length - 1),
                    ).path
                  }
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray="0 6"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}
          </div>
        );
      })}
    </div>
  );
}

type Anchor = { section: number; title: string; version: number; text: string };
export type DashboardReply = {
  choices: Anchor[];
  notes: Anchor[];
  comment: string;
  nonce: string;
  pending?: { version: number; until: number };
};
function blankReply(): DashboardReply {
  return { choices: [], notes: [], comment: "", nonce: newClientId() };
}
function ReportReply({
  hasBoard,
  item,
  client,
  scope,
  name,
}: {
  item: DashboardEntry;
  client: RpcClient;
  scope: string;
  name: string;
  hasBoard: boolean;
}) {
  const { t } = useLingui();
  const c = item.content;
  const { version, title } = item;
  const key = JSON.stringify([
    "panel-family-reply",
    scope,
    item.botId,
    item.threadId,
    item.familyId,
  ]);
  const options = c.kind === "markdown" || c.kind === "html" ? (c.choices ?? []) : [];
  const sections = useMemo(
    () => c.kind === "markdown" ? dashboardSections(hasBoard ? boardNarrative(c) : c.body) : [{ title: "", body: "" }],
    [c, hasBoard],
  );
  const [activeSection, setActiveSection] = useState(0);
  const indexRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = indexRef.current;
    const scroll = nav?.closest(".panel-scroll");
    if (!nav || !scroll) return;
    function update() {
      const top = scroll!.getBoundingClientRect().top + 80;
      const headings = Array.from(nav!.querySelectorAll("a"))
        .map((a) => document.getElementById(a.hash.slice(1)))
        .filter((el) => el !== null);
      const active =
        headings.filter((el) => el.getBoundingClientRect().top <= top).at(-1) ?? headings[0];
      if (active) setActiveSection(Number(active.id.split("-").at(-1)));
    }
    update();
    scroll.addEventListener("scroll", update, { passive: true });
    return () => scroll.removeEventListener("scroll", update);
  }, [item.id]);
  const [reply, setReply] = useState<DashboardReply>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      const valid = (v: Anchor) =>
        typeof v?.text === "string" &&
        typeof v.title === "string" &&
        Number.isInteger(v.version) &&
        Number.isInteger(v.section);
      if (
        typeof saved?.comment === "string" &&
        typeof saved.nonce === "string" &&
        Array.isArray(saved.notes) &&
        saved.notes.every(valid) &&
        Array.isArray(saved.choices) &&
        saved.choices.every(valid)
      )
        return saved;
      const old = JSON.parse(
        localStorage.getItem(
          JSON.stringify(["panel-reply", scope, item.botId, item.threadId, item.id]),
        ) ?? "null",
      );
      if (
        typeof old?.comment === "string" &&
        Array.isArray(old.choices) &&
        typeof old.nonce === "string"
      )
        return {
          ...blankReply(),
          nonce: old.nonce,
          comment: old.comment,
          choices: options
            .filter((_, i) => old.choices.includes(i))
            .map((text) => ({ section: 0, title: "", version, text })),
        };
    } catch {
      /* Storage may be disabled */
    }
    return blankReply();
  });
  const [status, setStatus] = useState<"idle" | "sending" | "error">("idle");
  const [localError, setLocalError] = useState(false);
  const [now, setNow] = useState(Date.now);
  const pending = reply.pending?.version === version && reply.pending.until > now;
  useEffect(() => {
    if (!pending || !reply.pending) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(1, reply.pending.until - Date.now() + 1),
    );
    return () => clearTimeout(timer);
  }, [pending, reply.pending]);
  const disabled = status === "sending" || pending;
  function store(next: DashboardReply) {
    setReply(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setLocalError(false);
    } catch {
      setLocalError(true);
    }
  }
  const sync = useDashboardSync(
    client,
    key,
    { kind: "draft", familyId: item.familyId },
    reply,
    !!(reply.comment || reply.notes.length || reply.choices.length || reply.pending),
    store,
  );
  function change(patch: Partial<DashboardReply>) {
    setStatus("idle");
    const next = { ...reply, ...patch, pending: undefined, nonce: newClientId() };
    store(next);
    sync.save(next);
  }
  const describe = (a: Anchor) =>
    (a.title ? "[" + a.title + "] " : "") +
    (a.version === version ? "" : "(v" + a.version + ") ") +
    a.text;
  const text = [
    t`Feedback on “${title}” (v${version})`,
    ...reply.choices.map(describe),
    ...reply.notes.map((a, i) => (a.text.trim() ? "#" + (i + 1) + " " + describe(a) : "")),
    reply.comment.trim(),
  ]
    .filter(Boolean)
    .join("\n");
  async function send() {
    if (disabled) return;
    setStatus("sending");
    try {
      if (!(await sync.prepare(reply.nonce))) {
        setStatus("idle");
        return;
      }
      await client.threads.send({
        botId: item.botId,
        taskThreadId: item.task ? item.threadId : undefined,
        text,
        delivery: "queue",
        clientNonce: reply.nonce,
      });
      const next = {
        ...blankReply(),
        pending: { version, until: Date.now() + 180000 },
      };
      try {
        const latest = JSON.parse(localStorage.getItem(key) ?? "null");
        if (latest && latest.nonce !== reply.nonce) {
          setLocalError(true);
          setReply(latest);
        } else {
          store(next);
          sync.save(next, version);
        }
      } catch {
        setLocalError(true);
        setReply(next);
        sync.save(next, version);
      }
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }
  const editor = (note: Anchor, i: number) => (
    <div key={i}>
      <div className="flex items-center justify-between">
        <label htmlFor={"panel-note-" + i}>
          #{i + 1} · {note.title || title} (v{note.version})
        </label>
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => change({ notes: reply.notes.filter((a) => a !== note) })}
        >{t`Remove`}</Button>
      </div>
      <Textarea
        id={"panel-note-" + i}
        disabled={disabled}
        maxLength={1000}
        value={note.text}
        onChange={(e) =>
          change({
            notes: reply.notes.map((a) => (a === note ? { ...a, text: e.target.value } : a)),
          })
        }
      />
    </div>
  );
  const stale = [...reply.choices, ...reply.notes].some((a) => a.version !== version);
  return (
    <>
      {c.kind === "html" && (
        <iframe
          title={title}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={withSandboxedArtifactCsp(c.body)}
        />
      )}
      {sections.filter((s) => s.title).length >= 3 && (
        <nav ref={indexRef} className="panel-index">
          {sections.map(
            (s, i) =>
              s.title && (
                <a
                  key={i}
                  aria-current={activeSection === i ? "location" : undefined}
                  href={"#panel-section-" + i}
                >
                  {s.title}
                </a>
              ),
          )}
        </nav>
      )}
      {sections.map((section, i) => {
        const panel = c.kind === "markdown" ? c.panels?.find((p) => p.section === i) : undefined;
        const choices = [...new Set([...(i === 0 ? options : []), ...(panel?.choices ?? [])])];
        const anchor = {
          version,
          section: i,
          title: section.title.slice(0, 160),
        };
        if (
          i === 0 &&
          !section.body.trim() &&
          !choices.length &&
          !panel?.chart &&
          sections.length > 1
        )
          return null;
        return (
          <section id={"panel-section-" + i} key={i} className={i ? "panel-section" : "grid gap-3"}>
            {section.title && <h3 className="font-semibold text-lg">{section.title}</h3>}
            {section.body.trim() && (
              <div className="overflow-auto">
                <ChatMarkdown>{section.body}</ChatMarkdown>
              </div>
            )}
            {panel?.chart &&
              (hasBoard || panel.chart !==
                (c.kind === "markdown" ? c.panels?.find((p) => p.chart)?.chart : undefined)) && (
                <DashboardChart chart={panel.chart} title={section.title || title} />
              )}
            <div className="flex flex-wrap gap-2">
              {choices.map((choice) => {
                const found = reply.choices.find(
                  (a) => a.version === version && a.section === i && a.text === choice,
                );
                return (
                  <Button
                    key={choice}
                    className="h-auto py-2 whitespace-normal max-w-full"
                    disabled={disabled}
                    aria-pressed={!!found}
                    variant={found ? "default" : "outline"}
                    onClick={() =>
                      change({
                        choices: found
                          ? reply.choices.filter((a) => a !== found)
                          : [...reply.choices, { ...anchor, text: choice }],
                      })
                    }
                  >
                    {found && <Check />}
                    {choice}
                  </Button>
                );
              })}
              <Button
                variant="ghost"
                disabled={disabled || reply.notes.length >= 24}
                onClick={() => {
                  change({ notes: [...reply.notes, { ...anchor, text: "" }] });
                  requestAnimationFrame(() =>
                    document.getElementById("panel-note-" + reply.notes.length)?.focus(),
                  );
                }}
              >
                <Plus />
                {t`Add comment`}
              </Button>
            </div>
            {reply.notes.map((note, index) =>
              note.version === version && note.section === i ? editor(note, index) : null,
            )}
          </section>
        );
      })}
      {!pending && (reply.choices.length > 0 || reply.notes.length > 0) && (
        <a className="panel-review" href="#panel-reply">
          {t`Review feedback`} · {reply.choices.length + reply.notes.length}
        </a>
      )}
      <div className="panel-reply" id="panel-reply" data-pending={pending}>
        {sync.warning}
        {stale && (
          <p role="status">{t`Some comments or choices refer to an earlier version. Review them before sending.`}</p>
        )}
        {reply.choices
          .filter((a) => a.version !== version)
          .map((a, i) => (
            <Button
              key={i}
              variant="outline"
              disabled={disabled}
              onClick={() => change({ choices: reply.choices.filter((v) => v !== a) })}
            >
              {describe(a)} ×
            </Button>
          ))}
        {reply.notes.map((note, i) => note.version !== version && editor(note, i))}
        <Textarea
          value={reply.comment}
          disabled={disabled}
          maxLength={4000}
          aria-label={t`Comment`}
          placeholder={t`Add a comment…`}
          onChange={(e) => change({ comment: e.target.value })}
        />
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <p className="text-xs text-muted-foreground">{t`Starts a turn with ${name}. Usage charges may apply.`}</p>
          <Button
            disabled={
              disabled ||
              (!reply.comment.trim() &&
                !reply.choices.length &&
                !reply.notes.some((a) => a.text.trim()))
            }
            onClick={() => void send()}
          >
            <Send />
            {status === "sending" ? t`Sending…` : t`Send feedback`}
          </Button>
        </div>
        {pending && (
          <div role="status">
            <p>{t`Feedback sent`}</p>
            <p>{t`Waiting for a new version…`}</p>
          </div>
        )}
        {status === "error" && (
          <p role="alert">{t`Delivery unconfirmed. Check the chat before retrying.`}</p>
        )}
        {localError && <p role="alert">{t`Could not save the draft on this device.`}</p>}
      </div>
    </>
  );
}
