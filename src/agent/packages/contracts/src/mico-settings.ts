import { z } from "zod";
import { SkillLearningMode } from "./learned-skills.js";

export const MicoBehaviorKey = z.enum(["localScripts", "agentNewChat", "showPlan"]);
export type MicoBehaviorKey = z.infer<typeof MicoBehaviorKey>;
/** Backup switches, kept apart from the behavior toggles because they have their own screen. */
export const MicoBackupKey = z.enum(["automaticBackup", "paidBackup"]);
export type MicoBackupKey = z.infer<typeof MicoBackupKey>;
/** How often a Mico looks at what it can read (specs/proactive-micos, phase 2). */
export const ProactiveFrequency = z.enum(["hourly", "every_4h", "twice_daily", "daily"]);
export type ProactiveFrequency = z.infer<typeof ProactiveFrequency>;
export const PROACTIVE_FOCUS_MAX_LENGTH = 200;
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
  pausedReason: ProactivePausedReason.optional(),
  since: z.string().optional(),
  creatingAt: z.string().optional(),
}).strict();
export type ProactiveSetting = z.infer<typeof ProactiveSetting>;
export const MicoOverrides = z.object({
  localScripts: z.boolean().optional(),
  agentNewChat: z.boolean().optional(),
  showPlan: z.boolean().optional(),
  automaticBackup: z.boolean().optional(),
  paidBackup: z.boolean().optional(),
  /**
   * Written only by the server: the owner's daily pending review routine was made (or is being
   * made), so deleting it stays final. Kept here, not in the chat history a person can clear.
   */
  pendingReview: z.object({ state: z.enum(["creating", "created"]), at: z.string() }).strict().optional(),
  /** Written only by the proactive-look procedures, never by the generic settings update. */
  proactive: ProactiveSetting.optional(),
}).strict();
export type MicoOverrides = z.infer<typeof MicoOverrides>;
export const ResponseStyle = z.enum(["natural", "classic"]);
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
export const MicoDefaults = z.object({
  desktopToolCreditLimitMicros: DesktopToolCreditLimit.optional(),
  localScripts: z.boolean().default(false),
  agentNewChat: z.boolean().default(false),
  showPlan: z.boolean().default(true),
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
  gitCoauthor: z.boolean().default(true),
  responseStyle: ResponseStyle.optional(),
  memoryReview: LocalMemoryReviewPolicy.optional(),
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
  z.object({ kind: z.literal("defaults"), patch: MicoOverrides.omit({ pendingReview: true, proactive: true }).extend({ desktopToolCreditLimitMicros: DesktopToolCreditLimit.optional(), gitCoauthor: z.boolean().optional(), responseStyle: ResponseStyle.optional(), memoryReview: LocalMemoryReviewPolicy.optional(), skillLearning: SkillLearningMode.optional(), planAutoStartSeconds: PlanAutoStartChoice.optional(), accountInstructions: MicoAccountInstructions.optional() }) }),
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
}).strict().refine((value) => value.enabled !== undefined || value.every !== undefined || value.focus !== undefined, {
  message: "Nothing to update",
});
export type ProactiveLookUpdate = z.infer<typeof ProactiveLookUpdate>;
