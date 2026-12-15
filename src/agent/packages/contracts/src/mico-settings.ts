import { z } from "zod";
import { SkillLearningMode } from "./learned-skills.js";

export const MicoBehaviorKey = z.enum(["localScripts", "agentNewChat", "showPlan"]);
export type MicoBehaviorKey = z.infer<typeof MicoBehaviorKey>;
/** Backup switches, kept apart from the behavior toggles because they have their own screen. */
export const MicoBackupKey = z.enum(["automaticBackup", "paidBackup"]);
export type MicoBackupKey = z.infer<typeof MicoBackupKey>;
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
  z.object({ kind: z.literal("defaults"), patch: MicoOverrides.extend({ desktopToolCreditLimitMicros: DesktopToolCreditLimit.optional(), gitCoauthor: z.boolean().optional(), responseStyle: ResponseStyle.optional(), memoryReview: LocalMemoryReviewPolicy.optional(), skillLearning: SkillLearningMode.optional(), planAutoStartSeconds: PlanAutoStartChoice.optional(), accountInstructions: MicoAccountInstructions.optional() }) }),
  z.object({ kind: z.literal("bot"), botId: z.string().min(1), key: MicoBehaviorKey.or(MicoBackupKey), value: z.boolean().nullable() }),
  z.object({ kind: z.literal("all"), key: MicoBehaviorKey.or(MicoBackupKey), value: z.boolean().nullable() }),
]));
export type MicoSettingsUpdate = z.infer<typeof MicoSettingsUpdate>;
