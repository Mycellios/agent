import { useLingui } from "@lingui/react/macro";
import type { Run, TaskCost, ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import { lastRunOutput, runHealth } from "@mycellios/core/run-health";
import { MODEL_RETRY_ACTIVITY, notificationLead, observedTools, type ToolObservation } from "@mycellios/core";
import { Button } from "@mycellios/ui-web";
import type { GroupAvatarMember } from "@mycellios/ui-web";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@mycellios/ui-web/components/ui/sheet";
import { useIsMobile } from "@mycellios/ui-web/hooks/use-mobile";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getToolActivityExpanded, subscribeToolActivity } from "../lib/tool-activity-preference";
import { liveThreadDisconnected, subscribeLiveThreadConnection } from "../lib/live-thread-connection";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { RunExecutionDetails } from "./RunExecutionDetails";
import { ActivityShine, ThinkingAvatar, useThinkingLabel } from "./ThinkingActivity";
import { useCommandActivity } from "../lib/use-command-activity";
import { describeRunActivity, runMessageRecipients, type RunActivity } from "../lib/run-activity-label";
import { latestTurnNote } from "../lib/natural-turn";
import { useResponseStyle } from "../lib/response-style";
import { useRunActivityText } from "./run-activity-text";

type ActivityStep = {
  label: string;
  count: number;
  outcome?: "error" | "paused";
  elapsedMs?: number;
};

const commandLabel = /^\s*running:/i;

function presentActivityLabel(value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > 180 ? `${text.slice(0, 179)}…` : text;
}

function toolActivityLabel(tool: ToolObservation): string {
  const command = tool.command?.replace(/\s+/g, " ").trim();
  const detail = tool.detail?.replace(/\s+/g, " ").trim();
  return presentActivityLabel(command || detail || tool.name.replaceAll("_", " "));
}

/** What a tool step is doing, named from the tool and, for messages to Micos, their delivered receipt. */
function toolActivity(tool: ToolObservation, messages: readonly ThreadMessage[], runId: string, running: boolean) {
  const peers = tool.name === "message_bot"
    ? runMessageRecipients(messages, runId, running ? tool.updatedAt : undefined)
    : undefined;
  return describeRunActivity({ name: tool.name, label: tool.detail }, peers);
}

/** When the run last showed activity: its output, tool calls and command output. */
function latestActivityAt(lastOutputAt: string | null, tools: readonly ToolObservation[]): number {
  const times = [lastOutputAt, ...tools.flatMap((tool) => [tool.updatedAt, tool.commandStartedAt, tool.commandFinishedAt])]
    .map((value) => Date.parse(value ?? ""))
    .filter(Number.isFinite);
  return times.length ? Math.max(...times) : NaN;
}

/** A running turn's latest finished milestone, as one short plain line under its status (natural style). */
function MilestoneNote({ note }: { note?: string }) {
  const lead = note ? notificationLead(note) : "";
  // A span, so it can also sit inside the narrow screen's activity button.
  return lead ? <span data-testid="run-milestone" dir="auto" className="mt-0.5 line-clamp-2 max-w-prose break-words text-xs text-muted-foreground">{lead}</span> : null;
}

/** No new event for this long shows when the Mico last did something. */
const LAST_ACTIVITY_HINT_MS = 2 * 60_000;

function summarizeSteps(steps: readonly ActivityStep[], describe: (label: string) => string) {
  return steps.reduce<ActivityStep[]>((summary, step) => {
    const label = describe(step.label);
    const last = summary.at(-1);
    if (last?.label === label && last.outcome === step.outcome) last.count += step.count;
    else summary.push({ ...step, label });
    return summary;
  }, []).slice(-8);
}

