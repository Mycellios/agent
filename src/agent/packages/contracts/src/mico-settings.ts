import { z } from "zod";
import { SkillLearningMode } from "./learned-skills.js";

export const MicoBehaviorKey = z.enum(["localScripts", "agentNewChat", "showPlan", "autoContinue"]);
export type MicoBehaviorKey = z.infer<typeof MicoBehaviorKey>;
/** Backup switches, kept apart from the behavior toggles because they have their own screen. */
export const MicoBackupKey = z.enum(["automaticBackup", "paidBackup"]);
export type MicoBackupKey = z.infer<typeof MicoBackupKey>;
/** How often a Mico looks at what it can read (specs/proactive-micos, phase 2). */
export const ProactiveFrequency = z.enum(["hourly", "every_4h", "twice_daily", "daily"]);
export type ProactiveFrequency = z.infer<typeof ProactiveFrequency>;
export const PROACTIVE_FOCUS_MAX_LENGTH = 200;
export const ProactiveEventSource = z.enum(["gmail", "calendar"]);
export type ProactiveEventSource = z.infer<typeof ProactiveEventSource>;
export const JarvisSource = z.enum(["jmail", "jchat"]);
export type JarvisSource = z.infer<typeof JarvisSource>;
export const LookEventSource = z.union([ProactiveEventSource, JarvisSource]);
export type LookEventSource = z.infer<typeof LookEventSource>;
const JarvisSources = z.array(JarvisSource).max(2).refine(sources => new Set(sources).size === sources.length);
const ProactiveEventSources = z.array(ProactiveEventSource).max(2)
  .refine((sources) => new Set(sources).size === sources.length, "Duplicate event source");
export const PROACTIVE_EVENT_FILTER_MAX_LENGTH = 200;
const ProactiveEventFilter = z.string().max(PROACTIVE_EVENT_FILTER_MAX_LENGTH);
export const ProactiveRecentEvent = z.object({
  at: z.string().datetime(),
  source: LookEventSource,
  outcome: z.enum(["baseline", "changed", "unchanged", "unavailable", "filtered"]),
});
export type ProactiveRecentEvent = z.infer<typeof ProactiveRecentEvent>;

/** Why a look stopped by itself; only the person turns it back on. */
export const ProactivePausedReason = z.enum(["inactive", "unanswered"]);
export type ProactivePausedReason = z.infer<typeof ProactivePausedReason>;
/**
 * The Mico's proactive look. Written only by the server: the owner's switch, the frequency and the
 * optional focus; `since` is when the person last turned it on (earlier looks never count), and
 * `creatingAt` is a short-lived claim while its routine is being made.
 */
export const ProactiveSetting = z.object({
  enabled: z.boolean(),
  every: ProactiveFrequency,
  focus: z.string().max(PROACTIVE_FOCUS_MAX_LENGTH).optional(),
  eventSources: ProactiveEventSources.optional(),
  jarvisSources: JarvisSources.optional(),
  eventFilter: ProactiveEventFilter.optional(),
  pausedReason: ProactivePausedReason.optional(),
  since: z.string().optional(),
  jarvisGrant: z.object({ serverId: z.string().min(1), revision: z.number().int(), hash: z.string().length(64) }).optional(),
  creatingAt: z.string().optional(),
}).strict();
export type ProactiveSetting = z.infer<typeof ProactiveSetting>;
/** Local hours the morning brief may be set to (specs/proactive-micos, phase 3). */
export const MORNING_BRIEF_HOUR_MIN = 6;
export const MORNING_BRIEF_HOUR_MAX = 11;
export const MORNING_BRIEF_DEFAULT_HOUR = 8;
/** Monday to Friday (the default), or every day. */
export const MorningBriefDays = z.enum(["weekdays", "every_day"]);
export type MorningBriefDays = z.infer<typeof MorningBriefDays>;
const BriefFingerprint = z.string().regex(/^[0-9a-f]{16}$/);
/**
 * The person's morning brief, stored on the Mico that sends it. Written only by the server: the
 * owner's switch, local hour and days; `since` is when the person last turned it on. The last
 * ATTEMPT (a brief admitted to run): `lastAt` its instant (the day is always judged from instants in
 * the zone in force; `lastDate` is kept for reading only), `attemptRunId` its run and
 * `attemptFingerprint` the list it was given (whether the person asked for it is on the run's own
 * nonce). The last DELIVERY (an attempt whose run completed with a message): `deliveredRunId`,
 * `deliveredFingerprint` and `deliveredAt`, promoted from the attempt only after its run completed.
 * `creatingAt` and `attemptManual` (earlier releases) and `lastFingerprint` (the earlier single field)
 * are read as nothing and dropped on the next write.
 */
