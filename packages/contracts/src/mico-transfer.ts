import * as z from "zod";
import { BotSecretAuth } from "./bot-secrets.js";
import { BOT_INSTRUCTIONS_MAX_LENGTH, BOT_NAME_MAX_LENGTH } from "./domain.js";
import { Id } from "./ids.js";

/**
 * Owner-only transfer of a Mico or of the owner's whole Space between Mycellios servers
 * (cloud, self-hosted, light self-hosted). See specs/mico-transfer/spec.md.
 *
 * The file is an envelope: a readable header plus a passphrase-sealed payload. Nothing in the
 * header describes content; counts and names appear only after the passphrase opens it.
 */
export const TRANSFER_FORMAT = "mycellios.transfer";
export const TRANSFER_VERSION = 1;
/** Largest envelope text the server reads (about 16 MiB of compressed payload, base64). */
export const TRANSFER_MAX_ENVELOPE_CHARS = 24 * 1024 * 1024;
/** Largest opened payload JSON, so a small compressed file cannot expand without bound. */
export const TRANSFER_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
export const TRANSFER_MAX_MICOS = 50;
export const TRANSFER_MAX_CONVERSATIONS_PER_MICO = 200;
export const TRANSFER_MAX_MESSAGES_PER_CONVERSATION = 5000;
export const TRANSFER_MAX_SECRETS = 50;
export const TRANSFER_PASSPHRASE_MIN_LENGTH = 12;

export const TransferScopeSchema = z.enum(["mico", "space"]);
export type TransferScope = z.infer<typeof TransferScopeSchema>;

const Base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

export const TransferEnvelopeHeaderSchema = z
  .object({
    format: z.literal(TRANSFER_FORMAT),
    version: z.literal(TRANSFER_VERSION),
    /** Random per export; with each Mico's source reference it makes an import idempotent. */
    bundleId: z.string().uuid(),
    scope: TransferScopeSchema,
    createdAt: z.string().datetime(),
    kdf: z
      .object({
        name: z.literal("scrypt"),
        /** log2 of scrypt's cost; bounded so a crafted file cannot exhaust the server. */
        logN: z.number().int().min(14).max(17),
        r: z.literal(8),
        p: z.literal(1),
        salt: Base64.min(22).max(64),
      })
      .strict(),
    cipher: z
      .object({
        name: z.literal("aes-256-gcm"),
        iv: Base64.min(16).max(24),
        tag: Base64.min(22).max(24),
      })
      .strict(),
    compression: z.literal("gzip"),
  })
  .strict();
export type TransferEnvelopeHeader = z.infer<typeof TransferEnvelopeHeaderSchema>;

export const TransferEnvelopeSchema = TransferEnvelopeHeaderSchema.extend({
  ciphertext: Base64.min(1),
}).strict();
export type TransferEnvelope = z.infer<typeof TransferEnvelopeSchema>;

/**
 * A portable message: only text that means the same on any server. Tool calls, approvals,
 * asks and cards that point at server state are left behind; attached files keep their name.
 */
export const TransferMessageSchema = z
  .object({
    ref: z.string().min(1).max(64),
    role: z.enum(["user", "bot"]),
    text: z.string().max(200_000),
    attachments: z
      .array(z.object({ name: z.string().max(500), mimeType: z.string().max(200) }).strict())
      .max(20)
      .default([]),
    replyToRef: z.string().min(1).max(64).nullable().default(null),
    createdAt: z.string().datetime(),
  })
  .strict();
export type TransferMessage = z.infer<typeof TransferMessageSchema>;

export const TransferConversationSchema = z
  .object({
    ref: z.string().min(1).max(64),
    /** The Mico's main chat, or one of its side conversations. */
    kind: z.enum(["main", "task"]),
    title: z.string().max(240).nullable().default(null),
    archived: z.boolean().default(false),
    messages: z.array(TransferMessageSchema).max(TRANSFER_MAX_MESSAGES_PER_CONVERSATION),
  })
  .strict();
