import { LookEventSource, ProactiveRecentEvent } from "@mycellios/contracts";
import { z } from "zod";

export const PROACTIVE_EVENT_INTERVAL_MS = 5 * 60_000;
export const PROACTIVE_EVENT_HISTORY_LIMIT = 20;
export const PROACTIVE_EVENT_SEEN_LIMIT = 200;
export const PROACTIVE_EVENT_RESULT_LIMIT = 20;

const Snapshot = z.object({
  account: z.string().length(64),
  checkedAt: z.string().datetime(),
  baselineAt: z.string().datetime().optional(),
  seen: z.array(z.string().length(64)).max(PROACTIVE_EVENT_SEEN_LIMIT),
  pending: z.array(z.string().length(64)).max(40).optional(),
  grant: z.string().length(64).optional(),
  pendingFrom: z.string().datetime().optional(),
  pendingSince: z.string().datetime().optional(),
});

const State = z.object({
  version: z.literal(1),
  snapshots: z.object({
    gmail: Snapshot.optional(),
    calendar: Snapshot.optional(),
    jmail: Snapshot.optional(),
    jchat: Snapshot.optional(),
  }),
  recentEvents: z.array(ProactiveRecentEvent).max(PROACTIVE_EVENT_HISTORY_LIMIT),
  review: z
    .object({
      runId: z.string(),
      since: z.string().datetime().optional(),
      keys: z.array(z.string().length(64)).max(160),
      sources: z.array(LookEventSource).max(4),
    })
    .optional(),
});

export type ProactiveEventSnapshot = z.infer<typeof Snapshot>;
export type ProactiveEventState = z.infer<typeof State>;

export function parseProactiveEventState(value: unknown): ProactiveEventState {
  const parsed = State.safeParse(value);
  return parsed.success ? parsed.data : { version: 1, snapshots: {}, recentEvents: [] };
}
