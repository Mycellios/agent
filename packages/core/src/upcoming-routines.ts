import { nextRoutineRunDateAcross } from "./cron.js";

/** What upcomingRoutineTimes reads from a routine row. */
export interface UpcomingRoutineSchedule {
  crons: string[];
  timezone: string;
  nextRunAt: Date | null;
}

/**
 * When a routine runs from `now` until `until` (specs/pc-away-work/spec.md §7, for the PC that
 * must be awake): its saved next run, then the following ones of its schedules, at most `limit`.
 * A next run already past counts as now, since the scheduler takes it at once. One-shot
 * schedules have only their saved run; a schedule that does not move forward ends the list.
 */
export function upcomingRoutineTimes(
  routine: UpcomingRoutineSchedule,
  now: Date,
  until: Date,
  limit: number,
): Date[] {
  const times: Date[] = [];
  let at = routine.nextRunAt;
  while (at && at <= until && times.length < limit) {
    times.push(at < now ? now : at);
    const from: Date = at < now ? now : at;
    let next: Date | null;
    try {
      next = nextRoutineRunDateAcross(routine.crons, at, from, routine.timezone);
    } catch {
      next = null;
    }
    if (!next || next <= from) break;
    at = next;
  }
  return times;
}

/**
 * The run times of several routines within the window, the routine that runs first leading,
 * sharing one bound: later routines lose their last times first, then are left out.
 */
export function upcomingRoutinesWithin(
  routines: UpcomingRoutineSchedule[],
  now: Date,
  until: Date,
  limit: number,
): Date[][] {
  const lists = routines
    .map((routine) => upcomingRoutineTimes(routine, now, until, limit))
    .filter((times) => times.length > 0)
    .sort((a, b) => a[0]!.getTime() - b[0]!.getTime());
  const kept: Date[][] = [];
  let total = 0;
  for (const times of lists) {
    const room = limit - total;
    if (room <= 0) break;
    const part = times.slice(0, room);
    kept.push(part);
    total += part.length;
  }
  return kept;
}
