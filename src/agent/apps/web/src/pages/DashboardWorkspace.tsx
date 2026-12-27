import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import { type DashboardEntry, readDashboardSnapshot } from "@mycellios/contracts";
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
  GripVertical,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Scaling,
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

type Layout = { order: string[]; sizes: Record<string, string> };
function readLayout(key: string): Layout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(value?.order) && value.sizes && typeof value.sizes === "object") return value;
  } catch {
    /* Window only */
  }
  return { order: [], sizes: {} };
}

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
  const [drag, setDrag] = useState<{ id: string; target?: string; size?: string }>();
  const pointer = useRef<{ x: number; y: number; size: string; type: "move" | "size" } | null>(
    null,
  );
  const reports = items.filter(isReport);
  const cards = items.filter((item) => !isReport(item));
  const order = [...new Set([...layout.order, ...cards.map((item) => item.familyId)])];
  cards.sort((a, b) => order.indexOf(a.familyId) - order.indexOf(b.familyId));
  const tab = params.get("report") || "cards";
  const selected = reports.find((item) => item.familyId === tab || item.id === tab);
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
      { dateStyle: "medium", timeStyle: "short" },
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
      size: layout.sizes[id] ?? "normal",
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
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      const wide = Math.abs(dx) > 40 ? dx > 0 : ["wide", "large"].includes(from.size);
      const tall = Math.abs(dy) > 40 ? dy > 0 : ["tall", "large"].includes(from.size);
      setDrag({ id: drag.id, size: wide ? (tall ? "large" : "wide") : tall ? "tall" : "normal" });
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
        cache.invalidateQueries({ queryKey: queries.artifacts.listSpace.key() }),
        cache.invalidateQueries({ queryKey: queries.artifacts.hasDashboard.key() }),
      ]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function reload() {
    void listing.refetch();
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
          <DropdownMenuItem onClick={() => ask(item)}>{t`Ask Mico to update`}</DropdownMenuItem>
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
              {Object.entries({
                normal: t`Standard`,
                wide: t`Wide`,
                tall: t`Tall`,
                large: t`Large`,
              }).map(([size, label]) => (
                <DropdownMenuItem key={size} onClick={() => resize(id, size)}>
                  {label}
                  {(layout.sizes[id] ?? "normal") === size && <Check className="ms-auto" />}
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
          <div className="overflow-x-auto">
            <TabsList variant="line" aria-label={t`Dashboard`}>
              <TabsTrigger value="cards">
                <LayoutDashboard />
                {t`Cards`}
              </TabsTrigger>
              {reports.map((report) => (
                <TabsTrigger key={report.familyId} value={report.familyId}>
                  <FileText />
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
              <div
                className="panel-grid"
                onPointerMove={track}
                onPointerUp={() => finish(true)}
                onPointerCancel={() => finish(false)}
              >
                {cards.map((item, index) => {
                  const id = item.familyId;
                  return (
                    <article
                      key={id}
                      id={"panel-" + id}
                      tabIndex={-1}
                      className="panel-card"
                      data-panel-id={id}
                      data-target={drag?.target === id || target === id}
                      data-size={(drag?.id === id && drag.size) || layout.sizes[id] || "normal"}
                    >
                      <header className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="panel-drag"
                          title={t`Move card`}
                          aria-label={t`Move card`}
                          onPointerDown={(e) => start(e, id, "move")}
                          onKeyDown={(e) => {
                            if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                              e.preventDefault();
                              move(id, Math.max(index - 1, 0));
                            }
                            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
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
                        {menu(item, index)}
                      </header>
                      <CardBody item={item} />
                      <footer className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span className="me-auto">
                          {botName(item)} · {stamp(item)}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="panel-resize"
                          title={t`Resize card`}
                          aria-label={t`Resize card`}
                          onPointerDown={(e) => start(e, id, "size")}
                          onClick={(e) => {
                            if (!e.detail)
                              resize(id, layout.sizes[id] === "large" ? "normal" : "large");
                          }}
                        >
                          <Scaling />
                        </Button>
                      </footer>
                    </article>
                  );
                })}
              </div>
            )}
          </TabsContent>
          {selected && (
            <TabsContent key={selected.id} value={selected.familyId}>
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
                {selected.content.kind === "html" ? (
                  <iframe
                    title={selected.title}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={withSandboxedArtifactCsp(selected.content.body)}
                  />
                ) : (
                  selected.content.kind === "markdown" && (
                    <div className="overflow-auto">
                      <ChatMarkdown>{selected.content.body}</ChatMarkdown>
                    </div>
                  )
                )}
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

function CardBody({ item }: { item: DashboardEntry }) {
  const { i18n, t } = useLingui();
  const { content } = item;
  const [hovered, setHovered] = useState<number>();
  const format = new Intl.NumberFormat(i18n.locale || "en", { maximumSignificantDigits: 15 });
  if (content.kind === "note")
    return <p className="panel-body whitespace-pre-wrap leading-relaxed">{content.body}</p>;
  if (content.kind === "number" || content.kind === "live") {
    const number = content.kind === "live" ? item.liveValue : content.value;
    return (
      <div className="panel-body flex flex-col justify-center gap-1">
        <strong className="text-4xl font-semibold tracking-tight tabular-nums">
          {number == null ? "—" : format.format(number)}
          {content.kind === "number" && content.unit && (
            <span className="ms-2 text-lg font-medium">{content.unit}</span>
          )}
        </strong>
        {content.kind === "live" && (
          <span className="text-muted-foreground text-xs">
            {content.source === "messages"
              ? t`Chat messages · every 30 s`
              : t`Completed runs · every 30 s`}
          </span>
        )}
      </div>
    );
  }
  if (content.kind !== "chart") return null;
  const { points, style } = content;
  const values = points.map((point) => point.value);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const step = 300 / points.length;
  const x = (index: number) => (index + 0.5) * step;
  const y = (value: number) => 94 - ((value - min) / (max - min || 1)) * 88;
  const active = points[hovered ?? -1] ?? points[points.length - 1]!;
  return (
    <figure className="panel-body flex flex-col gap-1">
      <figcaption className="text-sm tabular-nums">
        <strong>{format.format(active.value)}</strong> · {active.label}
      </figcaption>
      <svg
        className="panel-chart"
        viewBox="0 0 300 100"
        preserveAspectRatio="none"
        role="img"
        aria-label={points.map((p) => p.label + ": " + format.format(p.value)).join(", ")}
        onPointerLeave={() => setHovered(undefined)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setHovered(Math.floor(((event.clientX - box.left) / box.width) * points.length));
        }}
      >
        <path d={`M0 ${y(0)}H300`} stroke="currentColor" opacity=".3" />
        {style === "line" && (
          <polyline
            points={points.map((p, i) => x(i) + "," + y(p.value)).join(" ")}
            stroke="currentColor"
            strokeWidth="2.5"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {points.map((p, i) =>
          style === "bars" ? (
            <rect
              key={i}
              x={x(i) - step * 0.36}
              y={Math.min(y(0), y(p.value))}
              width={step * 0.72}
              height={Math.abs(y(0) - y(p.value))}
              fill="currentColor"
              opacity={active === p ? 1 : 0.66}
              rx="2"
            />
          ) : (
            <circle
              key={i}
              cx={x(i)}
              cy={y(p.value)}
              r={active === p ? 3.5 : 1.7}
              fill="currentColor"
            />
          ),
        )}
      </svg>
      <div className="flex justify-between gap-3 text-xs text-muted-foreground">
        <span>{points[0]!.label}</span>
        <span>{points.at(-1)!.label}</span>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer">{t`View data`}</summary>
        {points.map((p, i) => (
          <div key={i} className="flex justify-between gap-2">
            <span>{p.label}</span>
            <span>{format.format(p.value)}</span>
          </div>
        ))}
      </details>
    </figure>
  );
}

type Reply = { choices: number[]; comment: string; nonce: string };
function blankReply(): Reply {
  return { choices: [], comment: "", nonce: newClientId() };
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
  const key = JSON.stringify(["panel-reply", scope, item.botId, item.threadId, item.id]);
  const options =
    item.content.kind === "markdown" || item.content.kind === "html"
      ? (item.content.choices ?? [])
      : [];
  const [reply, setReply] = useState<Reply>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        typeof saved?.comment === "string" &&
        Array.isArray(saved.choices) &&
        typeof saved.nonce === "string"
      )
        return saved;
    } catch {
      /* Window only */
    }
    return blankReply();
  });
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [localError, setLocalError] = useState(false);
  const sending = status === "sending";
  function change(patch: Partial<Reply>) {
    const next = { ...reply, ...patch, nonce: newClientId() };
    setStatus("idle");
    setReply(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setLocalError(false);
    } catch {
      setLocalError(true);
    }
  }
  async function send() {
    if (sending) return;
    setStatus("sending");
    const title = item.title;
    const version = item.version;
    const text = [
      t`Feedback on “${title}” (v${version})`,
      ...reply.choices.map((i) => options[i]),
      reply.comment.trim(),
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await client.threads.send({
        botId: item.botId,
        taskThreadId: item.task ? item.threadId : undefined,
        text,
        delivery: "queue",
        clientNonce: reply.nonce,
      });
      setReply(blankReply());
      try {
        if (JSON.parse(localStorage.getItem(key) ?? "null")?.nonce === reply.nonce)
          localStorage.removeItem(key);
      } catch {
        setLocalError(true);
      }
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  }
  return (
    <div className="panel-reply">
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((choice, index) => {
            const checked = reply.choices.includes(index);
            return (
              <Button
                key={index}
                className="h-auto py-2 whitespace-normal max-w-full"
                disabled={sending}
                variant={checked ? "default" : "outline"}
                aria-pressed={checked}
                onClick={() =>
                  change({
                    choices: checked
                      ? reply.choices.filter((i) => i !== index)
                      : [...reply.choices, index],
                  })
                }
              >
                {checked && <Check />}
                {choice}
              </Button>
            );
          })}
        </div>
      )}
      <Textarea
        value={reply.comment}
        disabled={sending}
        maxLength={4000}
        aria-label={t`Comment`}
        placeholder={t`Add a comment…`}
        onChange={(event) => change({ comment: event.target.value })}
      />
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs text-muted-foreground">{t`Starts a turn with ${name}. Usage charges may apply.`}</p>
        <Button
          disabled={sending || (!reply.comment.trim() && !reply.choices.length)}
          onClick={() => void send()}
        >
          <Send />
          {sending ? t`Sending…` : t`Send feedback`}
        </Button>
      </div>
      {status === "sent" && <p role="status">{t`Feedback sent`}</p>}
      {status === "error" && (
        <p role="alert">{t`Delivery unconfirmed. Check the chat before retrying.`}</p>
      )}
      {localError && <p role="alert">{t`Could not save the draft on this device.`}</p>}
    </div>
  );
}
