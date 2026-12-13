import { displayName } from "./display-name.js";
/** Remind once a queued run or a human wait has been sitting this long.
 *  Long enough that a short queue or stepping away stays quiet; short enough
 *  that a forgotten takeover is not silent until the next day. */
export const STUCK_WORK_NOTIFY_AFTER_MS = 4 * 60 * 60 * 1000;

/** Cancel once that same work has been sitting this long.
 *  Matches how long a takeover holds the screen, and leaves the hours after
 *  the reminder for someone to answer before the thread is freed. An ordinary
 *  question is the exception: it holds no queue, screen or effect, so it stays
 *  answerable and a late answer still continues its run. */
export const STUCK_WORK_EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * How long unattended work of a This PC Mico waits for its away PC (specs/pc-away-work). A
 * waiting run is neither reminded nor cancelled as stuck; after this long it is skipped.
 */
export const PC_AWAY_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

/** Status line left when work stopped waiting for its PC. */
export const PC_AWAY_EXPIRED_MESSAGE = "Skipped. This waited 7 days for its PC, which did not come back.";

/** Error of a routine run skipped because its PC was away and the routine skips those times. */
export const PC_AWAY_SKIPPED_MESSAGE = "Skipped. This Mico's PC was away at its time.";

/**
 * Error of a routine run skipped because the model's usage limit stopped it before it produced
 * anything, and the routine skips those times (whenLimitReached skip, specs/pc-away-work).
 */
export const USAGE_LIMIT_SKIPPED_MESSAGE = "Skipped. The model's usage limit was reached at its time.";

/** Marker on a thread.meta event so a reminder is sent once per waiting episode. */
export const STUCK_WORK_NOTICE = "stuck";

export const STUCK_WORK_STATUSES = ["queued", "waiting_input", "waiting_takeover"] as const;
export type StuckWorkStatus = (typeof STUCK_WORK_STATUSES)[number];

export type StuckWorkAction = "notify" | "expire" | "none";

export function isStuckWorkStatus(status: string): status is StuckWorkStatus {
  return (STUCK_WORK_STATUSES as readonly string[]).includes(status);
}

export function stuckWorkAgeMs(updatedAt: Date | string, now: Date): number {
  const at = updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(updatedAt);
  if (!Number.isFinite(at)) return 0;
  return now.getTime() - at;
}

/**
 * `alreadyNotified` is for this episode (the run's current updatedAt), not an older one.
 * `expires: false` is work that only waits for an answer: it is reminded, never cancelled.
 */
export function stuckWorkAction(input: {
  ageMs: number;
  alreadyNotified: boolean;
  expires?: boolean;
}): StuckWorkAction {
  if (input.expires !== false && input.ageMs >= STUCK_WORK_EXPIRE_AFTER_MS) return "expire";
  if (input.ageMs >= STUCK_WORK_NOTIFY_AFTER_MS && !input.alreadyNotified) return "notify";
  return "none";
}

/** True once a queued or human-waiting run is old enough to call out in the activity list. */
export function isAgedStuckWork(
  status: string,
  updatedAt: Date | string,
  now = Date.now(),
): boolean {
  if (!isStuckWorkStatus(status)) return false;
  return stuckWorkAgeMs(updatedAt, new Date(now)) >= STUCK_WORK_NOTIFY_AFTER_MS;
}

export function stuckWorkExpiredNonce(runId: string): string {
  return `stuck-expired:${runId}`;
}

/** Status line left in the thread when the wait is cancelled. */
export function stuckWorkStatusMessage(status: StuckWorkStatus): string {
  switch (status) {
    case "queued":
      return "Stopped. This stayed queued without starting.";
    case "waiting_input":
      return "Stopped. This was still waiting for an answer.";
    case "waiting_takeover":
      return "Stopped. This was still waiting for you on the screen.";
  }
}

/** Every line a stuck or expired wait leaves, including work that stopped waiting for its PC. */
export function stuckWorkStatusMessages(): readonly string[] {
  return [
    ...STUCK_WORK_STATUSES.map((status) => stuckWorkStatusMessage(status)),
    PC_AWAY_EXPIRED_MESSAGE,
    PC_AWAY_SKIPPED_MESSAGE,
  ];
}

export type StuckAttentionKind = "help" | "takeover" | "failure";

export function stuckWorkReminder(
  status: StuckWorkStatus,
  botName: string,
): { kind: StuckAttentionKind; title: string; body: string } {
  const name = botLabel(botName);
  switch (status) {
    case "queued":
      return {
        kind: "help",
        title: `${name} is still queued`,
        body: "It has been waiting to start.",
      };
    case "waiting_input":
      return {
        kind: "help",
        title: `${name} still needs an answer`,
        body: "This has been waiting on you.",
      };
    case "waiting_takeover":
      return {
        kind: "takeover",
        title: `${name} still needs you`,
        body: "The screen has been waiting.",
      };
  }
}

export function stuckWorkStoppedNotification(
  status: StuckWorkStatus,
  botName: string,
): { kind: "failure"; title: string; body: string } {
  return {
    kind: "failure",
    title: `${botLabel(botName)} stopped`,
    body: stuckWorkStatusMessage(status),
  };
}

function botLabel(name: string): string {
  return displayName(name, "Bot");
}