export const MorningBriefSetting = z.object({
  enabled: z.boolean(),
  hour: z.number().int().min(MORNING_BRIEF_HOUR_MIN).max(MORNING_BRIEF_HOUR_MAX),
  days: MorningBriefDays,
  since: z.string().optional(),
  creatingAt: z.string().optional(),
  lastDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lastAt: z.string().optional(),
  attemptRunId: z.string().min(1).max(200).optional(),
  attemptFingerprint: BriefFingerprint.optional(),
  attemptManual: z.boolean().optional(),
  deliveredRunId: z.string().min(1).max(200).optional(),
  deliveredFingerprint: BriefFingerprint.optional(),
  deliveredAt: z.string().optional(),
  lastFingerprint: BriefFingerprint.optional(),
}).strict();
export type MorningBriefSetting = z.infer<typeof MorningBriefSetting>;
/** Local hours the evening check of open loops may be set to (specs/proactive-micos, phase 5). */
export const OPEN_LOOPS_HOUR_MIN = 16;
export const OPEN_LOOPS_HOUR_MAX = 21;
export const OPEN_LOOPS_DEFAULT_HOUR = 19;
/**
 * A Mico's evening check of open loops: once a local day it reads back what it asked the person or
 * left started in their private chats and they did not pick up. Written only by the server: the
 * owner's switch and local hour; `since` is when the person last turned it on; `lastAt` and
 * `attemptRunId` are the last scheduled check admitted for this Mico (a Run now never writes them,
 * so it never spends the day). Kept on this Mico, so the slot is the Mico's own: deleting another
 * Mico never frees or spends it.
 */
export const OpenLoopsSetting = z.object({
  enabled: z.boolean(),
  hour: z.number().int().min(OPEN_LOOPS_HOUR_MIN).max(OPEN_LOOPS_HOUR_MAX),
  since: z.string().optional(),
  lastAt: z.string().optional(),
  attemptRunId: z.string().min(1).max(200).optional(),
}).strict();
export type OpenLoopsSetting = z.infer<typeof OpenLoopsSetting>;
export const MicoOverrides = z.object({
  localScripts: z.boolean().optional(),
  agentNewChat: z.boolean().optional(),
  showPlan: z.boolean().optional(),
  autoContinue: z.boolean().optional(),
  automaticBackup: z.boolean().optional(),
  paidBackup: z.boolean().optional(),
  /**
   * Written only by the server: the owner's daily pending review routine was made (or is being
   * made), so deleting it stays final. Kept here, not in the chat history a person can clear.
   */
  pendingReview: z.object({ state: z.enum(["creating", "created"]), at: z.string() }).strict().optional(),
  /** Written only by the proactive-look procedures, never by the generic settings update. */
  proactive: ProactiveSetting.optional(),
  /** Written only by the morning-brief procedures and its routine's checks, never by the generic settings update. */
  morningBrief: MorningBriefSetting.optional(),
  /** Written only by the open-loops procedures and its routine's admission, never by the generic settings update. */
  openLoops: OpenLoopsSetting.optional(),
}).strict();
export type MicoOverrides = z.infer<typeof MicoOverrides>;
export const ResponseStyle = z.enum(["natural", "classic"]);
export const FollowUpSettings = z.object({
  enabled: z.boolean(), commitment: z.boolean(), waiting: z.boolean(), goal: z.boolean(), idea: z.boolean(),
  startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24),
}).strict().refine(value => value.startHour < value.endHour);
export type FollowUpSettings = z.infer<typeof FollowUpSettings>;
export const DEFAULT_FOLLOW_UP_SETTINGS: FollowUpSettings = {
  enabled: true, commitment: true, waiting: true, goal: true, idea: false, startHour: 9, endHour: 19,
};
export const LocalMemoryReviewPolicy = z.object({
  enabled: z.boolean(), interval: z.union([z.literal(10), z.literal(20), z.literal(40)]),
  dailyLimitMicrounits: z.number().int().min(0).max(100_000),
}).strict();
export const DEFAULT_MEMORY_REVIEW_POLICY = {enabled:true, interval:20, dailyLimitMicrounits:10_000} as const;
/**
 * Seconds a plan card waits before it starts by itself; null waits for a person. Unset (the
 * default) never waits: the plan is shown and the work starts at once.
 */
