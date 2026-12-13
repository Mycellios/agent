import { nextRoutineRunDateAcross } from "@mycellios/core";
import { localDateTime } from "./current-time.js";
import { routineTimerScheduledFor } from "./routine-coalescing.js";

/**
 * A recurring run that starts this long after its most recent scheduled occurrence
 * is late enough that time-of-day assumptions in its prompt ("morning brief") may
 * no longer hold. Ordinary queueing and model latency stay well under it. Lateness
 * is measured from the most recent occurrence due by the start, so frequent
 * routines that simply missed ticks are not flagged and no interval scaling is needed.
 */
export const LATE_ROUTINE_RUN_MS = 15 * 60_000;

/**
 * Tells a recurring timer run that it started materially late (for example after the
 * host was offline at its scheduled time), with both times in the routine's timezone.
 * Returns undefined for on-time runs and for any run that is not a recurring timer tick.
 */
export function lateRoutineRunInstruction(
  run: {
    routineId: string | null;
    clientNonce: string | null;
    /** Scheduled runs folded into this one, and why (see wakeRoutine). */
    missedRuns?: number;
    missedReason?: string | null;
  },
  routine: { crons: string[]; timezone: string },
  now: Date,
): string | undefined {
  if (!run.routineId) return undefined;
  const scheduledFor = routineTimerScheduledFor(run.routineId, run.clientNonce);
  if (!scheduledFor) return undefined;
  if (now.getTime() - scheduledFor.getTime() < LATE_ROUTINE_RUN_MS) return undefined;
  const nextAfter = (from: number) =>
    nextRoutineRunDateAcross(
      routine.crons,
      scheduledFor,
      new Date(from),
      routine.timezone,
    )?.getTime() ?? Number.POSITIVE_INFINITY;
  // Occurrences only move forward, so binary search for the most recent one due by
  // `now`: the earliest instant whose next occurrence is after `now`. The step count
  // grows only with the logarithm of the outage length.
  let latest = scheduledFor.getTime();
  if (nextAfter(latest) <= now.getTime()) {
    let after = now.getTime();
    while (after - latest > 1) {
      const middle = Math.floor((latest + after) / 2);
      if (nextAfter(middle) <= now.getTime()) latest = middle;
      else after = middle;
    }
    latest = after;
  }
  const missed = run.missedRuns ?? 0;
  const pcAway = run.missedReason === "pc_away" && missed > 0;
  const usageLimit = run.missedReason === "usage_limit" && missed > 0;
  const late = now.getTime() - latest >= LATE_ROUTINE_RUN_MS;
  // Times missed while the PC was away or the usage limit lasted are always told, even when the
  // latest one was recent.
  if (!late && !pcAway && !usageLimit) return undefined;
  const zone = localDateTime(now, routine.timezone) ? routine.timezone : undefined;
  const format = (date: Date) =>
    zone
      ? `${localDateTime(date, zone)} (${zone})`
      : `${date.toISOString().replace(/\.\d{3}Z$/, "Z")} (UTC)`;
  return [
    ...(late
      ? [`This scheduled run started late: it was due ${format(new Date(latest))} and started ${format(now)}.`]
      : []),
    ...(missed > 0
      ? [
          `${missed} earlier scheduled ${missed === 1 ? "run" : "runs"} did not happen (${missedReasonText(run.missedReason)}); this run covers them.`,
        ]
      : []),
    pcAway
      ? "Adapt anything that depends on the time of day to the actual time and skip steps that no longer make sense. Open your answer by saying what was missed while the PC was away and what the owner could change, such as keeping the PC on."
      : usageLimit
        ? "Adapt anything that depends on the time of day to the actual time and skip steps that no longer make sense. Open your answer by saying what was missed while the usage limit lasted."
        : "Adapt anything that depends on the time of day to the actual time, skip steps that no longer make sense, and mention the delay when it matters to the user.",
  ].join(" ");
}

function missedReasonText(reason: string | null | undefined) {
  if (reason === "busy") return "an earlier run had not started yet";
  if (reason === "pc_away") return "this Mico's PC was away";
  if (reason === "usage_limit") return "the model's usage limit was reached and this run waited for its reset";
  return "the server was not running at the time";
}