export type TransferConversation = z.infer<typeof TransferConversationSchema>;

export const TransferMemoryNoteSchema = z
  .object({
    path: z.string().min(1).max(512),
    content: z.string().max(1_000_000),
    inclusion: z.enum(["essential", "searchable"]).default("searchable"),
  })
  .strict();
export type TransferMemoryNote = z.infer<typeof TransferMemoryNoteSchema>;

export const TransferSkillSchema = z
  .object({
    ref: z.string().min(1).max(64),
    name: z.string().min(1).max(80),
    description: z.string().min(1).max(2000),
    content: z.string().min(1).max(100_000),
  })
  .strict();
export type TransferSkill = z.infer<typeof TransferSkillSchema>;

/** Metadata only: file bytes stay on the source server. */
export const TransferArtifactSchema = z
  .object({
    ref: z.string().min(1).max(64),
    name: z.string().max(500),
    description: z.string().max(4000).nullable().default(null),
    mimeType: z.string().max(200),
    size: z.number().int().nonnegative(),
    hash: z.string().max(200),
    version: z.number().int().positive(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type TransferArtifact = z.infer<typeof TransferArtifactSchema>;

/** Present only for the credentials the owner chose, one by one, when exporting. */
export const TransferSecretSchema = z
  .object({
    name: z.string().min(1).max(256),
    origin: z.string().max(2048),
    auth: BotSecretAuth,
    value: z.string().min(1).max(16_384),
  })
  .strict();
export type TransferSecret = z.infer<typeof TransferSecretSchema>;

export const TransferMicoSettingsSchema = z
  .object({
    name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH),
    title: z.string().max(200).default(""),
    description: z.string().max(4000).default(""),
    instructions: z.string().max(BOT_INSTRUCTIONS_MAX_LENGTH).default(""),
    color: z.string().max(40).nullable().default(null),
    notifyOnFinish: z.boolean().default(true),
    modelProvider: z.string().max(200).nullable().default(null),
    modelId: z.string().max(300).nullable().default(null),
    thinkingLevel: z.string().max(40).nullable().default(null),
    disabledBuiltinTools: z.array(z.string().max(120)).max(300).default([]),
    autoSpeak: z.boolean().default(false),
    busyMessageMode: z.string().max(40).nullable().default(null),
    micoPreferences: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type TransferMicoSettings = z.infer<typeof TransferMicoSettingsSchema>;

export const TransferMicoSchema = z
  .object({
    /** The source server's id; used only for idempotency and never written as a target id. */
    ref: z.string().min(1).max(64),
    settings: TransferMicoSettingsSchema,
    conversations: z.array(TransferConversationSchema).max(TRANSFER_MAX_CONVERSATIONS_PER_MICO),
    memory: z.array(TransferMemoryNoteSchema).max(2000),
    /** Skills this Mico had pinned to one version on the source server. */
    pinnedSkillRefs: z.array(z.string().min(1).max(64)).max(500).default([]),
    artifacts: z.array(TransferArtifactSchema).max(5000),
    secrets: z.array(TransferSecretSchema).max(TRANSFER_MAX_SECRETS).default([]),
  })
  .strict();
export type TransferMico = z.infer<typeof TransferMicoSchema>;

export const TransferPayloadSchema = z
  .object({
    format: z.literal(TRANSFER_FORMAT),
    version: z.literal(TRANSFER_VERSION),
    bundleId: z.string().uuid(),
    scope: TransferScopeSchema,
    source: z
      .object({
        server: z.string().max(2048),
        spaceName: z.string().max(120),
        exportedAt: z.string().datetime(),
      })
      .strict(),
    micos: z.array(TransferMicoSchema).min(0).max(TRANSFER_MAX_MICOS),
    /** The owner's own Space memory (not tied to one Mico). Space scope only. */
    spaceMemory: z.array(TransferMemoryNoteSchema).max(2000).default([]),
    skills: z.array(TransferSkillSchema).max(500).default([]),
  })
  .strict();
export type TransferPayload = z.infer<typeof TransferPayloadSchema>;

export const TransferSummarySchema = z.object({
  micos: z.array(z.object({ ref: z.string(), name: z.string() })),
  conversations: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
  memoryNotes: z.number().int().nonnegative(),
  skills: z.number().int().nonnegative(),
  artifacts: z.number().int().nonnegative(),
  secrets: z.number().int().nonnegative(),
});
export type TransferSummary = z.infer<typeof TransferSummarySchema>;

const Passphrase = z.string().min(TRANSFER_PASSPHRASE_MIN_LENGTH).max(1024);

export const TransferExportInputSchema = z
  .object({
    scope: TransferScopeSchema,
    /** Required for a Mico export; ignored for the Space. */
    botId: Id.optional(),
    passphrase: Passphrase,
    includeConversations: z.boolean().default(true),
    /** Credentials are never exported unless named here, one Mico credential at a time. */
    includeSecrets: z
      .array(z.object({ botId: Id, name: z.string().min(1).max(256) }).strict())
      .max(TRANSFER_MAX_SECRETS)
      .default([]),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.scope === "mico" && !input.botId)
      ctx.addIssue({ code: "custom", path: ["botId"], message: "Choose a Mico to export." });
  });
export type TransferExportInput = z.infer<typeof TransferExportInputSchema>;

export const TransferExportOutputSchema = z.object({
  fileName: z.string(),
  /** The envelope JSON, to save as a file; it never reaches logs. */
  envelope: z.string(),
  summary: TransferSummarySchema,
});
export type TransferExportOutput = z.infer<typeof TransferExportOutputSchema>;

const EnvelopeText = z.string().min(2).max(TRANSFER_MAX_ENVELOPE_CHARS);

export const TransferPreviewInputSchema = z
  .object({ envelope: EnvelopeText, passphrase: Passphrase })
  .strict();

export const TransferPreviewOutputSchema = z.object({
  bundleId: z.string(),
  scope: TransferScopeSchema,
  /** The payload digest; the import repeats it to confirm the person saw this preview. */
  confirmation: z.string(),
  source: z.object({ server: z.string(), spaceName: z.string(), exportedAt: z.string() }),
  summary: TransferSummarySchema,
  /** Micos this Space already received from the same file; importing again changes nothing. */
  alreadyImported: z.array(z.object({ ref: z.string(), botId: z.string() })),
  /** Skills whose name is taken here with other content; they arrive under a new name. */
  renamedSkills: z.array(z.object({ from: z.string(), to: z.string() })),
  /** Models the target server cannot use as chosen; those Micos start on the default model. */
  modelsToChoose: z.array(z.object({ ref: z.string(), provider: z.string(), modelId: z.string() })),
});
export type TransferPreviewOutput = z.infer<typeof TransferPreviewOutputSchema>;

export const TransferImportInputSchema = z
  .object({
    envelope: EnvelopeText,
    passphrase: Passphrase,
    /** Must equal the preview's `confirmation`: an explicit, informed confirmation. */
    confirmation: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const TransferImportOutputSchema = z.object({
  imported: z.array(
    z.object({ ref: z.string(), botId: z.string(), name: z.string(), replayed: z.boolean() }),
  ),
  skills: z.object({ created: z.number().int(), reused: z.number().int() }),
  spaceMemory: z.number().int(),
  /** Credentials that could not be stored (for example, a destination this server refuses). */
  secretsSkipped: z.array(z.object({ ref: z.string(), name: z.string() })),
});
export type TransferImportOutput = z.infer<typeof TransferImportOutputSchema>;

export type TransferErrorReason =
  | "wrong_passphrase"
  | "unreadable"
  | "unsupported_version"
  | "too_large"
  | "confirmation_mismatch"
  | "not_found";
