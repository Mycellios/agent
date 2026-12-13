import * as z from "zod";
import { Id } from "./ids.js";

/**
 * A Space archive (specs/agent-space-export): what the owner of a Space takes away when they
 * export it, as one JSON document. Version 1 is read-only here; another server imports it by
 * reading the Micos out of it (see `spaceArchiveMicoDocument` in @mycellios/core) and later,
 * a whole Space.
 *
 * Every `id` is the source server's identifier and only links records inside the archive
 * (a routine's `micoId`, a message's `micoId`, a workflow graph's bot ids). An importer gives
 * everything new ids. Credentials never appear: no model or voice keys, OAuth tokens, MCP or
 * channel secrets, webhook secrets, push subscriptions or computer bindings are read at all,
 * and text shaped like a credential is replaced with SPACE_ARCHIVE_REDACTED.
 */
export const SPACE_ARCHIVE_FORMAT = "mycellios.space-archive";
export const SPACE_ARCHIVE_VERSION = 1;
export const SPACE_ARCHIVE_REDACTED = "[redacted credential]";

/** Hard bounds of one export; anything beyond them is counted in `omitted`, never cut silently. */
export const SPACE_ARCHIVE_LIMITS = {
  micos: 500,
  skills: 1_000,
  routines: 2_000,
  workflows: 500,
  memoryNotes: 5_000,
  conversations: 2_000,
  /** The newest messages of each conversation are kept when it has more. */
  messagesPerConversation: 5_000,
  messages: 50_000,
  /** UTF-16 code units of exported text (instructions, notes, messages, skills). */
  textLength: 48 * 1024 * 1024,
  attachments: 2_000,
  /** Attachment bytes embedded in the archive; larger files are listed as omitted. */
  attachmentFileBytes: 8 * 1024 * 1024,
  attachmentBytes: 16 * 1024 * 1024,
  /** Reading stops here and the archive says so. */
  durationMs: 60_000,
} as const;

const text = z.string();
const iso = z.string();

export const SpaceArchiveModelSchema = z.strictObject({
  /** A provider name and model id only: the destination connects its own provider. */
  provider: z.string(),
  modelId: z.string(),
  thinkingLevel: z.string().nullable(),
});

export const SpaceArchiveMicoSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  instructions: text,
  color: z.string(),
  archived: z.boolean(),
  parentId: z.string().nullable(),
  model: SpaceArchiveModelSchema.nullable(),
  /** pi, codex, claude-code, …: an engine name, never its sign-in. */
  engine: z.string(),
  taskConcurrency: z.number().int(),
  notifyOnFinish: z.boolean(),
  autoSpeak: z.boolean(),
  voiceId: z.string().nullable(),
  selfUpdateInstructions: z.boolean(),
  disabledBuiltinTools: z.array(z.string()),
  teamChatRules: text,
  memoryScope: z.string().nullable(),
  /** The skill revisions this Mico pins, by skill id. */
  skills: z.array(z.strictObject({ skillId: z.string(), revision: z.number().int() })),
});
export type SpaceArchiveMico = z.infer<typeof SpaceArchiveMicoSchema>;

export const SpaceArchiveSkillSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** SKILL.md as saved. */
  content: text,
  revision: z.number().int(),
});
export type SpaceArchiveSkill = z.infer<typeof SpaceArchiveSkillSchema>;

export const SpaceArchiveRoutineSchema = z.strictObject({
  id: z.string(),
  micoId: z.string(),
  name: z.string(),
  prompt: text,
  crons: z.array(z.string()),
  timezone: z.string(),
  /** Whether it was on at the source; an importer should start it paused. */
  active: z.boolean(),
  notify: z.boolean(),
  isolatedBrowser: z.boolean(),
  /** Signed webhooks were on; the secret is not exported and must be issued again. */
  webhookEnabled: z.boolean(),
  webhookEventType: z.string().nullable(),
  webhookFilters: z.unknown().nullable(),
  watch: z.unknown().nullable(),
  model: SpaceArchiveModelSchema.nullable(),
});
export type SpaceArchiveRoutine = z.infer<typeof SpaceArchiveRoutineSchema>;

export const SpaceArchiveWorkflowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  version: z.number().int(),
  active: z.boolean(),
  archived: z.boolean(),
  /** The saved graph; its bot ids are archive Mico ids. Webhook secrets are not exported. */
  graph: z.unknown(),
});
export type SpaceArchiveWorkflow = z.infer<typeof SpaceArchiveWorkflowSchema>;

export const SpaceArchiveMemoryNoteSchema = z.strictObject({
  id: z.string(),
  /** Null for the Space's general notes. */
  micoId: z.string().nullable(),
  /** Set for task notes, which belong to one conversation. */
  conversationId: z.string().nullable(),
  scope: z.string(),
  path: z.string(),
  inclusion: z.string(),
  userControlled: z.boolean(),
  content: text,
  updatedAt: iso,
});
export type SpaceArchiveMemoryNote = z.infer<typeof SpaceArchiveMemoryNoteSchema>;