export const PlanAutoStartSeconds = z.union([z.literal(5), z.literal(10), z.literal(30), z.literal(60)]).nullable();
/** A choice in Settings: 0 clears the saved wait, so the plan starts at once again. */
export const PlanAutoStartChoice = PlanAutoStartSeconds.or(z.literal(0));
export const DEFAULT_PLAN_AUTO_START_SECONDS = 0;
export const DesktopToolCreditLimit = z.number().int().min(0).max(100_000);
/** Owner-written text added to every Mico run in the account; only the owner settings RPC writes it. */
export const MICO_ACCOUNT_INSTRUCTIONS_MAX_LENGTH = 4000;
export const MicoAccountInstructions = z.string().max(MICO_ACCOUNT_INSTRUCTIONS_MAX_LENGTH);
const PendingBackupLimit = z.number().int().min(0).max(100_000_000).optional();
export const MicoDefaults = z.object({
  /** Unset preserves pre-existing account choices and starts empty accounts in Automatic. */
  automaticModel: z.boolean().optional(),
  desktopToolCreditLimitMicros: DesktopToolCreditLimit.optional(),
  localScripts: z.boolean().default(false),
  agentNewChat: z.boolean().default(false),
  showPlan: z.boolean().default(true),
  /** Extra turns to finish a request, independent of plan visibility and model effort. */
  autoContinue: z.boolean().default(true),
  /**
   * Account-wide default; each Mico may override it. On unless turned off: most people do not
   * know models, so an unavailable provider moves on to the next backup without asking.
   */
  automaticBackup: z.boolean().default(true),
  /**
   * Off unless turned on: an automatic backup that bills the person (pay per use or Credits) is
   * only used after asking. On, it is used without asking and the reply says what it cost.
   */
  paidBackup: z.boolean().default(false),
  pendingBackupDailyMicros: PendingBackupLimit,
  gitCoauthor: z.boolean().default(true),
  responseStyle: ResponseStyle.optional(),
  followUps: FollowUpSettings.optional(), memoryReview: LocalMemoryReviewPolicy.optional(),
  /** Unset means DEFAULT_SKILL_LEARNING_MODE; it rides on memoryReview and stops with it. */
  skillLearning: SkillLearningMode.optional(),
  planAutoStartSeconds: PlanAutoStartSeconds.optional(),
  accountInstructions: MicoAccountInstructions.optional(),
}).strict();
export type MicoDefaults = z.infer<typeof MicoDefaults>;
export function readMicoDefaults(value: unknown): MicoDefaults {
  return MicoDefaults.parse(MicoDefaults.safeParse(value).success ? value : {});
}
export function readMicoOverrides(value: unknown): MicoOverrides {
  const parsed = MicoOverrides.safeParse(value);
  return parsed.success ? parsed.data : {};
}
export function effectiveMicoSettings(defaults: unknown, overrides: unknown): MicoDefaults {
  return { ...readMicoDefaults(defaults), ...readMicoOverrides(overrides) };
}
export const MicoSettingsState = z.object({
  ownerId: z.string(),
  spaceId: z.string(),
  revision: z.number().int().nonnegative(),
  defaults: MicoDefaults,
  bots: z.array(z.object({ id: z.string(), preferences: MicoOverrides })),
});
export type MicoSettingsState = z.infer<typeof MicoSettingsState>;
export const MicoSettingsUpdate = z.object({ revision: z.number().int().nonnegative() }).and(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("defaults"), patch: MicoOverrides.omit({ pendingReview: true, proactive: true, morningBrief: true, openLoops: true }).extend({ automaticModel: z.boolean().optional(), pendingBackupDailyMicros: PendingBackupLimit, desktopToolCreditLimitMicros: DesktopToolCreditLimit.optional(), gitCoauthor: z.boolean().optional(), responseStyle: ResponseStyle.optional(), followUps: FollowUpSettings.optional(), memoryReview: LocalMemoryReviewPolicy.optional(), skillLearning: SkillLearningMode.optional(), planAutoStartSeconds: PlanAutoStartChoice.optional(), accountInstructions: MicoAccountInstructions.optional() }) }),
  z.object({ kind: z.literal("bot"), botId: z.string().min(1), key: MicoBehaviorKey.or(MicoBackupKey), value: z.boolean().nullable() }),
  z.object({ kind: z.literal("all"), key: MicoBehaviorKey.or(MicoBackupKey), value: z.boolean().nullable() }),
]));
export type MicoSettingsUpdate = z.infer<typeof MicoSettingsUpdate>;

