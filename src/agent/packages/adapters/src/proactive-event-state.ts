import {
  PROACTIVE_EVENT_SOURCE_LIMIT,
  PROACTIVE_EVENT_ACCOUNT_LIMIT,
  LookEventSource,
  type ProactiveEventSource,
  JarvisSource,
  ProactiveRecentEvent,
} from "@mycellios/contracts";
import { z } from "zod";

export const PROACTIVE_EVENT_INTERVAL_MS = 5 * 60_000;
export const PROACTIVE_EVENT_HISTORY_LIMIT = 20;
export const PROACTIVE_EVENT_SEEN_LIMIT = 200;
export const PROACTIVE_EVENT_RESULT_LIMIT = 20;
export const JARVIS_EVENT_LOOKBACK_MS = 24 * 60 * 60_000;

// Keep the scheduler's batches aligned with the model's bounded review.
export const PROACTIVE_REVIEW_LIMIT = 10;
export function reviewItemsPerSource(sourceCount: number) {
  return Math.floor(PROACTIVE_REVIEW_LIMIT / Math.max(1, sourceCount));
}

const Snapshot = z.object({
  account: z.string().length(64),
  checkedAt: z.string().datetime(),
  baselineAt: z.string().datetime().optional(),
  seen: z.array(z.string().length(64)).max(PROACTIVE_EVENT_SEEN_LIMIT),
  pending: z.array(z.string().length(64)).max(40).optional(),
  grant: z.union([z.string().length(64), z.string().length(128)]).optional(),
  pendingFrom: z.string().datetime().optional(),
  pendingSince: z.string().datetime().optional(),
});

const LOOK_SOURCE_LIMIT = PROACTIVE_EVENT_SOURCE_LIMIT + JarvisSource.options.length;
const State = z.object({
  version: z.literal(1),
  snapshots: z.record(
    z
      .string()
      .regex(/^(gmail|calendar|outlook_mail|outlook_calendar)(:[a-f0-9]{128})?$|^(jmail|jchat)$/),
    Snapshot,
  ),
  legacyPins: z
    .record(
      z.string().regex(/^(gmail|calendar|outlook_mail|outlook_calendar)$/),
      z.string().length(64),
    )
    .optional(),
  recentEvents: z.array(ProactiveRecentEvent).max(PROACTIVE_EVENT_HISTORY_LIMIT),
  review: z
    .object({
      runId: z.string(),
      since: z.string().datetime().optional(),
      keys: z.array(z.string().length(64)).max(40 * LOOK_SOURCE_LIMIT),
      targets: z
        .array(
          z.object({
            source: LookEventSource,
            accountId: z
              .string()
              .regex(/^[a-f0-9]{128}$/)
              .optional(),
            keys: z.array(z.string().length(64)).max(40),
          }),
        )
        .max(PROACTIVE_EVENT_ACCOUNT_LIMIT + LOOK_SOURCE_LIMIT)
        .optional(),
      sources: z.array(LookEventSource).max(LOOK_SOURCE_LIMIT),
    })
    .optional(),
});

export type ProactiveEventSnapshot = z.infer<typeof Snapshot>;
export type ProactiveEventState = z.infer<typeof State>;

export function parseProactiveEventState(value: unknown): ProactiveEventState {
  const parsed = State.safeParse(value);
  return parsed.success ? parsed.data : { version: 1, snapshots: {}, recentEvents: [] };
}

/** Reset the activity window without transferring a source-only consent to a different mailbox. */
export function resetProactiveBaselines(
  state: ProactiveEventState,
  legacy: ProactiveEventSource[],
) {
  const pins = Object.fromEntries(
    legacy.flatMap((source) => {
      const account = state.snapshots[source]?.account ?? state.legacyPins?.[source];
      return account ? [[source, account]] : [];
    }),
  );
  return {
    version: 1 as const,
    snapshots: {},
    recentEvents: state.recentEvents,
    ...(Object.keys(pins).length ? { legacyPins: pins } : {}),
  };
}
