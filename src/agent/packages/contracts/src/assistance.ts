import { z } from "zod";
import { orderFollowUps, recentAlert } from "./follow-up-priority.js";
import { TimeZoneSchema } from "./domain.js";
import { FollowUpSettings } from "./mico-settings.js";

export const AssistanceKind = z.enum(["conflict", "unblocked", "commitment", "waiting", "goal", "idea"]);
export const Pace = z.enum(["quiet", "normal", "active"]);
const credits = z.number().int().min(0).max(100_000);
const id = z.string().min(1).max(200);
export const AssistanceControls = z
  .object({
    contact: z.boolean(),
    pace: Pace,
    mailboxId: id.nullable(),
    limit: credits.nullable(),
    reserve: credits,
  })
  .strict();
export type AssistanceControls = z.infer<typeof AssistanceControls>;
export const AssistanceEvent = z.object({
  id,
  kind: AssistanceKind,
  at: z.number(),
  action: z.enum(["useful", "dismiss", "later", "stop", "sent", "answered", "declined"]),
});
export type AssistanceEvent = z.infer<typeof AssistanceEvent>;
export const PlanChange = z.object({
  id, version: id, title: z.string(), before: z.string(), after: z.string(), at: z.number(),
  kind: z.enum(["completed", "cancelled", "updated", "handoff"]),
});
export type PlanChange = z.infer<typeof PlanChange>;
export const AssistanceOffer = z.object({
  planChange: PlanChange.optional(),
  sourceBotId: id.optional(),
  pinned: z.boolean().optional(),
  alertAt: z.number().int().positive().optional(),
  id,
  kind: AssistanceKind,
  title: z.string(),
  draft: z.string(),
  generated: z.boolean().optional(),
  due: z.string().nullable(),
  sources: z.array(z.object({ id, quote: z.string(), at: z.string() })),
  notBefore: z.string().nullable(),
  laterUntil: z.number().nullable(),
  useful: z.boolean(),
});
export type AssistanceOffer = z.infer<typeof AssistanceOffer>;
export function followUpList(offers: AssistanceOffer[], now: number, lastAlertAt?: number) {
  let last = recentAlert(lastAlertAt, now) ? lastAlertAt : 0;
  for (const item of offers) if (recentAlert(item.alertAt, now)) last = Math.max(last, item.alertAt);
  const rows = offers.map(item => ({ item }));
  const { first, more, later } = orderFollowUps(rows, now, row => last > 0 && row.item.alertAt === last);
  const unwrap = (row: typeof rows[number]) => row.item;
  return { first: first.map(unwrap), more: more.map(unwrap), later: later.map(unwrap) };
}

export const FollowUpProfile = z.object({
  userId: id, revision: z.number().int().nonnegative(), at: z.number().int().nonnegative(),
  alerts: z.boolean(), startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(1).max(24), zone: TimeZoneSchema,
  settings: FollowUpSettings.optional(),
}).strict().refine(profile => profile.startHour < profile.endHour && (!profile.settings ||
  (profile.startHour === profile.settings.startHour && profile.endHour === profile.settings.endHour)));
export type FollowUpProfile = z.infer<typeof FollowUpProfile>;
export const AssistanceView = z.object({
  profileVersion: z.literal(2).optional(),
  profileUserId: id.optional(),
  canPin: z.boolean().optional(),
  planHistory: z.array(PlanChange).optional(),
  profileAt: z.number().int().nonnegative().optional(),
  profileAlerts: z.boolean().optional(),
  revision: z.number(),
  settings: FollowUpSettings,
  zone: z.string(),
  primaryId: id.nullable(),
  // Absent on hosts that only support follow-ups on the primary Mico.
  includeOtherMicos: z.boolean().optional(),
  canUseActiveAccount: z.boolean().optional(),
  canConnectChat: z.boolean().optional(),
  linkedChat: z.boolean().optional(),
  controls: AssistanceControls,
  available: z.boolean(),
  confirm: z.boolean(),
  notify: z.boolean(),
  /** Absent on clients that still use the primary's contact preference alone. */
  alertsEnabled: z.boolean().optional(),
  bots: z.array(
    z.object({
      id,
      name: z.string(),
      model: z.string(),
      version: id,
      canStartDaily: z.boolean().optional(),
    }),
  ),
  mailboxes: z.array(
    z.object({ id, name: z.string(), version: id, personal: z.boolean().optional() }),
  ),
  githubAccounts: z
    .array(z.object({ id, name: z.string(), version: id, personal: z.boolean().optional() }))
    .optional(),
  githubId: id.nullable().optional(),
  githubAvailable: z.boolean().optional(),
  watches: z
    .array(
      z.object({
        id,
        next: z.number(),
        until: z.number(),
        stopped: z.boolean(),
        error: z.boolean().optional(),
        closed: z.boolean().optional(),
      }),
    )
    .optional(),
  inbox: z.boolean().optional(),
  signalEnabled: z.boolean().optional(),
  signalKey: z.string().optional(),
  drafts: z.boolean().optional(),
  noticeId: id.optional(),
  lastAlertAt: z.number().int().positive().optional(),
  canCheck: z.boolean().optional(),
  mailStatus: z.enum(["off", "pending", "checked", "unavailable"]),
  checkedAt: z.number().nullable(),
  spent: z.number(),
  held: z.number(),
  budget: z.number(),
  used: z.number(),
  offers: z.array(AssistanceOffer),
  history: z.array(AssistanceEvent),
});
export type AssistanceView = z.infer<typeof AssistanceView>;
export const AssistanceChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("connectChat"), botId: id, version: id }).strict(),
  z.object({ kind: z.literal("restore"), id, version: id }).strict(),
  z.object({ kind: z.literal("pin"), id, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("syncProfile"), userId: id, at: z.number().int().positive(), startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24), zone: TimeZoneSchema, alerts: z.boolean(), settings: FollowUpSettings.optional() }).strict(),
  z.object({ kind: z.literal("alerts"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("otherMicos"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("activeAccount"), id, version: id }).strict(),
  z
    .object({
      kind: z.literal("topics"),
      settings: FollowUpSettings,
      zone: TimeZoneSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("select"),
      botId: id.nullable(),
      version: id.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("controls"),
      controls: AssistanceControls,
      mailboxVersion: id.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("rate"),
      id,
      action: z.enum(["useful", "later", "dismiss", "stop"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("github"),
      id: id.nullable(),
      version: id.nullable(),
      account: z
        .string()
        .regex(/^ca_[\w-]{1,120}$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("personalMail"),
      id,
      version: id,
      account: z.string().regex(/^ca_[\w-]{1,120}$/),
    })
    .strict(),
  z.object({ kind: z.literal("watch"), id, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("signal"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("inbox"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("drafts"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("check") }).strict(),
  z.object({ kind: z.literal("reset") }).strict(),
]);
export const AssistanceUpdate = z
  .object({
    revision: z.number().int().nonnegative(),
    change: AssistanceChange,
  })
  .strict();
export type AssistanceUpdate = z.infer<typeof AssistanceUpdate>;
