import * as z from "zod";
import { Id, IsoDate } from "./ids.js";
import {
  MicoCredentialNameSchema,
  MICO_ROUTINE_EXPIRY_DAY_CHOICES,
  MICO_ROUTINE_EXPIRY_DAYS_DEFAULT,
  MicoRoutineTokenLimitsSchema,
} from "./mico-routine-api.js";
import { MicoScriptRequestsPerHourSchema } from "./mico-scripts.js";

/**
 * One key with permissions (specs/scoped-api-keys). A key belongs to one Mico and only has the
 * permissions ticked when the owner created it; they cannot be widened later. Older `mycs_` script
 * tokens and `mycr_` routine tokens keep working and are listed next to these keys.
 */

/** Every key issued by the new flow starts with this, so it can be recognized and redacted. */
export const MICO_API_KEY_PREFIX = "myck_";
/** A Mico keeps at most this many keys of the new kind at once. */
export const MICO_API_KEYS_PER_MICO_MAX = 10;

/** What a key may do. Approvals, credentials, takeovers, billing and key management are never permissions. */
export const MICO_API_KEY_PERMISSIONS = ["micos.message", "micos.routines"] as const;
export const MicoApiKeyPermissionSchema = z.enum(MICO_API_KEY_PERMISSIONS);
export type MicoApiKeyPermission = z.infer<typeof MicoApiKeyPermissionSchema>;

/** The routine limits of a key with `micos.routines`; the same ones the old routine token had. */
export const MicoApiKeyRoutineLimitsSchema = MicoRoutineTokenLimitsSchema.omit({
  name: true,
  expiresInDays: true,
});
export type MicoApiKeyRoutineLimits = z.infer<typeof MicoApiKeyRoutineLimitsSchema>;

export const MicoApiKeyCreateInputSchema = z
  .object({
    botId: Id.max(128),
    name: MicoCredentialNameSchema,
    permissions: z
      .array(MicoApiKeyPermissionSchema)
      .min(1)
      .max(MICO_API_KEY_PERMISSIONS.length)
      .refine((items) => new Set(items).size === items.length, { message: "Repeated permission" }),
    /** Only with `micos.routines`; omitted fields take their defaults. */
    routines: MicoApiKeyRoutineLimitsSchema.optional(),
    /** Only with `micos.message`: the hourly limit of the whole Mico, shared by its keys. */
    requestsPerHour: MicoScriptRequestsPerHourSchema.optional(),
    expiresInDays: z
      .number()
      .int()
      .refine((value) => (MICO_ROUTINE_EXPIRY_DAY_CHOICES as readonly number[]).includes(value), {
        message: "Choose one of the offered expiry periods",
      })
      .default(MICO_ROUTINE_EXPIRY_DAYS_DEFAULT),
  })
  .strict()
  .refine((input) => input.routines === undefined || input.permissions.includes("micos.routines"), {
    message: "Routine limits need the routines permission",
    path: ["routines"],
  })
  .refine(
    (input) => input.requestsPerHour === undefined || input.permissions.includes("micos.message"),
    {
      message: "A message limit needs the message permission",
      path: ["requestsPerHour"],
    },
  );
export type MicoApiKeyCreateInput = z.input<typeof MicoApiKeyCreateInputSchema>;
export type MicoApiKeyCreateParsed = z.output<typeof MicoApiKeyCreateInputSchema>;

/** `key` is the new kind; the other two are the older tokens, listed and revocable but no longer issued. */
export const MicoApiKeyKindSchema = z.enum(["key", "legacy-script", "legacy-routine"]);
export type MicoApiKeyKind = z.infer<typeof MicoApiKeyKindSchema>;

/** A key as its owner sees it: never the secret. */
export const MicoApiKeyViewSchema = z.object({
  id: Id,
  kind: MicoApiKeyKindSchema,
  botId: Id,
  name: z.string(),
  /** The key's first characters, enough to tell keys apart; not secret. */
  hint: z.string(),
  permissions: z.array(MicoApiKeyPermissionSchema),
  maxRoutines: z.number().int().nullable(),
  namePrefix: z.string().nullable(),
  minIntervalMinutes: z.number().int().nullable(),
  allowWatch: z.boolean().nullable(),
  /** Routines this key created and that still exist. */
  routines: z.number().int().min(0),
  createdAt: IsoDate,
  lastUsedAt: IsoDate.nullable(),
  /** Older script tokens never expire. */
  expiresAt: IsoDate.nullable(),
});
export type MicoApiKeyView = z.infer<typeof MicoApiKeyViewSchema>;

export const MicoApiKeyListSchema = z.object({
  /** Permissions this server can issue; one that is switched off is not offered. */
  available: z.array(MicoApiKeyPermissionSchema),
  keys: z.array(MicoApiKeyViewSchema),
});
export type MicoApiKeyList = z.infer<typeof MicoApiKeyListSchema>;

export const MicoApiKeyCreatedSchema = z.object({
  /** The full secret, returned once to the caller that created it. */
  secret: z.string().min(16).max(4096),
  key: MicoApiKeyViewSchema,
});
export type MicoApiKeyCreated = z.infer<typeof MicoApiKeyCreatedSchema>;

export const MicoApiKeyRevokeInputSchema = z
  .object({ kind: MicoApiKeyKindSchema, botId: Id.max(128), keyId: Id.max(128) })
  .strict();
export type MicoApiKeyRevokeInput = z.infer<typeof MicoApiKeyRevokeInputSchema>;
