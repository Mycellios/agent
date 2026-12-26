import { useLingui } from "@lingui/react/macro";
import type {
  AwaitingReplies as AwaitingRepliesData,
  AwaitingReplyRecipient,
  AwaitingReplyRequest,
  AwaitingWork,
  AwaitingWorkState,
} from "@mycellios/contracts";
import { BotAvatar, Button, DEFAULT_BOT_AVATAR_COLOR, NativeSelect } from "@mycellios/ui-web";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@mycellios/ui-web/components/ui/collapsible";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@mycellios/ui-web/components/ui/sheet";
import { useIsMobile } from "@mycellios/ui-web/hooks/use-mobile";
import { ChevronDown, ChevronUp, Clock, Square, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { delegatedWorkState, workAgo, workElapsed, workReasonLabel, workStepLabel } from "../lib/delegated-work";
import { ParallelTasks, recentTasks } from "./ParallelTasks";
import type { ConversationRow } from "../lib/thread-tabs";
import type { RpcClient } from "../lib/rpc";

/** While something is still owed, how often the list checks for answers given elsewhere. */
const AWAITING_POLL_MS = 30_000;
/** While a delegated task works, its live card follows its steps this often. */
const AWAITING_LIVE_POLL_MS = 10_000;

type AwaitingClient = {
  tasks: Pick<
    RpcClient["tasks"],
    "awaitingReplies" | "stopAwaitingReply" | "hideAwaitingReplies" | "controlWork"
  >;
};

const EMPTY: AwaitingRepliesData = { requests: [], work: [] };

export type MobileReplyQueue = { preview: string; messages: ReactNode };

export type RenderAwaitingReplies = (queue?: MobileReplyQueue) => ReactNode;

type ReplyBot = { id: string; name: string; color?: string };

/** The reply activity disclosure and the mobile message queue. */
export function AwaitingReplies({
  rpc,
  botId,
  bots,
  refreshKey,
  mobileQueue,
  conversations = [],
}: {
  rpc: AwaitingClient;
  botId: string;
  /** The person's Micos, for Reassign. */
  bots: readonly ReplyBot[];
  /** Changes when the chat's turn or messages move, so the list is read again. */
  refreshKey?: string;
  mobileQueue?: MobileReplyQueue;
  conversations?: readonly ConversationRow[];
}) {
  const { t } = useLingui();
  const mobile = useIsMobile();
  const progressId = useId();
  const [expanded, setExpanded] = useState(false);
  const [data, setData] = useState<AwaitingRepliesData>(EMPTY);
  /** When the list was last read: relative times move with each read. */
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  /** Requests hidden here before the server confirms, so Hide answers at once. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const current = useRef(botId);
  current.current = botId;

  useEffect(() => {
    setData(EMPTY);
    setError(false);
    setHidden(new Set());
  }, [botId]);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let delay = AWAITING_POLL_MS;
    const tick = () => {
      if (document.visibilityState === "visible") void load();
      else timer = window.setTimeout(tick, delay);
    };
    const load = async () => {
      try {
        const listed = await rpc.tasks.awaitingReplies({ botId });
        if (!live) return;
        setData(listed);
        setNow(Date.now());
        const owed = listed.work.length > 0 || listed.requests.some((request) => !request.settled);
        // A working task's live card follows its steps; everything else checks less often.
        delay = listed.work.some((work) => work.state === "working") ? AWAITING_LIVE_POLL_MS : AWAITING_POLL_MS;
        if (owed) timer = window.setTimeout(tick, delay);
      } catch {
        // Retain the last confirmed state and recover even if this chat has no new turn.
        if (live) timer = window.setTimeout(tick, AWAITING_POLL_MS);
      }
    };
    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [rpc, botId, refreshKey, reload]);

  const requests = data.requests.filter((request) => !hidden.has(request.requestId));
  const linked = new Set(data.work.filter(item => item.botId === botId).map(item => item.threadId));
  const parallel = recentTasks(conversations.filter(row => !linked.has(row.threadId)));
  const hasActivity = requests.length > 0 || data.work.length > 0 || parallel.length > 0;
  if (!hasActivity && !mobileQueue) return null;

  async function act(key: string, action: () => Promise<unknown>) {
    if (busy) return;
    const owner = current.current;
    setBusy(key);
    setError(false);
    try {
      await action();
    } catch {
      if (current.current === owner) setError(true);
    } finally {
      if (current.current === owner) {
        setBusy(null);
        setReload((value) => value + 1);
      }
    }
  }

  async function hide(requestIds: string[]) {
    const owner = current.current;
    setError(false);
    setHidden((previous) => new Set([...previous, ...requestIds]));
    try {
      await rpc.tasks.hideAwaitingReplies({ requestIds });
    } catch {
      if (current.current !== owner) return;
      setHidden((previous) => {
        const next = new Set(previous);
        for (const id of requestIds) next.delete(id);
        return next;
      });
      setError(true);
      setExpanded(true);
    }
  }

  const settled = requests.length > 0 && !data.work.length && requests.every((request) => request.settled);
  const recipients = requests.flatMap((request) => request.recipients);
  const total = recipients.length;
  const done = recipients.filter((recipient) => recipient.state === "replied").length;
  const failed = recipients.filter((recipient) => recipient.state === "failed").length;
  // The header names what is happening now, and only what is true: delegated work that has not
  // started after 10 minutes, someone who needs the person, whoever actually works, a task
  // waiting for its PC, whoever is still in line, work waiting on other work, a stopped task.
  const active = recipients.find((recipient) => recipient.state === "needs_you")
    ?? recipients.find((recipient) => recipient.state === "working")
    ?? recipients.find((recipient) => recipient.state === "asked");
  // Recipients can finish before the server releases their combined result.
  const allAnswered = total > 0 && done === total;
  const requestsFinished = total > 0 && !active;
  const endedWithFailures = requestsFinished && failed > 0;
  const work = data.work.map((item) => ({ item, state: delegatedWorkState(item) }));
  const workIn = (state: AwaitingWorkState) => work.find((entry) => entry.state === state)?.item;
  const stalled = work.filter((entry) => entry.item.notStarted && entry.state === "queued").map((entry) => entry.item);
  type Lead = { from: "request" | "work"; mark: MarkState; text: string; when?: string | null };
  const leadOf = (): Lead | null => {
    if (settled) return null;
    const stalledWork = stalled[0];
    if (stalledWork) {
      const name = stalledWork.name;
      return { from: "work", mark: "needs_you", text: t`${name} hasn't started after 10 minutes` };
    }
    if (active?.state === "needs_you") {
      const name = active.name;
      return { from: "request", mark: "needs_you", text: t`${name} needs you` };
    }
    const waitingOnPerson = workIn("needs_you");
    if (waitingOnPerson) {
      const name = waitingOnPerson.name;
      return { from: "work", mark: "needs_you", text: t`${name} needs you` };
    }
    if (active?.state === "working") {
      const name = active.name;
      return { from: "request", mark: "working", text: t`${name} is working on it` };
    }
    const working = workIn("working");
    if (working) {
      const name = working.name;
      return {
        from: "work",
        mark: "working",
        text: t`${name} is working on it`,
        when: workAgo(working.lastActivityAt ?? working.startedAt, now),
      };
    }
    const waitingForPc = workIn("waiting_for_pc");
    if (waitingForPc) {
      const name = waitingForPc.name;
      const pc = waitingForPc.pcName;
      return {
        from: "work",
        mark: "asked",
        text: pc ? t`${name} is waiting for ${pc}` : t`${name} is waiting for its PC`,
      };
    }
    if (active) {
      const name = active.name;
      return { from: "request", mark: "asked", text: t`${name} hasn't started yet` };
    }
    const queued = workIn("queued");
    if (queued) {
      const name = queued.name;
      const reason = workReasonLabel(queued.reason);
      return { from: "work", mark: "asked", text: reason ? `${name} · ${reason}` : t`${name} hasn't started yet` };
    }
    const waiting = workIn("waiting");
    if (waiting) {
      const name = waiting.name;
      const reason = workReasonLabel(waiting.reason);
      return { from: "work", mark: "asked", text: reason ? `${name} · ${reason}` : t`${name} waits on other work` };
    }
    const stopped = workIn("stopped");
    if (stopped) {
      const name = stopped.name;
      return { from: "work", mark: "stopped", text: t`The task for ${name} is stopped` };
    }
    return null;
  };
  const lead = leadOf();
  const showingWork = lead?.from === "work";
  const label = parallel.length ? t`Tasks` : showingWork ? t`Delegated work`
    : allAnswered ? t`Replies in`
    : requestsFinished || settled ? t`Requests finished`
    : t`Waiting for replies`;
  const summary = parallel.length ? label : lead?.text ?? label;
  // The mobile trigger keeps everything on one line.
  const headline = !parallel.length && lead?.when ? `${summary} · ${lead.when}` : summary;
  // A filling ring while replies come in, a check once all answered, a cross when some failed.
  // Delegated work shows its own state: the reply count says nothing about it.
  const parallelMark = parallel.some(row => row.state === "waiting") ? "needs_you"
    : parallel.some(row => row.state === "running") ? "working"
    : parallel.some(row => row.state === "queued") ? "asked" : "replied";
  const glyph = parallel.length && !lead && !endedWithFailures
    ? <StateMark state={parallelMark} />
    : lead?.from === "work" ? <StateMark state={lead.mark} />
    : endedWithFailures ? <StateMark state="failed" />
    : allAnswered ? <StateMark state="replied" />
    : requestsFinished || settled ? <StateMark state="stopped" />
    : <ProgressRing done={done} total={total} />;
  const progress = showingWork ? null
    : endedWithFailures ? t`${done} answered · ${failed} failed`
    : total > 1 ? t`${done} of ${total} replies in` : null;
  const count = parallel.length ? parallel.length + data.work.length + requests.length : total === 0 || showingWork ? null
    : endedWithFailures ? t`${done}/${total} · ${failed} failed` : t`${done}/${total}`;
  const dismiss = () => void hide(requests.map((request) => request.requestId));
  const requestRows = (finished: boolean) => requests
    .filter((request) => request.recipients.every((recipient) => replyOrder[recipient.state] >= replyOrder.failed) === finished)
    .map((request) => (
      <RequestRows
        key={request.requestId}
        request={request}
        bots={bots}
        busy={busy}
        onStop={(recipient) =>
          void act(`${request.requestId}:${recipient.botId}`, () =>
            rpc.tasks.stopAwaitingReply({ requestId: request.requestId, botId: recipient.botId }),
          )
        }
      />
    ));
  const workRows = (urgent: boolean) => work
    .filter(({ item, state }) => (
      state === "needs_you" || state === "stopped" || (state === "queued" && Boolean(item.notStarted))
    ) === urgent)
    .map(({ item: work }) => (
      <WorkRow
        key={work.taskId}
        work={work}
        bots={bots}
        busy={busy}
        now={now}
        onControl={(action, reassignTo) =>
          void act(work.taskId, () =>
            rpc.tasks.controlWork({
              taskId: work.taskId,
              expectedRevision: work.revision,
              action,
              ...(reassignTo ? { botId: reassignTo } : {}),
            }),
          )
        }
      />
    ));
  const activity = hasActivity ? (
    <div className="flex min-w-0 flex-col gap-1">
      {workRows(true)}
      {requestRows(false)}
      {workRows(false)}
      {requestRows(true)}
      {parallel.length ? <ParallelTasks botId={botId} rows={parallel} /> : null}
      {error ? (
        <p
          role="alert"
          className="text-xs text-muted-foreground"
        >{t`The list could not be updated. Try again.`}</p>
      ) : null}
    </div>
  ) : null;

  if (mobile || mobileQueue) {
    const sheetTitle = mobileQueue ? t`Messages waiting to send` : label;
    return (
      <section
        key={botId}
        data-testid="awaiting-replies"
        data-settled={settled || undefined}
        aria-label={sheetTitle}
        className="pointer-events-auto mx-auto mb-2 w-fit min-w-0 max-w-full"
      >
        <Sheet>
          <SheetTrigger
            render={<Button variant="secondary" />}
            aria-label={sheetTitle}
            className="h-11 max-w-full gap-2 rounded-full px-4"
          >
            {mobileQueue ? <Clock aria-hidden="true" /> : glyph}
            <span className="min-w-0 truncate" dir="auto">{mobileQueue?.preview ?? headline}</span>
            <ChevronUp aria-hidden="true" />
          </SheetTrigger>
          <SheetContent
            side="bottom"
            showCloseButton={false}
            className="max-h-[85dvh] gap-0 overflow-hidden rounded-t-2xl motion-reduce:transition-none"
          >
            <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
              <SheetTitle>{sheetTitle}</SheetTitle>
              <SheetClose render={<Button variant="ghost" size="icon" className="size-11" aria-label={t`Close`} />}>
                <X aria-hidden="true" />
              </SheetClose>
            </div>
            <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {mobileQueue && activity ? <h3 className="text-sm font-medium">{label}</h3> : null}
              {activity}
              {settled ? (
                <Button variant="ghost" onClick={dismiss}>
                  {t`Hide this list`}
                </Button>
              ) : null}
              {mobileQueue?.messages}
            </div>
          </SheetContent>
        </Sheet>
      </section>
    );
  }

  return (
    <section
      data-testid="awaiting-replies"
      data-settled={settled || undefined}
      aria-label={label}
      className="pointer-events-auto mx-auto mb-2 w-full min-w-0 max-w-[42rem]"
    >
      <Collapsible
        open={expanded}
        onOpenChange={setExpanded}
        className="rounded-xl border border-border bg-background"
      >
        <div className="flex min-w-0 items-center gap-1 pe-1">
          <CollapsibleTrigger
            render={<Button variant="ghost" />}
            aria-label={label}
            aria-describedby={progress ? progressId : undefined}
            className="group min-w-0 flex-1 justify-start gap-2 text-start"
          >
            {glyph}
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {summary}
              {!parallel.length && lead?.when ? <span className="text-muted-foreground"> · {lead.when}</span> : null}
            </span>
            {count ? (
              <span className="shrink-0 text-sm tabular-nums text-muted-foreground" aria-hidden="true">{count}</span>
            ) : null}
            {progress ? <span id={progressId} className="sr-only">{progress}</span> : null}
            <ChevronDown
              className="size-4 shrink-0 -rotate-90 text-muted-foreground transition-transform duration-200 group-aria-expanded:rotate-0 motion-reduce:transition-none rtl:rotate-90"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          {settled && !parallel.length ? (
            <Button size="icon-sm" variant="ghost" aria-label={t`Hide this list`} onClick={dismiss}>
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <CollapsibleContent>
          <div className="max-h-[min(14rem,32dvh)] overflow-y-auto overscroll-contain px-1 pb-1">
            {activity}
            {settled && parallel.length > 0 ? <Button variant="ghost" onClick={dismiss}>{t`Hide this list`}</Button> : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

type MarkState = AwaitingReplyRecipient["state"];

/**
 * A recipient's state as one ring: dotted while still in line or waiting on the person,
 * a turning arc while working, a filled check once answered and a filled cross when it
 * failed (muted when stopped). Decorative: the state is always written beside it.
 */
function StateMark({ state, className = "" }: { state: MarkState; className?: string }) {
  const ended = state === "replied" || state === "failed" || state === "stopped";
  const fill = state === "failed" ? "fill-destructive" : state === "replied" ? "fill-foreground/70" : "fill-muted-foreground/50";
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-mark={state}
      className={`size-4 shrink-0 overflow-visible ${
        state === "working" ? "animate-spin [animation-duration:0.9s] motion-reduce:animate-none" : ""
      } ${className}`}
    >
      {state === "asked" || state === "needs_you" ? (
        <circle cx="8" cy="8" r="6" strokeWidth="1.5" strokeDasharray="1.2 2"
          className={state === "needs_you" ? "stroke-warning" : "stroke-muted-foreground"} />
      ) : null}
      {state === "working" ? (
        <>
          <circle cx="8" cy="8" r="6" strokeWidth="1.5" className="stroke-border" />
          <circle cx="8" cy="8" r="6" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="12 100"
            className="stroke-foreground" />
        </>
      ) : null}
      {ended ? <circle cx="8" cy="8" r="8" className={fill} /> : null}
      {state === "replied" ? (
        <path d="M4.8 8.4 7.04 10.8 11.52 6" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"
          className="stroke-background" />
      ) : null}
      {state === "failed" || state === "stopped" ? (
        <path d="M5.6 5.6 10.4 10.4M10.4 5.6 5.6 10.4" strokeWidth="1.75" strokeLinecap="round"
          className="stroke-background" />
      ) : null}
    </svg>
  );
}

/** The header's progress: a ring that fills as replies come in. */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const length = 2 * Math.PI * 6;
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="size-4 shrink-0">
      <circle cx="8" cy="8" r="6" strokeWidth="1.5" className="stroke-border" />
      <circle cx="8" cy="8" r="6" strokeWidth="1.5" strokeLinecap="round"
        className="stroke-foreground transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
        strokeDasharray={length} strokeDashoffset={length * (1 - done / Math.max(total, 1))} transform="rotate(-90 8 8)" />
    </svg>
  );
}

