import { z } from "zod";

export const NotificationLevelSchema = z.enum(["all", "needs_me", "off"]);
export const NotificationSettingsSchema = z.object({
  level: NotificationLevelSchema.default("all"),
  previews: z.boolean().default(false),
  mutedUntil: z.string().datetime().nullable().default(null),
  bots: z.record(z.string().max(100), NotificationLevelSchema).default({}),
  /** Replies and failures in a Mico's own task conversations (not routine ones) alert too. */
  taskReplies: z.boolean().default(true),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;
export const WebPushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}={0,2}$/),
  }),
});
export type WebPushSubscription = z.infer<typeof WebPushSubscriptionSchema>;

/** Web Push delivery only supports known browser-vendor HTTPS destinations. */
export function normalizedWebPushEndpoint(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const host = url.hostname;
  const vendor =
    host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" ||
    host.endsWith(".push.apple.com") ||
    host.endsWith(".notify.windows.com");
  if (
    !vendor ||
    url.protocol !== "https:" ||
    (url.port && url.port !== "443") ||
    url.username ||
    url.password ||
    url.hash ||
    value.length > 2048
  ) {
    return undefined;
  }
  return url.href;
}

/** An APNs Live Activity token as ActivityKit reports it: lowercase or uppercase hex. */
const LiveActivityTokenValue = z.string().regex(/^[0-9a-fA-F]{16,200}$/);
const LiveActivityId = z.string().min(1).max(160).regex(/^\S+$/);
/**
 * iOS Live Activity registrations (specs/apple-live-activities/spec.md): an `activity` token
 * updates one conversation's running activity; a `start` token (iOS 17.2+) lets the server
 * start one for a turn that began elsewhere.
 */
export const LiveActivityRegistrationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("activity"),
    token: LiveActivityTokenValue,
    botId: LiveActivityId,
    threadId: LiveActivityId,
  }),
  z.object({ kind: z.literal("start"), token: LiveActivityTokenValue }),
]);
export type LiveActivityRegistration = z.infer<typeof LiveActivityRegistrationSchema>;
export const LiveActivityUnregistrationSchema = z.object({
  /** Without a kind, every Live Activity token of this session is removed. */
  kind: z.enum(["activity", "start"]).optional(),
  threadId: LiveActivityId.optional(),
});
export type LiveActivityUnregistration = z.infer<typeof LiveActivityUnregistrationSchema>;

/**
 * What a notice is about. The first four are understood by every installed client; the later
 * ones travel as a detail beside `failure` (see notificationBaseKind), which older clients show.
 */
export const NOTIFICATION_KINDS = [
  "completion",
  "failure",
  "help",
  "takeover",
  /** A message or routine run that ended before its turn could start. */
  "not_started",
  /** A helper inside a turn, or a teammate's delegated turn, ended failed. */
  "helper_failed",
  /** The model provider or the account's Credits stopped the turn at a usage limit. */
  "usage_limit",
  /** The turn needs the person to sign in to its model provider again. */
  "sign_in",
  /**
   * Work has waited for one of the person's PCs that has been away for a day (or never
   * connected); one notice per PC and absence (specs/pc-away-work/spec.md).
   */
  "pc_away",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type NotificationBaseKind = "completion" | "failure" | "help" | "takeover";

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

/** The original kind that older installed workers and apps validate and render. */
export function notificationBaseKind(kind: NotificationKind): NotificationBaseKind {
  return kind === "completion" || kind === "help" || kind === "takeover" ? kind : "failure";
}

/** Durations offered by the pause controls, in minutes; null pauses until turned back on. */
export const NOTIFICATION_PAUSE_MINUTES = [15, 60, 180, 480, 1440, null] as const;
/** Stored pause end for "until turned back on", so older clients still read it as paused. */
export const NOTIFICATIONS_PAUSED_UNTIL_RESUMED = "9999-12-31T23:59:59.999Z";
export const NOTIFICATIONS_PAUSED_UNTIL_RESUMED_MS = Date.parse(NOTIFICATIONS_PAUSED_UNTIL_RESUMED);

export function notificationPauseIsIndefinite(until: string | number | null | undefined): boolean {
  const at = typeof until === "string" ? Date.parse(until) : until;
  return typeof at === "number" && at >= NOTIFICATIONS_PAUSED_UNTIL_RESUMED_MS;
}

/** A saved account pause ends within seven days, or lasts until the person turns it off. */
export function validNotificationPause(until: string | null, now = Date.now()): boolean {
  if (!until) return true;
  const at = Date.parse(until);
  return Number.isFinite(at) && (at <= now + 7 * 86400_000 || at === NOTIFICATIONS_PAUSED_UNTIL_RESUMED_MS);
}

/** A Mico's own task conversation, excluding the one each routine runs in. */
export function isTaskConversation(
  thread: { groupId: string | null; taskBotId: string | null; taskKey: string | null },
  botId: string,
): boolean {
  return !thread.groupId && thread.taskBotId === botId && !thread.taskKey?.startsWith("routine:");
}

export type NotificationScope = {
  /** The notice comes from a Mico's own task conversation that is not a routine's. */
  taskConversation?: boolean;
};

/**
 * Kinds that need action from the person, including Mycellios provider and credit blockers
 * and a PC that work has waited for.
 */
const NEEDS_PERSON = new Set<NotificationKind>(["help", "takeover", "usage_limit", "sign_in", "pc_away"]);

/** A global pause/off remains authoritative over individual Mico overrides. */
export function notificationAllowed(
  settings: NotificationSettings,
  botId: string,
  kind: NotificationKind,
  now = Date.now(),
  scope: NotificationScope = {},
): boolean {
  if (settings.level === "off" || (settings.mutedUntil && Date.parse(settings.mutedUntil) > now))
    return false;
  if (scope.taskConversation && settings.taskReplies === false && !NEEDS_PERSON.has(kind))
    return false;
  const level = settings.bots[botId] ?? settings.level;
  return level === "all" || (level === "needs_me" && NEEDS_PERSON.has(kind));
}