/** What the Mico settings screen shows about one Mico's proactive look. */
export const ProactiveLookState = z.object({
  /** False while the operator switch is off: nothing can be turned on or run. */
  available: z.boolean(),
  enabled: z.boolean(),
  every: ProactiveFrequency,
  focus: z.string().max(PROACTIVE_FOCUS_MAX_LENGTH),
  eventSources: ProactiveEventSources.optional(),
  jarvisSources: JarvisSources.optional(),
  eventFilter: ProactiveEventFilter.optional(),
  jarvisAvailable: JarvisSources.optional(),
  jarvisName: z.string().optional(),
  recentEvents: z.array(ProactiveRecentEvent).max(20).optional(),
  pausedReason: ProactivePausedReason.nullable(),
  /** Looks in the last 24 hours that count toward the daily limit, and that limit. */
  looksToday: z.number().int().nonnegative(),
  dailyLimit: z.number().int().positive(),
  routineId: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  /** The saved preferences could not be read, so nothing is changed until they are fixed. */
  unreadable: z.boolean(),
});
export type ProactiveLookState = z.infer<typeof ProactiveLookState>;
export const ProactiveLookUpdate = z.object({
  botId: z.string().min(1).max(200),
  enabled: z.boolean().optional(),
  every: ProactiveFrequency.optional(),
  focus: z.string().max(PROACTIVE_FOCUS_MAX_LENGTH).optional(),
  eventSources: ProactiveEventSources.optional(),
  jarvisSources: JarvisSources.optional(),
  eventFilter: ProactiveEventFilter.optional(),
}).strict().refine((value) => value.enabled !== undefined || value.every !== undefined || value.focus !== undefined ||
  value.jarvisSources !== undefined || value.eventSources !== undefined || value.eventFilter !== undefined, {
  message: "Nothing to update",
});
export type ProactiveLookUpdate = z.infer<typeof ProactiveLookUpdate>;

