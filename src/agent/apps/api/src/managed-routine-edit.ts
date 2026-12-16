import {
  MORNING_BRIEF_SOURCE,
  OPEN_LOOPS_SOURCE,
  type managedRoutineSource,
  PENDING_REVIEW_SOURCE,
} from "@mycellios/core";

type ManagedSource = NonNullable<ReturnType<typeof managedRoutineSource>>;

/** The fields of a routine edit this check reads; everything else of the edit is left to the route. */
export type ManagedRoutineEdit = {
  name?: string;
  prompt?: string;
  crons?: string[];
  timezone?: string;
  runAt?: string;
  runIn?: string;
  watch?: unknown;
  isolatedBrowser?: boolean;
  whenPcAway?: string;
  whenLimitReached?: string;
  webhookEnabled?: boolean;
  githubEnabled?: boolean;
  messageProvider?: string | null;
  webhookEventType?: string | null;
  webhookFilters?: unknown[];
  modelProvider?: string | null;
  modelId?: string | null;
  thinkingLevel?: string | null;
};

type Existing = {
  prompt: string;
  crons: string[];
  timezone: string;
  isolatedBrowser: boolean;
  whenPcAway: string | null;
  whenLimitReached: string | null;
  webhookEventType: string | null;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
};

const SCHEDULE_OWNED =
  "This routine is managed by the product: its schedule, trigger and instructions change only in its own settings.";
const OUTSIDE_TRIGGER = "This routine is managed by the product and runs only on its own schedule.";
const BRIEF_FIELDS =
  "The morning brief is set in Settings: here only its name, notifications and on/off change.";
const OPEN_LOOPS_FIELDS =
  "The evening check of open loops is set in Settings: here only its name, notifications and on/off change.";

const changed = <T>(next: T | undefined, current: T) =>
  next !== undefined && JSON.stringify(next) !== JSON.stringify(current);

/**
 * What the generic routine edit may change on a managed routine (look, pending review, morning
 * brief, evening check of open loops): never an outside trigger, its place, a one-shot time, its schedule or time zone, and
 * never a change trigger (watch) other than the pending review's own interval. The look and the
 * brief keep their instructions (their own settings write them); the brief accepts only its name,
 * notifications and on/off (which goes through the brief's own change, under the person's lock);
 * the evening check of open loops likewise keeps its model and run settings, and its on/off stays
 * behind its own setting (a routine switched on while the setting is off still never runs).
 * Values sent unchanged (the editor sends the whole form) are no change. Returns the refusal, or null.
 */
export function managedRoutineEditRefusal(
  source: ManagedSource,
  existing: Existing,
  runIn: string | undefined,
  input: ManagedRoutineEdit,
): string | null {
  if (input.webhookEnabled || input.githubEnabled || input.messageProvider) return OUTSIDE_TRIGGER;
  if (input.runAt !== undefined || (input.runIn !== undefined && input.runIn !== runIn))
    return SCHEDULE_OWNED;
  if (changed(input.crons, existing.crons) || changed(input.timezone, existing.timezone))
    return SCHEDULE_OWNED;
  if (source === PENDING_REVIEW_SOURCE) {
    // Its interval and loudness are the person's to change; its kind never.
    if (input.watch !== undefined && (input.watch as { kind?: unknown } | null)?.kind !== "pending")
      return SCHEDULE_OWNED;
    return null;
  }
  if (input.watch !== undefined && input.watch !== null) return SCHEDULE_OWNED;
  if (input.prompt !== undefined && input.prompt.trim() !== existing.prompt.trim())
    return SCHEDULE_OWNED;
  if (source !== MORNING_BRIEF_SOURCE && source !== OPEN_LOOPS_SOURCE) return null;
  if (
    changed(input.isolatedBrowser, existing.isolatedBrowser) ||
    changed(input.whenPcAway, existing.whenPcAway) ||
    changed(input.whenLimitReached, existing.whenLimitReached) ||
    changed(input.webhookEventType, existing.webhookEventType) ||
    (input.webhookFilters !== undefined && input.webhookFilters.length > 0) ||
    changed(input.modelProvider, existing.modelProvider) ||
    changed(input.modelId, existing.modelId) ||
    changed(input.thinkingLevel, existing.thinkingLevel)
  ) {
    return source === OPEN_LOOPS_SOURCE ? OPEN_LOOPS_FIELDS : BRIEF_FIELDS;
  }
  return null;
}
