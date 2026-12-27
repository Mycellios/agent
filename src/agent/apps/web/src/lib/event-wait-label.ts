import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { OpenWait, RosterEventWait } from "@mycellios/contracts";
import { useEffect, useState } from "react";

type Moment = { day: "past" } | { day: "today" | "tomorrow"; time: string } | { day: "later"; date: string };

export function waitDate(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  return date.toLocaleString(i18n.locale || "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

/** A resume time as the person reads it: today, tomorrow, a date, or already due. */
function moment(iso: string, now: number): Moment {
  const date = new Date(iso);
  if (date.getTime() <= now) return { day: "past" };
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const time = date.toLocaleTimeString(i18n.locale || "en", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return { day: "today", time };
  if (date.toDateString() === tomorrow.toDateString()) return { day: "tomorrow", time };
  return { day: "later", date: waitDate(iso, now) };
}

/** The conversation row's one line while the wait is open: who continues, and when. */
function openWaitText(wait: OpenWait, name: string, now: number): string {
  if (wait.status === "paused") return t`Paused · ${name} won’t continue for now`;
  if (wait.status === "woke") return t`${name} will continue after what it’s doing`;
  if (wait.status === "continuing") return t`${name} is resuming the request`;
  if (wait.resumeAt) {
    const at = moment(wait.resumeAt, now);
    if (at.day === "past") return t`${name} will continue shortly`;
    if (at.day === "later") { const date = at.date; return t`${name} will continue on ${date}`; }
    const time = at.time;
    return at.day === "today" ? t`${name} will continue today at ${time}` : t`${name} will continue tomorrow at ${time}`;
  }
  if (wait.workflowExecutionId) return t`${name} will continue when a workflow finishes`;
  if (!wait.routineId) return t`${name} will continue when a run finishes`;
  const routine = wait.routineName;
  return routine ? t`${name} will continue after the next run of “${routine}”` : t`${name} will continue after the next run of a routine`;
}

export function conversationWaitLabel(wait: OpenWait, name: string, now = Date.now()): string {
  // A wait that woke before it closed did its work; the others were cancelled.
  if (wait.status === "closed") return wait.outcome ? t`Wait over` : t`Wait cancelled`;
  const label = openWaitText(wait, name, now);
  if (wait.outcome === "failed") return t`What it waited for failed · ${label}`;
  if (wait.outcome === "expired") return t`Time limit reached · ${label}`;
  return label;
}

/** The quiet line under a Mico's name while a request of it is parked. */
export function rosterWaitLabel(wait: RosterEventWait | undefined, now = Date.now()): string | null {
  if (!wait) return null;
  if (wait.resumeAt) {
    const at = moment(wait.resumeAt, now);
    if (at.day === "past") return t`Continues shortly`;
    if (at.day === "later") { const date = at.date; return t`Continues ${date}`; }
    const time = at.time;
    return at.day === "today" ? t`Continues today, ${time}` : t`Continues tomorrow, ${time}`;
  }
  const count = wait.count;
  if (count > 1) return t`Waiting for ${count} things`;
  const routine = wait.routineName;
  if (routine) return t`Waiting for “${routine}”`;
  if (wait.kind === "workflow") return t`Waiting for a workflow`;
  return wait.kind === "routine" ? t`Waiting for a routine` : t`Waiting for a run`;
}

/** The current time, refreshed every minute so "today" and "shortly" stay true on an idle screen. */
export function useMinuteClock(active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
