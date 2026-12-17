import * as z from "zod";
import { Id, IsoDate } from "./ids.js";
import { RoutineRunInChoiceSchema } from "./domain.js";

/**
 * Routine API (specs/mico-routine-api): a person lets a script or agent create and manage timed
 * routines of one Mico with a separate token. The token is issued only by the owner, capped,
 * expiring and revocable, and reaches only the routines it created.
 */

/** Every routine manager token starts with this, so it can be recognized and redacted. */
export const MICO_ROUTINE_TOKEN_PREFIX = "mycr_";
/** A Mico keeps at most this many routine manager tokens at once. */
export const MICO_ROUTINE_TOKENS_MAX = 2;
export const MICO_ROUTINE_MAX_ROUTINES_DEFAULT = 5;
export const MICO_ROUTINE_MAX_ROUTINES_LIMIT = 25;
/** The shortest repeat the owner may allow, in minutes. */
export const MICO_ROUTINE_MIN_INTERVAL_CHOICES = [15, 30, 60] as const;
export const MICO_ROUTINE_MIN_INTERVAL_DEFAULT = 60;
export const MICO_ROUTINE_EXPIRY_DAY_CHOICES = [30, 90, 365] as const;
export const MICO_ROUTINE_EXPIRY_DAYS_DEFAULT = 90;
/** Write attempts a Mico accepts from routine manager tokens in any hour. */
export const MICO_ROUTINE_WRITES_PER_HOUR = 60;
export const MICO_ROUTINE_PROMPT_MAX_LENGTH = 8_000;
export const MICO_ROUTINE_NAME_MAX_LENGTH = 120;
export const MICO_ROUTINE_NAME_PREFIX_MAX_LENGTH = 40;
export const MICO_ROUTINE_MAX_BODY_BYTES = 64 * 1024;

/**
 * Provenance names that start with this belong to routines the product manages itself (the
 * pending review, proactive looks, the morning brief). A credential's name ends up in the same
 * field (createdByTokenName), so no token or key may be named with it.
 */
export const MANAGED_ROUTINE_PROVENANCE_PREFIX = "mycellios:";

/** True when a credential name would collide with a managed routine's provenance. */
export function isReservedCredentialName(name: string): boolean {
  return name.trim().toLowerCase().startsWith(MANAGED_ROUTINE_PROVENANCE_PREFIX);
}

/** A credential's name: 1 to 60 characters, never a managed routine's provenance. */
export const MicoCredentialNameSchema = z.string().trim().min(1).max(60)
  .refine((name) => !isReservedCredentialName(name), { message: `Names starting with "${MANAGED_ROUTINE_PROVENANCE_PREFIX}" are reserved` });

/** The base path of a Mico's routine routes. */
export function micoRoutinesPath(botId: string): string {
  return `/api/v1/micos/${encodeURIComponent(botId)}/routines`;
}

/** The limits the owner chooses when issuing a token. */
export const MicoRoutineTokenLimitsSchema = z
  .object({
    name: MicoCredentialNameSchema,
    maxRoutines: z.number().int().min(1).max(MICO_ROUTINE_MAX_ROUTINES_LIMIT)
      .default(MICO_ROUTINE_MAX_ROUTINES_DEFAULT),
    namePrefix: z.string().trim().min(1).max(MICO_ROUTINE_NAME_PREFIX_MAX_LENGTH).nullable().default(null),
    minIntervalMinutes: z
      .number().int()
      .refine((value) => (MICO_ROUTINE_MIN_INTERVAL_CHOICES as readonly number[]).includes(value), {
        message: "Choose one of the offered intervals",
      })
      .default(MICO_ROUTINE_MIN_INTERVAL_DEFAULT),
    allowWatch: z.boolean().default(false),
    expiresInDays: z
      .number().int()
      .refine((value) => (MICO_ROUTINE_EXPIRY_DAY_CHOICES as readonly number[]).includes(value), {
        message: "Choose one of the offered expiry periods",
      })
      .default(MICO_ROUTINE_EXPIRY_DAYS_DEFAULT),
  })
  .strict();
export type MicoRoutineTokenLimits = z.infer<typeof MicoRoutineTokenLimitsSchema>;

/** A token as its owner sees it: never the secret. */
export const MicoRoutineTokenSchema = z.object({
  id: Id,
  name: z.string(),
  hint: z.string(),
  maxRoutines: z.number().int(),
  namePrefix: z.string().nullable(),
  minIntervalMinutes: z.number().int(),
  allowWatch: z.boolean(),
  createdAt: IsoDate,
  lastUsedAt: IsoDate.nullable(),
  expiresAt: IsoDate,
  routines: z.number().int().min(0),
});
export type MicoRoutineToken = z.infer<typeof MicoRoutineTokenSchema>;

export const MicoRoutineApiStateSchema = z.object({
  tokens: z.array(MicoRoutineTokenSchema).max(MICO_ROUTINE_TOKENS_MAX),
  /** The base path of this Mico's routine routes. */
  path: z.string(),
});
export type MicoRoutineApiState = z.infer<typeof MicoRoutineApiStateSchema>;

/** The timing fields `schedule_create` takes; the same validation applies. */
export const MicoRoutineScheduleSchema = z
  .object({
    cron: z.string().trim().min(1).max(200),
    every: z.number().positive().max(100_000),
    unit: z.enum(["seconds", "minutes", "hours", "days"]),
    runAt: z.string().trim().min(1).max(64),
    delayMinutes: z.number().positive().max(525_600),
    delaySeconds: z.number().positive().max(31_536_000),
    startAt: z.string().trim().min(1).max(64),
    watch: z.unknown(),
  })
  .partial()
  .strict();

/** The body of PUT routines/by-name/<name>: the whole desired state of that routine. */
export const MicoRoutinePutInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(MICO_ROUTINE_PROMPT_MAX_LENGTH),
    schedule: MicoRoutineScheduleSchema,
    timezone: z.string().trim().min(1).max(64).optional(),
    runIn: RoutineRunInChoiceSchema.optional(),
    paused: z.boolean().optional(),
    /** Optimistic guard: the routine's `version` the sender last saw. */
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();
export type MicoRoutinePutInput = z.infer<typeof MicoRoutinePutInputSchema>;

export const MicoRoutineViewSchema = z.object({
  id: Id,
  name: z.string(),
  active: z.boolean(),
  timezone: z.string(),
  cron: z.string().nullable(),
  watch: z.boolean(),
  nextRunAt: IsoDate.nullable(),
  lastRunAt: IsoDate.nullable(),
  version: z.number().int(),
  createdAt: IsoDate,
});
export type MicoRoutineView = z.infer<typeof MicoRoutineViewSchema>;
