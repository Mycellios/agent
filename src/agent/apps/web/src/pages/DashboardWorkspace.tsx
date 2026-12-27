import { DashboardChart, ChartToggle } from "./DashboardChart";
import { sizesFor, readLayout, sizeFor, nearestSize, type Layout } from "./dashboard-layout";
import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import {
  type DashboardEntry,
  readDashboardSnapshot,
  dashboardSections,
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
  ArrowUpRight,
  Check,
  Ellipsis,
  FileText,
  Code2,
  FolderOpen,
  GripVertical,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Send,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArtifactShareButton } from "../components/ArtifactShareButton";
import { newClientId } from "../lib/client-id";
import { appendComposerDraft } from "../lib/composer-draft";
import { desktopDragClass } from "../lib/desktop";
import { useSpaceQueries } from "../lib/query";
import type { RpcClient } from "../lib/rpc";
import "./dashboard.css";

type Props = {
  scope: string;
  bots: { id: string; name: string }[];
  activeBotId?: string;
  client: RpcClient;
  onOpenNavigation: () => void;
  onCreateBot: () => void;
};

function isReport(item: DashboardEntry) {
  return item.content.kind === "markdown" || item.content.kind === "html";
}

export function DashboardWorkspace(props: Props) {
  const { t, i18n } = useLingui();
  const { client, bots, scope } = props;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const listing = useQuery({
    queryKey: ["dashboard", scope],
    queryFn: () => client.artifacts.dashboard(),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const refs = listing.data ?? [];
  const versions = useQueries({
    queries: refs.map((ref) => ({
      queryKey: ["dashboard-version", scope, ref.id],
      staleTime: Infinity,
      refetchOnMount: false as const,
      queryFn: async () => {
        const file = await client.artifacts.getById({ artifactId: ref.id });
        if (file.botId !== ref.botId || file.id !== ref.id)
          throw Error("Dashboard version mismatch");
        return readDashboardSnapshot(file.contentBase64);
      },
    })),
  });
  const items = refs.flatMap((ref, index) => {
    const data = versions[index]?.data;
    return data ? [{ ...data, ...ref }] : [];
  });
  const layoutKey = "mycellios.dashboard:" + scope;
  const [layout, setLayout] = useState(() => readLayout(layoutKey));
  const [notice, setNotice] = useState("");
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

  const cards = items.filter((item) => !isReport(item));
  const order = [...new Set([...layout.order, ...cards.map((item) => item.familyId)])];
  cards.sort((a, b) => order.indexOf(a.familyId) - order.indexOf(b.familyId));
  const tab = params.get("report") || "cards";
  const selected = reports.find((item) => item.familyId === tab || item.id === tab);
  const closed = reports.filter((r) => layout.closed.includes(r.familyId) && r !== selected);
  const cardTarget = params.get("card");
  const target = cards.find(
    (item) => item.familyId === cardTarget || item.id === cardTarget,
  )?.familyId;
  const pending = listing.isPending || versions.some((version) => version.isPending);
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
      if (event.key === layoutKey) setLayout(readLayout(layoutKey));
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
    save({ ...layout, order: ids }, t`Card moved`);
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
      size: sizeFor(cards.find((c) => c.familyId === id)!, layout),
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
  function ask(item?: DashboardEntry) {
    const id = item?.botId ?? bots.find((bot) => bot.id === props.activeBotId)?.id ?? bots[0]?.id;
    if (!id) return props.onCreateBot();
    const key = item?.key;
    const draft = item
      ? t`Update dashboard item “${key}” with the dashboard tool.`
      : t`Use the dashboard tool to create a card or report about`;
    const suffix = item?.task ? ":task:" + item.threadId : "";
    appendComposerDraft("bot:" + id + suffix, draft);
    navigate(
      "/app/" +
        encodeURIComponent(id) +
        (item?.task ? "?task=" + encodeURIComponent(item.threadId) : ""),
    );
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
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="icon" variant="ghost" aria-label={t`More options`} />}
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
          {item.content.kind !== "live" && (
            <DropdownMenuItem onClick={() => ask(item)}>{t`Ask Mico to update`}</DropdownMenuItem>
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
              {sizesFor(item).map((size) => (
                <DropdownMenuItem key={size} onClick={() => resize(id, size)}>
                  {size.replace("x", " × ")}
                  {sizeFor(item, layout) === size && <Check className="ms-auto" />}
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
    <section className="mico-panel" data-testid="dashboard">
      <header
        className={
          desktopDragClass() +
          " rk-page-header rk-window-buttons-clear flex items-center gap-2 px-4 py-3 md:px-6"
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
        <h1 className="text-heading2 font-semibold me-auto">{t`Dashboard`}</h1>
        <Button
          className="app-no-drag"
          variant="ghost"
          size="icon"
          disabled={listing.isFetching}
          aria-label={t`Refresh`}
          title={t`Refresh`}
          onClick={reload}
        >
          <RefreshCw className={listing.isFetching ? "motion-safe:animate-spin" : ""} />
        </Button>
        <Button
          className="app-no-drag"
          variant="ghost"
          size="icon"
          title={t`Open in a new window`}
          aria-label={t`Open in a new window`}
          onClick={() =>
            window.open(location.href, "_blank", "popup,noopener,noreferrer,width=1120,height=800")
          }
        >
          <ArrowUpRight />
        </Button>
        {items.length > 0 && (
          <Button className="app-no-drag" onClick={() => ask()} aria-label={t`Ask Mico`}>
            <Plus />
            <span className="max-sm:hidden">{t`Ask Mico`}</span>
          </Button>
        )}
      </header>
      <div className="panel-scroll">
        <Tabs value={selected?.familyId ?? "cards"} onValueChange={(id) => select(String(id))}>
          <div className="overflow-x-auto flex items-center">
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
                  </TabsTrigger>
                ))}
            </TabsList>
          </div>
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
              <Skeleton className="h-56 w-full" />
            ) : !cards.length && !error ? (
              <div className="panel-empty">
                <LayoutDashboard className="text-muted-foreground" size={34} />
                <h2 className="text-xl font-semibold">{t`What would you like to track?`}</h2>
                <p className="text-muted-foreground">{t`Ask your Mico for a chart, a number, a note or a report.`}</p>
                <Button size="lg" onClick={() => ask()}>
                  <Plus />
                  {bots.length ? t`Ask Mico` : t`Create a Mico`}
                </Button>
              </div>
            ) : (
              <div className="panel-grid">
                {cards.map((item, index) => {
                  const id = item.familyId;
                  const size = (drag?.id === id && drag.size) || sizeFor(item, layout);
                  const update = updates[live.indexOf(item)];
                  return (
                    <article
                      key={id}
                      id={"panel-" + id}
                      tabIndex={-1}
                      className="panel-card"
                      data-panel-id={id}
                      data-target={drag?.target === id || target === id}
                      data-size={size}
                      style={{
                        gridColumn: "span " + size[0],
                        gridRow: "span " + size[2],
                      }}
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
                          <ChartToggle
                            table={!!tables[id]}
                            toggle={() => setTables({ ...tables, [id]: !tables[id] })}
                          />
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
                          table={!!tables[id]}
                        />
                      ) : (
                        <CardBody item={item} liveValue={update?.data} failed={!!update?.isError} />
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
                })}
              </div>
            )}
          </TabsContent>
          {selected && (
            <TabsContent key={selected.familyId} value={selected.familyId}>
              <article className="panel-report">
                <header className="flex flex-wrap items-center gap-2">
                  <div className="me-auto min-w-0">
                    <h2 className="text-xl font-semibold">{selected.title}</h2>
                    <p className="text-xs text-muted-foreground">
                      {botName(selected)} · {stamp(selected)}
                    </p>
                  </div>
                  <ArtifactShareButton
                    label={t`Share report`}
                    familyId={selected.familyId}
                    versionId={selected.id}
                    version={selected.version}
                  />
                  {menu(selected)}
                </header>
                <ReportReply
                  item={selected}
                  client={client}
                  scope={scope}
                  name={botName(selected)}
                />
              </article>
            </TabsContent>
          )}
        </Tabs>
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {notice}
        </p>
      </div>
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
  );
}

function CardBody({
  item,
  liveValue,
  failed,
}: {
  item: DashboardEntry;
  liveValue?: number | null;
  failed: boolean;
}) {
  const { i18n, t } = useLingui();
  const c = item.content;
  const fmt = new Intl.NumberFormat(i18n.locale || "en", {
    maximumSignificantDigits: 15,
  });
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
        <strong className="text-3xl tabular-nums">
          {liveValue == null ? "—" : fmt.format(liveValue)}
        </strong>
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
    <div className="panel-body flex gap-3">
      {metrics.map((m, i) => {
        const fraction = Math.min(1, Math.abs(m.value) / (m.max ?? max));
        const trend = m.trend;
        const lo = trend ? Math.min(...trend) : 0;
        const range = trend ? Math.max(...trend) - lo || 1 : 1;
        return (
          <div className="min-w-0 flex-1" key={i}>
            {m.label && (
              <div className="text-xs truncate" title={m.label}>
                {m.label}
              </div>
            )}
            <div className="flex gap-1 items-center flex-wrap">
              {c.kind === "group" && c.style === "rings" && (
                <svg width="28" height="28" viewBox="0 0 36 36" aria-hidden="true">
                  <circle
                    cx="18"
                    cy="18"
                    r="15"
                    fill="none"
                    stroke="currentColor"
                    opacity=".14"
                    strokeWidth="4"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r="15"
                    fill="none"
                    stroke="currentColor"
                    pathLength="100"
                    strokeDasharray={fraction * 100 + " 100"}
                    transform="rotate(-90 18 18)"
                    strokeWidth="4"
                  />
                </svg>
              )}
              <strong className={c.kind === "group" ? "text-lg" : "text-3xl tracking-tight"}>
                {fmt.format(m.value)}
              </strong>
              {m.unit && <span className="text-sm">{m.unit}</span>}
              {m.delta != null && (
                <span className="text-xs tabular-nums">
                  {m.delta > 0 ? "+" : ""}
                  {fmt.format(m.delta)}
                </span>
              )}
            </div>
            {c.kind === "group" && c.style === "bars" && (
              <div className="bg-muted rounded-full">
                <div
                  className="h-1 bg-primary rounded-full"
                  style={{ width: fraction * 100 + "%" }}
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
                <polyline
                  points={trend
                    .map(
                      (v, j) =>
                        (100 * j) / (trend.length - 1) + "," + (18 - (16 * (v - lo)) / range),
                    )
                    .join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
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
  item,
  client,
  scope,
  name,
}: {
  item: DashboardEntry;
  client: RpcClient;
  scope: string;
  name: string;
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
  const sections = c.kind === "markdown" ? dashboardSections(c.body) : [{ title: "", body: "" }];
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
  function change(patch: Partial<DashboardReply>) {
    setStatus("idle");
    store({ ...reply, ...patch, pending: undefined, nonce: newClientId() });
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
          setReply(next);
        } else store(next);
      } catch {
        setLocalError(true);
        setReply(next);
      }
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  }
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
          <section key={i} className={i ? "panel-section" : "grid gap-3"}>
            {section.title && <h3 className="font-semibold text-lg">{section.title}</h3>}
            {section.body.trim() && (
              <div className="overflow-auto">
                <ChatMarkdown>{section.body}</ChatMarkdown>
              </div>
            )}
            {panel?.chart && <DashboardChart chart={panel.chart} title={section.title || title} />}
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
              note.version === version && note.section === i ? (
                <a key={index} href={"#panel-note-" + index} className="text-sm underline">
                  #{index + 1} {note.text.slice(0, 90)}
                </a>
              ) : null,
            )}
          </section>
        );
      })}
      <div className="panel-reply">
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
        {reply.notes.map((note, i) => (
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
        ))}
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