function RunActivityDiagnostics({ run, cost, tools, legacyCommands }: {
  run: Run; cost?: TaskCost; tools: ToolObservation[]; legacyCommands: string[];
}) {
  const { t } = useLingui();
  return <div className="mt-2 space-y-2">
    {run.modelId || run.modelProvider || cost?.runId === run.id ? <RunExecutionDetails run={run} cost={cost} /> : null}
    {legacyCommands.map(command => <pre key={command} className="max-h-40 overflow-auto whitespace-pre-wrap break-words" data-testid="latest-run-activity">{command}</pre>)}
    {tools.filter((tool) => tool.command || tool.detail || tool.output || tool.error || tool.cwd).map((tool) => (
      <details key={tool.id}>
        <summary className="cursor-pointer rounded-sm py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          {tool.name.replaceAll("_", " ")}
        </summary>
        <div className="space-y-1 ps-3">
          {tool.command || tool.detail ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{tool.command ?? tool.detail}</pre> : null}
          {tool.cwd ? <p className="break-all">{t`Working directory`}: {tool.cwd}</p> : null}
          {tool.exitCode != null ? <p>{t`Exit code`}: {tool.exitCode}</p> : null}
          {tool.output ? <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{tool.output}</pre> : null}
          {tool.outputTruncated ? <p>{t`Showing the last 12000 characters of output.`}</p> : null}
          {tool.error ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-destructive">{tool.error}</pre> : null}
        </div>
      </details>
    ))}
  </div>;
}

function TechnicalActivity({ run, cost, tools, legacyCommands }: {
  run: Run; cost?: TaskCost; tools: ToolObservation[]; legacyCommands: string[];
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return <details className="text-muted-foreground" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{t`Technical details`}</summary>
    {open ? <RunActivityDiagnostics run={run} cost={cost} tools={tools} legacyCommands={legacyCommands} /> : null}
  </details>;
}

/** The event stream can precede run metadata. Keep activity folded and request that metadata. */
export function PendingRunActivity({ messages, bots, onRefresh, turnActivity }: {
  messages: ThreadMessage[]; bots: GroupAvatarMember[]; onRefresh: () => Promise<void>; turnActivity?: ReactNode;
}) {
  const { t } = useLingui();
  const refresh = useRef(onRefresh); refresh.current = onRefresh;
  useEffect(() => {
    let disposed = false, pending = false;
    const update = async () => {
      if (disposed || pending || document.hidden) return;
      pending = true;
      try { await refresh.current(); } catch { /* Keep unknown status; never retry the task. */ }
      finally { pending = false; }
    };
    void update();
    const timer = window.setInterval(() => void update(), 30_000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  const live = messages.findLast(message => message.id.startsWith("progress:"));
  const steps = summarizeSteps(live?.blocks.flatMap(block => block.kind === "steps" ? block.steps : []) ?? [], presentActivityLabel);
  const describe = useRunActivityText();
  const natural = useResponseStyle() === "natural";
  const running = live ? observedTools(live.blocks).findLast(tool => tool.outcome === "running") : undefined;
  const current = running && live?.runId ? toolActivity(running, messages, live.runId, true) : undefined;
  const tail = live?.blocks.at(-1);
  const retrying = tail?.kind === "progress" && tail.activity && tail.text === MODEL_RETRY_ACTIVITY;
  const thinking = useThinkingLabel(live?.runId ?? live?.id ?? "pending", !current && !retrying);
  const shine = retrying
    ? <ActivityShine text={t`Retrying the model request…`} />
    : current
    ? <ActivityShine text={describe(current)} />
    : <ActivityShine text={thinking.text} spoken={thinking.spoken} />;
  const milestone = natural && live?.runId ? latestTurnNote(messages, live.runId) : undefined;
  return <div className="flex min-w-0 items-start gap-2.5 px-1 py-2">
    <ThinkingAvatar members={bots} size={24} />
    <div className="min-w-0 max-w-prose text-xs text-muted-foreground">
      {steps.length || turnActivity ? <details>
        <summary className="w-fit cursor-pointer rounded-sm py-1">{shine}</summary>
        {turnActivity}
        {steps.length ? <ol aria-label={t`Task activity`} className="space-y-1 py-1 text-xs">
          {steps.map((step, index) => <li key={index}>{step.label}{step.count > 1 ? ` ×${step.count}` : ""}</li>)}
        </ol> : null}
      </details> : <span role="status" className="inline-block py-1">{shine}</span>}
      <MilestoneNote note={milestone} />
    </div>
  </div>;
}

/** How long a new turn may take to start before its queued or waiting state is shown. */
const START_GRACE_MS = 10_000;

/** This observer only reads state. It never stops, retries or restarts a run. */
export function RunActivityStatus({
  run,
  messages,
  bots,
  activity,
  turnActivity,
  cost,
  missingComputer,
  queuedBehind,
  onRefresh,
  onOpenComputer,
}: {
  run: Run;
  messages: ThreadMessage[];
  bots: GroupAvatarMember[];
  activity?: string;
  turnActivity?: ReactNode;
  cost?: TaskCost;
  missingComputer?: boolean;
  /** The owner's other conversation whose turn this queued turn waits for. */
  queuedBehind?: ThreadSnapshot["queuedBehind"];
  onRefresh: () => Promise<void>;
  onOpenComputer?: () => void;
}) {
  const { t, i18n } = useLingui();
  const [now, setNow] = useState(Date.now);
  const [disclosure, setDisclosure] = useState<{ runId: string; expanded: boolean; open: boolean } | null>(null);
  const isMobile = useIsMobile();
  const expanded = useSyncExternalStore(subscribeToolActivity, getToolActivityExpanded, () => false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const observation = useRef({ stamp: run.observedAt, receivedAt: Date.now() });
  if (observation.current.stamp !== run.observedAt)
    observation.current = { stamp: run.observedAt, receivedAt: Date.now() };
  useEffect(() => {
    let disposed = false;
    let refreshing = false;
    let lastRefresh = 0;
    const tick = () => {
      if (document.hidden || disposed) return;
      const time = Date.now();
      setNow(time);
      if (refreshing || time - lastRefresh < 30_000) return;
      lastRefresh = time;
      refreshing = true;
      void refresh
        .current()
        .catch(() => undefined)
        .finally(() => {
          refreshing = false;
        });
    };
    const timer = window.setInterval(tick, 1_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [run.id]);
  const observed = run.observedAt ? Date.parse(run.observedAt) : NaN;
  const serverNow = Number.isFinite(observed)
    ? observed + Math.max(0, now - observation.current.receivedAt)
    : now;
  const health = runHealth(run, {
    now: serverNow,
    missingComputer,
    lastOutputAt: lastRunOutput(run, messages),
  });
  const liveMessage = messages.findLast((message) =>
    message.id === `progress:${run.id}` ||
    (message.id.startsWith("progress:") && message.runId === run.id),
  );
  const latestSteps = liveMessage?.blocks.findLast((block) => block.kind === "steps");
  const latestTool = latestSteps?.kind === "steps" ? latestSteps.steps.at(-1)?.label : undefined;
  const tail = liveMessage?.blocks.at(-1);
  const scopedActivity = tail?.kind === "progress" && tail.activity ? tail.text : undefined;
  // The turn waits for its own background work (a command still running): a timed row.
  const backgroundSince = tail?.kind === "progress" && tail.waiting === "background"
    ? Date.parse(tail.since ?? liveMessage?.createdAt ?? "") : NaN;
  const backgroundWait = Number.isFinite(backgroundSince) || (tail?.kind === "progress" && tail.waiting === "background");
  const legacyActivity = messages.some(message => message.id.startsWith("progress:")) ? undefined : activity;
  const latestActivity = scopedActivity || latestTool || legacyActivity;
  const thinking = scopedActivity === "Thinking…";
  const retrying = scopedActivity === MODEL_RETRY_ACTIVITY;
  const showActivity = !thinking && !retrying && latestActivity && ["running", "quiet", "unknown", "recovering"].includes(health.state);
  const conversation = queuedBehind?.title;
  const labels = {
    idle: t`Finished`,
    waiting: t`Waiting for your response`,
    queued: !queuedBehind
      ? t`Queued`
      : queuedBehind.main
        ? t`Waiting for the main chat to finish`
        : conversation
          ? t`Waiting for “${conversation}” to finish`
          : t`Waiting for another conversation to finish`,
    blocked: t`Cannot start: virtual computer unavailable`,
    starting: t`Waiting to start`,
    recovering: t`Checking connection…`,
    running: t`Thinking it through…`,
    quiet: t`Working…`,
    // As in the reference app, a turn that runs shows its activity; a missing lease is not a problem
    // to report. A lease that expired (recovering) or stopped live updates still say so.
    unknown: t`Thinking it through…`,
  };
  const duration = (ms: number) => {
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    const unit = (value: number, name: "hour" | "minute" | "second") =>
      new Intl.NumberFormat(i18n.locale || "en", {
        style: "unit",
        unit: name,
        unitDisplay: "short",
      }).format(value);
    return minutes >= 60
      ? `${unit(Math.floor(minutes / 60), "hour")} ${unit(minutes % 60, "minute")}`
      : minutes > 0 ? unit(minutes, "minute") : unit(Math.floor(ms / 1000), "second");
  };
  const toolSteps = latestSteps?.kind === "steps" ? latestSteps.steps : [];
  const toolEvents = useCommandActivity(run.id, run.botId, liveMessage ? observedTools(liveMessage.blocks) : []);
  const terminalCommand = t`Terminal command`;
  const timelineLabel = (label: string) => commandLabel.test(label) ? terminalCommand : presentActivityLabel(label);
  const stepElapsed = (tool: ToolObservation): number | undefined => {
    const started = tool.commandStartedAt ? Date.parse(tool.commandStartedAt) : NaN;
    const finished = tool.commandFinishedAt ? Date.parse(tool.commandFinishedAt) : NaN;
    if (Number.isFinite(started)) {
      return Math.max(0, (Number.isFinite(finished) ? finished : now) - started);
    }
    return tool.durationMs;
  };
  const visibleSteps: ActivityStep[] = toolEvents.length
    ? toolEvents.slice(-8).map((tool) => ({
        label: tool.command || tool.commandStatus || tool.output || tool.name === "shell" ||
          tool.name === "command_status" || commandLabel.test(tool.detail ?? "")
          ? terminalCommand : toolActivityLabel(tool),
        count: 1,
        outcome: tool.outcome === "error" || tool.outcome === "paused" ? tool.outcome : undefined,
        elapsedMs: stepElapsed(tool),
      }))
    : summarizeSteps(toolSteps, timelineLabel);
  const runningTool = toolEvents.findLast(tool => tool.outcome === "running");
  const lastTool = toolEvents.at(-1);
  const settledTool = runningTool ? undefined : lastTool;
  const updatesStopped = useSyncExternalStore(subscribeLiveThreadConnection, liveThreadDisconnected, () => false);
  const activeState = health.state === "running" || health.state === "quiet" || health.state === "unknown" || health.state === "recovering";
  const liveUpdatesStopped = updatesStopped && activeState;
  const describe = useRunActivityText();
  // Name the current step concretely (a teammate or app by name at most), never a shell command,
  // path, query or raw tool payload. A runtime status line counts only until a later tool settles.
  const activityIsCurrent = Boolean(scopedActivity) && !thinking &&
    !(Date.parse(liveMessage?.createdAt ?? "") < Date.parse(lastTool?.updatedAt ?? ""));
  const current: RunActivity | undefined = runningTool
    ? toolActivity(runningTool, messages, run.id, true)
    : activityIsCurrent ? describeRunActivity({ label: scopedActivity })
    : toolEvents.length ? undefined
    : describeRunActivity({ label: latestTool || legacyActivity });
  const lastStep = current ?? (lastTool ? toolActivity(lastTool, messages, run.id, false)
    : latestTool ? describeRunActivity({ label: latestTool }) : undefined);
  // A turn's first seconds are its start, not a queue: like the reference app, say the Mico is
  // thinking instead of naming each internal step. A start that takes longer shows its real state.
  const startingGrace = (health.state === "queued" || health.state === "starting") &&
    !(Date.parse(run.wakeAt ?? "") > serverNow) && health.elapsedMs < START_GRACE_MS;
  const working = health.state === "running" || health.state === "unknown";
  // A turn that waits for its Mico's away PC continues when the PC is back (specs/pc-away-work);
  // the composer's Stop ends it.
  const pcWait = run.status === "queued" ? run.waitingForPc : undefined;
  const pcName = pcWait?.name;
  const pcWaitLabel = pcWait
    ? pcName ? t`Waiting for ${pcName}; continues when it is back` : t`Waiting for its PC; continues when it is back`
    : null;
  const lastStepText = lastStep ? describe(lastStep) : "";
  const primaryLabel = pcWaitLabel ?? (startingGrace ? t`Thinking it through…` : liveUpdatesStopped
    ? t`Live updates stopped. The task was not cancelled.`
    : backgroundWait && (working || health.state === "quiet") ? t`Waiting for background work…`
    : retrying && (working || health.state === "quiet") ? t`Retrying the model request…`
    : health.state === "quiet" ? (current ? describe(current) : lastStepText ? t`Last step: ${lastStepText}` : t`Waiting for an activity update…`)
    : working && thinking ? t`Thinking it through…`
    : working && current ? describe(current)
    : working && settledTool?.outcome === "paused" ? t`A tool is waiting for input`
    : labels[health.state]);
  // When nothing new arrived for a while, say when the Mico last did something.
  const lastActivity = latestActivityAt(health.lastOutputAt, toolEvents);
  const quietFor = Number.isFinite(lastActivity) ? Math.max(0, serverNow - lastActivity) : 0;
  const lastActivityAge = (working || health.state === "quiet") && !startingGrace && !liveUpdatesStopped &&
    !backgroundWait && quietFor >= LAST_ACTIVITY_HINT_MS ? duration(quietFor) : null;
  const lastActivityHint = lastActivityAge
    ? <span aria-live="off" data-testid="run-last-activity" className="shrink-0 text-xs tabular-nums text-muted-foreground">· {t`last activity ${lastActivityAge} ago`}</span>
    : null;
  const natural = useResponseStyle() === "natural";
  const milestone = natural && activeState ? latestTurnNote(messages, run.id) : undefined;
  // While the Mico works, its line moves as in the reference app; waits and problems stay still.
  const animated = !pcWait && !liveUpdatesStopped && (startingGrace || working);
  // Plain thinking (no reported step) moves through short phrases while the turn thinks.
  const plainThinking = animated && primaryLabel === t`Thinking it through…`;
  const thinkingLabel = useThinkingLabel(run.id, plainThinking);
  const shownLabel = plainThinking ? thinkingLabel.text : primaryLabel;
  const status = liveUpdatesStopped
    ? <span role="alert" className="break-words text-destructive">{primaryLabel}</span>
    : <span role="status" className="break-words text-muted-foreground">{animated ? <ActivityShine text={shownLabel} spoken={primaryLabel} /> : primaryLabel}</span>;
  const backgroundElapsed = backgroundWait && Number.isFinite(backgroundSince) ? Math.max(0, serverNow - backgroundSince) : null;
  const pcWaitSince = pcWait ? Date.parse(pcWait.since) : NaN;
  // A wait (for background work or the PC) shows its time beside the status, not in the details.
  const inlineElapsed = backgroundElapsed !== null || Number.isFinite(pcWaitSince);
  const elapsed = Number.isFinite(pcWaitSince)
    ? <span aria-live="off" aria-label={t`Waiting`} className="shrink-0 text-xs tabular-nums">{duration(Math.max(0, serverNow - pcWaitSince))}</span>
    : backgroundElapsed !== null
    ? <span aria-live="off" className="shrink-0 text-xs tabular-nums" data-testid="background-wait-elapsed">{duration(backgroundElapsed)}</span>
    : health.elapsedMs >= 5000 && !startingGrace ? <span aria-live="off" aria-label={run.startedAt ? t`Elapsed` : t`Waiting`} className="shrink-0 text-xs tabular-nums">{duration(health.elapsedMs)}</span> : null;
  const hasDetails = Boolean(visibleSteps.length || showActivity || turnActivity);
  const hasExecutionDetails = Boolean(run.modelId || run.modelProvider || (cost?.runId === run.id));
  const legacyCommands = toolEvents.length ? [] : [...new Set([
    ...toolSteps.map(step => step.label),
    ...(showActivity ? [latestActivity] : []),
  ].filter(label => commandLabel.test(label)))].slice(-8);
  const hasTechnicalDetails = hasExecutionDetails || legacyCommands.length > 0 ||
    toolEvents.some(tool => tool.command || tool.detail || tool.output || tool.error || tool.cwd);
  const details = (
    <div className="mt-1 min-w-0 max-w-prose space-y-2 text-xs">
      {elapsed && !inlineElapsed && (!isMobile || expanded)
        ? <div className="text-muted-foreground">{elapsed}</div> : null}
      {turnActivity}
      {visibleSteps.length ? <ol aria-label={t`Task activity`} className="space-y-1.5 border-s border-border py-1 ps-3">
        {visibleSteps.map((step, index) => <li key={`${index}:${step.label}`} className="min-w-0" aria-current={index === visibleSteps.length - 1 ? "step" : undefined}>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span aria-hidden="true" className="text-muted-foreground">·</span>
            <span className={`min-w-0 break-words ${index === visibleSteps.length - 1 ? "text-foreground" : "text-muted-foreground"}`}>{step.label}</span>
            {step.count > 1 ? <span className="text-muted-foreground tabular-nums">×{step.count}</span> : null}
            {step.elapsedMs != null && step.elapsedMs >= 1000 ? <span className="text-muted-foreground tabular-nums">{duration(step.elapsedMs)}</span> : null}
            {step.outcome === "error" ? <span className="text-destructive">{t`Reported an error`}</span> : null}
            {step.outcome === "paused" ? <span className="text-muted-foreground">{t`Waiting for input`}</span> : null}
          </div>
        </li>)}
      </ol> : showActivity ? <p className="break-words">{timelineLabel(latestActivity)}</p> : null}
      {hasTechnicalDetails ? <TechnicalActivity run={run} cost={cost} tools={toolEvents} legacyCommands={legacyCommands} /> : null}
    </div>
  );
  const computerAction = health.state === "blocked" && onOpenComputer ? (
    <Button variant="ghost" size="sm" onClick={onOpenComputer}>{t`View computer`}</Button>
  ) : null;
  if (isMobile && !expanded) {
    return <div className="min-w-0 px-1 py-1" data-testid="run-activity-status">
      {hasDetails ? <Sheet key={run.id}>
        <SheetTrigger className="flex min-h-12 w-full min-w-0 items-center gap-2 rounded-md px-1 text-start text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" aria-label={t`Show task activity`}>
          <ThinkingAvatar members={bots} size={28} active={animated} />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2">{status}{inlineElapsed ? <> {elapsed}</> : null}{lastActivityHint ? <> {lastActivityHint}</> : null}</span>
            <MilestoneNote note={milestone} />
          </span>
          <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-muted-foreground rtl:rotate-180" />
        </SheetTrigger>
        <SheetContent side="bottom" showCloseButton={false} className="max-h-[80dvh] gap-2 overflow-y-auto overscroll-contain rounded-t-2xl px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] motion-reduce:transition-none">
          <div className="flex min-h-12 items-center justify-between gap-2">
            <SheetTitle>{t`Task activity`}</SheetTitle>
            <SheetClose render={<Button variant="ghost" size="icon" className="size-12" aria-label={t`Close`} />}><X /></SheetClose>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm">{shownLabel}{elapsed}{lastActivityHint}</div>
          {details}
        </SheetContent>
      </Sheet> : <div className="flex min-h-12 items-center gap-2 px-1 text-sm">
        <ThinkingAvatar members={bots} size={28} active={animated} />
        <span className="min-w-0 flex-1">{status}{lastActivityHint ? <> {lastActivityHint}</> : null}<MilestoneNote note={milestone} /></span>
      </div>}
      {computerAction}
    </div>;
  }
  const detailsOpen = disclosure?.runId === run.id && disclosure.expanded === expanded ? disclosure.open : expanded;
  return (
    <div className="flex min-w-0 items-start gap-2.5 px-1 py-2" data-testid="run-activity-status">
      <ThinkingAvatar members={bots} size={24} active={animated} />
      <div className="min-w-0 max-w-full space-y-1 text-xs text-muted-foreground">
        {hasDetails ? <details key={run.id} open={detailsOpen} className="group/activity" onToggle={(event) => {
          const open = event.currentTarget.open;
          setDisclosure(previous => previous?.runId === run.id && previous.expanded === expanded && previous.open === open ? previous : { runId: run.id, expanded, open });
        }}>
          <summary className="flex w-fit max-w-full cursor-pointer list-none items-baseline gap-2 rounded-sm py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden" aria-label={t`Show task activity`}>
            {status}
            {inlineElapsed ? elapsed : null}
            {lastActivityHint}
            <ChevronDown aria-hidden="true" size={14} className="shrink-0 self-center transition-transform group-open/activity:rotate-180 motion-reduce:transition-none" />
          </summary>
          {details}
        </details> : <div className="flex items-baseline gap-2 py-1">{status}{inlineElapsed ? elapsed : null}{lastActivityHint}</div>}
        {/* The open disclosure already lists every note; folded, the latest milestone stays visible. */}
        {hasDetails && detailsOpen ? null : <MilestoneNote note={milestone} />}
        {health.state === "blocked" ? <p className="text-xs">{t`No model has started. Configure a virtual computer to continue.`}</p> : null}
        {computerAction}
      </div>
    </div>
  );
}