const replyOrder: Record<AwaitingReplyRecipient["state"], number> = {
  needs_you: 0,
  working: 1,
  asked: 2,
  failed: 3,
  replied: 4,
  stopped: 5,
};

function RequestRows({
  request,
  bots,
  busy,
  onStop,
}: {
  request: AwaitingReplyRequest;
  bots: readonly ReplyBot[];
  busy: string | null;
  onStop: (recipient: AwaitingReplyRecipient) => void;
}) {
  const { t } = useLingui();
  const states = {
    asked: t`Queued`,
    working: t`Working`,
    needs_you: t`Needs you`,
    replied: t`Answered`,
    failed: t`Failed`,
    stopped: t`Stopped`,
  };
  const total = request.recipients.length;
  const done = request.recipients.filter((recipient) => recipient.state === "replied").length;
  const group = request.groupName;
  return (
    <div
      data-awaiting-request={request.requestId}
      data-settled={request.settled ? "true" : "false"}
      className="flex flex-col gap-1 rounded-xl bg-muted/40 px-3 py-2"
    >
      {total > 1 || group ? (
        <p className="text-xs font-medium tabular-nums text-muted-foreground" role="status">
          {t`${done} of ${total} replies in`}
          {group ? <span className="ms-1 font-normal">· {t`in ${group}`}</span> : null}
        </p>
      ) : null}
      {[...request.recipients].sort((a, b) => replyOrder[a.state] - replyOrder[b.state]).map((recipient) => {
        const name = recipient.name;
        const stoppable = recipient.state === "asked" || recipient.state === "working";
        return (
          <div
            key={recipient.botId}
            data-recipient={recipient.botId}
            data-state={recipient.state}
            className="flex min-h-9 min-w-0 items-center gap-2 text-sm pointer-coarse:min-h-11"
          >
            <BotAvatar color={bots.find((bot) => bot.id === recipient.botId)?.color ?? DEFAULT_BOT_AVATAR_COLOR} identity={recipient.botId} size={20} />
            <span
              className={`min-w-0 flex-1 truncate font-medium ${recipient.state === "stopped" ? "text-muted-foreground" : ""}`}
              dir="auto"
              title={name}
            >{name}</span>
            <span
              className={`shrink-0 text-xs ${
                recipient.state === "failed" ? "text-destructive"
                  : recipient.state === "needs_you" ? "text-warning"
                  : "text-muted-foreground"
              }`}
            >{states[recipient.state]}</span>
            <StateMark state={recipient.state} />
            {stoppable ? (
              <Button
                size="xs"
                variant="ghost"
                className="pointer-coarse:size-11"
                title={t`Stop`}
                aria-label={t`Stop ${name}`}
                disabled={busy !== null}
                onClick={() => onStop(recipient)}
              ><Square aria-hidden="true" /></Button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The delegated task's title, linked to its own conversation when the server names one. */
function WorkTitle({ work, fallback }: { work: AwaitingWork; fallback: string }) {
  const title = work.title ?? fallback;
  const className = "min-w-0 flex-1 truncate font-medium";
  return work.threadId ? (
    <Link
      data-testid="awaiting-work-open"
      to={{
        pathname: `/app/${encodeURIComponent(work.botId)}`,
        search: `?task=${encodeURIComponent(work.threadId)}`,
      }}
      title={title}
      dir="auto"
      className={`${className} underline-offset-4 hover:underline`}
    >{title}</Link>
  ) : (
    <span className={className} dir="auto" title={title}>{title}</span>
  );
}

/**
 * One delegated task: its title (opening its conversation), who does it, its true state and
 * when it last moved. A working task is its live card: how long it has run and its last three
 * steps, named by kind only. Work that has not started after 10 minutes says so and can be
 * cancelled here.
 */
function WorkRow({
  work,
  bots,
  busy,
  now,
  onControl,
}: {
  work: AwaitingWork;
  bots: readonly ReplyBot[];
  busy: string | null;
  now: number;
  onControl: (action: "pause" | "resume" | "cancel" | "reassign", botId?: string) => void;
}) {
  const { t } = useLingui();
  const name = work.name;
  const state = delegatedWorkState(work);
  if (work.paused) {
    // The stopped task card: continue where it stopped, give it to another Mico, or cancel it.
    return (
      <div
        data-awaiting-work={work.taskId}
        data-state="stopped"
        className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2"
      >
        <p className="text-sm" dir="auto">
          {work.stopping ? t`${name} is stopping its task` : t`The task for ${name} is stopped`}
        </p>
        {work.title ? (
          <div className="flex min-w-0 text-sm">
            <WorkTitle work={work} fallback={work.title} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            disabled={busy !== null || work.stopping}
            onClick={() => onControl("resume")}
          >{t`Continue`}</Button>
          <NativeSelect
            aria-label={t`Reassign task`}
            value=""
            disabled={busy !== null || work.stopping}
            onChange={(event) => {
              if (event.target.value) onControl("reassign", event.target.value);
            }}
          >
            <option value="">{t`Reassign…`}</option>
            {bots
              .filter((bot) => bot.id !== work.botId)
              .map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))}
          </NativeSelect>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null || work.stopping}
            onClick={() => onControl("cancel")}
          >{t`Cancel task`}</Button>
        </div>
      </div>
    );
  }
  const attention = Boolean(work.notStarted) && state === "queued";
  const pc = work.pcName;
  const stateLabel = attention ? t`Hasn't started after 10 minutes`
    : workReasonLabel(work.reason) ?? (state === "queued" ? t`Not started yet`
    : state === "waiting_for_pc" ? pc ? t`Waiting for ${pc}` : t`Waiting for its PC`
    : state === "needs_you" ? t`Needs you`
    : state === "waiting" ? t`Waiting on other work`
    : t`Working`);
  const when = state === "working" ? workAgo(work.lastActivityAt ?? work.startedAt, now)
    : state === "queued" && work.reason !== "scheduled" ? workAgo(work.queuedSince ?? work.delegatedAt, now)
    : null;
  const running = state === "working" ? workElapsed(work.startedAt, now) : null;
  const steps = state === "working" ? work.steps ?? [] : [];
  // Older servers name no title or state: the row keeps their single line.
  const fallback = !work.state
    ? state === "waiting" ? t`${name} waits on other work`
      : state === "queued" ? t`${name} hasn't started yet` : t`${name} is working on a delegated task`
    : t`Delegated task`;
  const mark: MarkState = attention || state === "needs_you" ? "needs_you" : state === "working" ? "working" : "asked";
  return (
    <div
      data-awaiting-work={work.taskId}
      data-state={state}
      data-attention={attention || undefined}
      className="flex min-w-0 flex-col gap-1 rounded-xl bg-muted/40 px-3 py-2 text-sm"
    >
      <div className="flex min-w-0 items-center gap-2">
        <StateMark state={mark} />
        <WorkTitle work={work} fallback={fallback} />
        {running ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            <span className="sr-only">{t`Elapsed`} </span>{running}
          </span>
        ) : null}
        {attention ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null || work.stopping}
            onClick={() => onControl("cancel")}
          >{t`Cancel task`}</Button>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          aria-label={t`Stop ${name}`}
          disabled={busy !== null || work.stopping}
          onClick={() => onControl("pause")}
        >{t`Stop`}</Button>
      </div>
      {work.state ? (
        <p
          data-testid="awaiting-work-state"
          className={`min-w-0 wrap-anywhere ps-6 text-xs ${attention ? "text-warning" : "text-muted-foreground"}`}
          dir="auto"
        >
          {name} · {stateLabel}{when ? ` · ${when}` : ""}
        </p>
      ) : null}
      {steps.length ? (
        <ol aria-label={t`Latest steps of ${name}`} className="flex min-w-0 flex-col gap-0.5 ps-6 text-xs text-muted-foreground">
          {steps.map((step, index) => (
            <li
              key={`${step.at}:${index}`}
              className={`truncate ${index === steps.length - 1 ? "text-foreground/80" : ""}`}
            >{workStepLabel(step.tool)}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