/** Why the morning brief is not sending right now, although it is on. */
export const MorningBriefPausedReason = z.enum(["inactive", "no_timezone", "engine"]);
export type MorningBriefPausedReason = z.infer<typeof MorningBriefPausedReason>;
/** What the settings screen shows about the person's morning brief in this Space. */
export const MorningBriefState = z.object({
  /** False while either operator switch is off: nothing can be turned on. */
  available: z.boolean(),
  enabled: z.boolean(),
  /** The Mico that sends it; null while none was chosen. */
  botId: z.string().nullable(),
  hour: z.number().int().min(MORNING_BRIEF_HOUR_MIN).max(MORNING_BRIEF_HOUR_MAX),
  days: MorningBriefDays,
  /** The time zone it follows: the one saved in the person's profile, or null when none is. */
  timezone: z.string().nullable(),
  /**
   * Not sending although on: two weeks without the person or no time zone (it resumes on its own),
   * or its Mico now answers with a CLI engine, which cannot hold the brief's output ceiling.
   */
  pausedReason: MorningBriefPausedReason.nullable(),
  nextRunAt: z.string().nullable(),
  /** When the last brief was started, if any. */
  lastBriefAt: z.string().nullable(),
  /** The sending Mico's saved preferences could not be read, so nothing is changed. */
  unreadable: z.boolean(),
});
export type MorningBriefState = z.infer<typeof MorningBriefState>;
export const MorningBriefUpdate = z.object({
  botId: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  hour: z.number().int().min(MORNING_BRIEF_HOUR_MIN).max(MORNING_BRIEF_HOUR_MAX).optional(),
  days: MorningBriefDays.optional(),
}).strict().refine((value) => value.botId !== undefined || value.enabled !== undefined || value.hour !== undefined || value.days !== undefined, {
  message: "Nothing to update",
});
export type MorningBriefUpdate = z.infer<typeof MorningBriefUpdate>;

/** Why the evening check of open loops is not running right now, although it is on. */
export const OpenLoopsPausedReason = z.enum(["inactive", "no_timezone", "engine", "routine_limit", "name_taken"]);
export type OpenLoopsPausedReason = z.infer<typeof OpenLoopsPausedReason>;
/** What the settings screen shows about one Mico's evening check of open loops. */
export const OpenLoopsState = z.object({
  /** False while the operator switch is off: nothing can be turned on or run. */
  available: z.boolean(),
  enabled: z.boolean(),
  hour: z.number().int().min(OPEN_LOOPS_HOUR_MIN).max(OPEN_LOOPS_HOUR_MAX),
  /** The time zone it follows: the one saved in the person's profile, or null when none is. */
  timezone: z.string().nullable(),
  /**
   * Not running although on: two weeks without the person or no time zone (it resumes on its own),
   * the Mico now answers with a CLI engine or a model on its PC, which cannot hold the check's
   * limits, or it is on by default but not made yet and could not be made now: the Mico has no free
   * routine slot (`routine_limit`) or another active routine already has its name (`name_taken`).
   * Older clients that do not know a reason show none.
   */
  pausedReason: OpenLoopsPausedReason.nullable(),
  routineId: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  /** When the last scheduled check started, if any. */
  lastCheckAt: z.string().nullable(),
  /** The saved preferences could not be read, so nothing is changed until they are fixed. */
  unreadable: z.boolean(),
});
export type OpenLoopsState = z.infer<typeof OpenLoopsState>;
export const OpenLoopsUpdate = z.object({
  botId: z.string().min(1).max(200),
  enabled: z.boolean().optional(),
  hour: z.number().int().min(OPEN_LOOPS_HOUR_MIN).max(OPEN_LOOPS_HOUR_MAX).optional(),
}).strict().refine((value) => value.enabled !== undefined || value.hour !== undefined, {
  message: "Nothing to update",
});
export type OpenLoopsUpdate = z.infer<typeof OpenLoopsUpdate>;
