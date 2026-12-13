/**
 * Wake for routines (specs/pc-away-work/spec.md §7): while the owner allows it, one operating
 * system wake timer stays set a couple of minutes before the next routine of the Micos homed on
 * this PC, and a PC that woke for one stays awake long enough to run it.
 */
export const ROUTINE_WAKE_LEAD_MS = 2 * 60_000;
/** After a wake for a routine, the system stays awake this long (the unattended idle limit is ~2 min). */
export const ROUTINE_WAKE_HOLD_MS = 10 * 60_000;
/** A wake counts as ours when the PC resumes this close to the time that was set. */
const RESUME_MATCH_MS = 5 * 60_000;

/** The operating system's wake timer: one time at most, replaced by each set. */
export interface WakeTimer {
  /** False when the system refused the time. */
  set(at: number): boolean;
  cancel(): void;
  close(): void;
}

/** When to wake: before the earliest routine time that is still far enough ahead, or none. */
export function routineWakeTime(routines: readonly (readonly number[])[], now: number, lead = ROUTINE_WAKE_LEAD_MS): number | undefined {
  let earliest: number | undefined;
  for (const times of routines)
    for (const time of times)
      if (time - lead > now && (earliest === undefined || time < earliest)) earliest = time;
  return earliest === undefined ? undefined : earliest - lead;
}

export class RoutineWake {
  private armed?: number;
  private woken?: number;
  private release?: () => void;
  private holdTimer?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly ports: {
      timer: WakeTimer | undefined;
      enabled: () => boolean;
      routines: () => number[][];
      /** Keeps the system from suspending; returns its release. */
      holdAwake: () => () => void;
      now?: () => number;
      /** The wake time changed (set, moved or cleared). */
      changed?: (at: number | undefined) => void;
    },
  ) {}
  private now() { return (this.ports.now ?? Date.now)(); }
  /** The wake time set now, if any. */
  next() { return this.armed; }
  /** The system refused a time after accepting it (macOS sets it asynchronously): none is set now. */
  forget() {
    if (this.armed === undefined) return;
    this.armed = undefined;
    this.ports.changed?.(undefined);
  }
  /** Sets, moves or clears the timer to match the routines and the owner's choice. */
  sync() {
    const timer = this.ports.timer;
    const at = timer && this.ports.enabled() ? routineWakeTime(this.ports.routines(), this.now()) : undefined;
    if (at === this.armed) return;
    if (at === undefined) timer?.cancel();
    else if (!timer!.set(at)) {
      timer!.cancel();
      if (this.armed !== undefined) { this.armed = undefined; this.ports.changed?.(undefined); }
      return;
    }
    // Remember the last time set: the PC may resume just after it, when the timer is already spent.
    if (this.armed !== undefined) this.woken = this.armed;
    this.armed = at;
    this.ports.changed?.(at);
  }
  /** The PC resumed: when it woke for a routine, it stays awake for a while; then the next one is set. */
  resumed() {
    const now = this.now();
    const target = [this.armed, this.woken].find(at => at !== undefined && Math.abs(now - at) <= RESUME_MATCH_MS);
    if (target !== undefined && this.ports.enabled()) {
      clearTimeout(this.holdTimer);
      this.release ??= this.ports.holdAwake();
      this.holdTimer = setTimeout(() => this.letSleep(), ROUTINE_WAKE_HOLD_MS);
      this.holdTimer.unref?.();
    }
    this.sync();
  }
  private letSleep() {
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    this.release?.();
    this.release = undefined;
  }
  dispose() {
    this.letSleep();
    if (this.armed !== undefined) this.ports.timer?.cancel();
    this.armed = undefined;
    this.ports.timer?.close();
  }
}