export const SpaceArchiveGroupSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  purpose: z.string().nullable(),
  leadMicoId: z.string().nullable(),
  memberMicoIds: z.array(z.string()),
  archived: z.boolean(),
});
export type SpaceArchiveGroup = z.infer<typeof SpaceArchiveGroupSchema>;

export const SpaceArchiveMessageSchema = z.strictObject({
  seq: z.number().int(),
  role: z.string(),
  micoId: z.string().nullable(),
  createdAt: iso,
  /** The conversational text only: no tool traces, progress, secret prompts or answers. */
  text,
  attachmentIds: z.array(z.string()),
});
export type SpaceArchiveMessage = z.infer<typeof SpaceArchiveMessageSchema>;

export const SpaceArchiveConversationKindSchema = z.enum(["main", "side", "group"]);

export const SpaceArchiveConversationSchema = z.strictObject({
  id: z.string(),
  kind: SpaceArchiveConversationKindSchema,
  micoId: z.string().nullable(),
  groupId: z.string().nullable(),
  title: z.string().nullable(),
  startedBy: z.string().nullable(),
  archived: z.boolean(),
  createdAt: iso,
  /** Older messages left out by the per-conversation bound or the archive's budget. */
  omittedMessages: z.number().int().nonnegative(),
  messages: z.array(SpaceArchiveMessageSchema),
});
export type SpaceArchiveConversation = z.infer<typeof SpaceArchiveConversationSchema>;

export const SpaceArchiveAttachmentOmissionSchema = z.enum([
  "file_too_large",
  "archive_budget",
  "unreadable",
]);

export const SpaceArchiveAttachmentSchema = z.strictObject({
  id: z.string(),
  micoId: z.string().nullable(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  /** The source's stored content hash, to check the bytes against. */
  hash: z.string(),
  /** Present when the bytes are in the archive. */
  contentBase64: z.string().optional(),
  omitted: SpaceArchiveAttachmentOmissionSchema.optional(),
});
export type SpaceArchiveAttachment = z.infer<typeof SpaceArchiveAttachmentSchema>;

const count = z.number().int().nonnegative();

/** What a bound or the time limit left out, so an incomplete archive never passes for whole. */
export const SpaceArchiveOmittedSchema = z.strictObject({
  micos: count,
  skills: count,
  routines: count,
  workflows: count,
  memoryNotes: count,
  conversations: count,
  messages: count,
  attachments: count,
  /** Attachments listed without their bytes. */
  attachmentBytes: count,
  /** Reading stopped at SPACE_ARCHIVE_LIMITS.durationMs. */
  timedOut: z.boolean(),
});
export type SpaceArchiveOmitted = z.infer<typeof SpaceArchiveOmittedSchema>;

/** Kinds of Space content that are deliberately never exported, listed in every archive. */
export const SPACE_ARCHIVE_NOT_EXPORTED = [
  "model_and_voice_connections",
  "mcp_servers_and_integrations",
  "messaging_channels",
  "webhook_and_script_secrets",
  "push_subscriptions",
  "computers_and_files",
  "members_and_their_conversations",
  "external_conversations",
  "credits_and_billing",
  "run_history_and_usage",
] as const;

export const SpaceArchiveSchema = z.strictObject({
  format: z.literal(SPACE_ARCHIVE_FORMAT),
  version: z.literal(SPACE_ARCHIVE_VERSION),
  exportedAt: iso,
  space: z.strictObject({ id: z.string(), name: z.string() }),
  /** False when anything was left out; `omitted` says what. */
  complete: z.boolean(),
  omitted: SpaceArchiveOmittedSchema,
  /** How many credential-shaped strings were replaced with SPACE_ARCHIVE_REDACTED. */
  redactedCredentials: count,
  notExported: z.array(z.enum(SPACE_ARCHIVE_NOT_EXPORTED)),
  micos: z.array(SpaceArchiveMicoSchema),
  skills: z.array(SpaceArchiveSkillSchema),
  routines: z.array(SpaceArchiveRoutineSchema),
  workflows: z.array(SpaceArchiveWorkflowSchema),
  memory: z.array(SpaceArchiveMemoryNoteSchema),
  groups: z.array(SpaceArchiveGroupSchema),
  conversations: z.array(SpaceArchiveConversationSchema),
  attachments: z.array(SpaceArchiveAttachmentSchema),
});
export type SpaceArchive = z.infer<typeof SpaceArchiveSchema>;

export const SpaceExportInputSchema = z.strictObject({ spaceId: Id });

/** Reads only the header, so a file that is not an archive is told apart before parsing it. */
export function isSpaceArchiveHeader(value: unknown): boolean {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    (value as { format?: unknown }).format === SPACE_ARCHIVE_FORMAT
  );
}
