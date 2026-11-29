import * as z from "zod";
import { ATTACHMENT_ALLOWED_MIME_TYPES, ATTACHMENT_MAX_COUNT, type AttachmentMimeType } from "./attachments.js";
import { isDeviceModelId } from "./device-models.js";
import { BOT_INSTRUCTIONS_MAX_LENGTH, BOT_NAME_MAX_LENGTH, NativeCodingEngineSchema, type NativeCodingEngineId } from "./domain.js";

// Private Micos (specs/private-mico/spec.md): every part of their content lives in Desktop's
// encrypted store on one PC. The cloud never receives their settings, conversations or notes;
// these identifiers exist only on that PC and must never appear in a request to a server.

export const PRIVATE_MICO_ID = /^pmico_[a-f0-9]{32}$/;
export const PRIVATE_CONVERSATION_ID = /^pconv_[a-f0-9]{32}$/;
export const PRIVATE_MESSAGE_ID = /^pmsg_[a-f0-9]{32}$/;
/** A local MCP server configured on this PC for Private Micos. */
export const PRIVATE_MCP_SERVER_ID = /^pmcp_[a-f0-9]{32}$/;
/** Any private identifier inside a longer string (paths, URLs, JSON). */
const PRIVATE_REFERENCE = /p(?:mico|conv|msg|mcp)_[a-f0-9]{32}/;

export const PRIVATE_MESSAGE_MAX_LENGTH = 100_000;
export const PRIVATE_NOTE_MAX_LENGTH = 64_000;
export const PRIVATE_NOTE_PATH_MAX_LENGTH = 200;
/** A move from the cloud carries at most this many messages and notes. */
export const PRIVATE_IMPORT_MAX_MESSAGES = 5_000;
export const PRIVATE_IMPORT_MAX_NOTES = 500;
export const PRIVATE_EXPORT_PASSPHRASE_MIN_LENGTH = 8;

export function isPrivateMicoId(value: unknown): value is string {
  return typeof value === "string" && PRIVATE_MICO_ID.test(value);
}

/**
 * True when `value` names a Private Mico, conversation or message anywhere inside it. Bounded:
 * a value too deep or too large to scan counts as a reference, so a caller refuses it.
 */
export function referencesPrivateMico(value: unknown, budget = { nodes: 200_000 }, depth = 0): boolean {
  if (--budget.nodes < 0 || depth > 64) return true;
  if (typeof value === "string") return PRIVATE_REFERENCE.test(value);
  if (!value || typeof value !== "object") return false;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false;
  if (typeof Blob !== "undefined" && value instanceof Blob) return false;
  if (Array.isArray(value)) return value.some((item) => referencesPrivateMico(item, budget, depth + 1));
  for (const [key, item] of Object.entries(value)) {
    if (PRIVATE_REFERENCE.test(key) || referencesPrivateMico(item, budget, depth + 1)) return true;
  }
  return false;
}

export const PrivateMicoIdSchema = z.string().regex(PRIVATE_MICO_ID);
export const PrivateConversationIdSchema = z.string().regex(PRIVATE_CONVERSATION_ID);
export const PrivateMcpServerIdSchema = z.string().regex(PRIVATE_MCP_SERVER_ID);

/** Providers a Private Mico may call with the person's own key, straight from this PC. */
export const PRIVATE_MICO_KEY_PROVIDERS = ["anthropic", "openai", "openrouter", "openai-compatible"] as const;
export const PrivateMicoKeyProviderSchema = z.enum(PRIVATE_MICO_KEY_PROVIDERS);
export type PrivateMicoKeyProvider = z.infer<typeof PrivateMicoKeyProviderSchema>;

/** HTTPS anywhere, or plain HTTP only on this PC (Ollama, LM Studio). */
export function privateEndpointAllowed(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export function privateEndpointIsLoopback(value: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * Where a Private Mico's model runs. Every choice but one is on this PC or the person's own
 * account with a provider: a CLI signed in here, a model served by Desktop, or the person's own
 * key. `credits` would send each model call through the Mycellios cloud; it runs only after the
 * person allowed it for that Mico in Desktop's own dialog (`setCredits`).
 */
export const PrivateMicoEngineSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("native"),
    engine: NativeCodingEngineSchema,
    modelId: z.string().trim().min(1).max(200).nullable().default(null),
  }),
  z.strictObject({
    kind: z.literal("device"),
    modelId: z.string().refine(isDeviceModelId, "Unknown local model"),
  }),
  z
    .strictObject({
      kind: z.literal("key"),
      provider: PrivateMicoKeyProviderSchema,
      modelId: z.string().trim().min(1).max(200),
      baseUrl: z.string().max(2048).refine(privateEndpointAllowed, "Use HTTPS, or HTTP on this PC").optional(),
    })
    .refine((value) => value.provider !== "openai-compatible" || Boolean(value.baseUrl), {
      message: "A compatible endpoint needs its address",
    }),
  /** A model of the account's Mycellios Credits catalog, called through the cloud. */
  z.strictObject({ kind: z.literal("credits"), modelId: z.string().trim().min(1).max(200) }),
]);
export type PrivateMicoEngine = z.infer<typeof PrivateMicoEngineSchema>;

const name = z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH);
const instructions = z.string().max(BOT_INSTRUCTIONS_MAX_LENGTH);

export const PrivateMicoCreateSchema = z.strictObject({
  name,
  instructions: instructions.default(""),
  engine: PrivateMicoEngineSchema,
});
export type PrivateMicoCreate = z.input<typeof PrivateMicoCreateSchema>;

/** Local MCP servers one Private Mico may use; each one is enabled explicitly. */
export const PRIVATE_MICO_MAX_MCP_SERVERS = 16;

export const PrivateMicoUpdateSchema = z.strictObject({
  id: PrivateMicoIdSchema,
  /** The revision the person edited, so a save never overwrites a newer change. */
  expectedRevision: z.number().int().positive(),
  name: name.optional(),
  instructions: instructions.optional(),
  engine: PrivateMicoEngineSchema.optional(),
  mcpServerIds: z.array(PrivateMcpServerIdSchema).max(PRIVATE_MICO_MAX_MCP_SERVERS).optional(),
});
export type PrivateMicoUpdate = z.input<typeof PrivateMicoUpdateSchema>;

export interface PrivateMico {
  id: string;
  name: string;
  instructions: string;
  engine: PrivateMicoEngine;
  /** Local MCP servers this Mico may use (enabled one by one). */
  mcpServerIds: string[];
  /** When the person allowed Credits in Desktop's dialog; null while not allowed. */
  creditsAllowedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface PrivateConversation {
  id: string;
  micoId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
}

export interface PrivateMessage {
  id: string;
  conversationId: string;
  seq: number;
  role: "user" | "assistant";
  text: string;
  /** Files copied into the Mico's own folder on this PC; never uploaded. */
  attachments?: PrivateAttachment[];
  createdAt: string;
  /** The answer ended before it finished: stopped by the person or failed. */
  incomplete?: true;
}

const notePath = z
  .string()
  .trim()
  .min(1)
  .max(PRIVATE_NOTE_PATH_MAX_LENGTH)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.includes("\0") &&
      value.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    "Invalid note name",
  );

export const PrivateNoteSchema = z.strictObject({
  micoId: PrivateMicoIdSchema,
  path: notePath,
  content: z.string().max(PRIVATE_NOTE_MAX_LENGTH),
});
export const PrivateNoteTargetSchema = z.strictObject({ micoId: PrivateMicoIdSchema, path: notePath });

export interface PrivateNote {
  path: string;
  content: string;
  updatedAt: string;
}

export const PrivateMessagesInputSchema = z.strictObject({
  conversationId: PrivateConversationIdSchema,
  afterSeq: z.number().int().min(0).optional(),
});

/**
 * Attachments of Private chats: the same types and size as the normal chat, picked in Desktop's
 * own file dialog and copied into `attachments/` inside the Mico's folder.
 */
export const PRIVATE_ATTACHMENT_EXTENSIONS: Readonly<Record<string, AttachmentMimeType>> = Object.freeze({
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "video/mp4",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", markdown: "text/markdown",
  csv: "text/csv", html: "text/html", htm: "text/html", json: "application/json", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
});
export const PRIVATE_ATTACHMENT_DIR = "attachments";
/** One file directly inside the Mico folder's attachments directory. */
export const PrivateAttachmentPathSchema = z
  .string()
  .max(260)
  .regex(/^attachments\/[^/\\\0:*?"<>|]{1,200}$/)
  .refine((value) => !/^attachments\/\.*$/.test(value), "Invalid attachment");

export interface PrivateAttachment {
  /** Relative to the Mico's folder, such as `attachments/report.pdf`. */
  path: string;
  name: string;
  mimeType: AttachmentMimeType;
  bytes: number;
}

/** The normal chat's type for a file name, or undefined when the chat does not accept it. */
export function privateAttachmentMimeType(fileName: string): AttachmentMimeType | undefined {
  const extension = /\.([a-z0-9]{1,10})$/i.exec(fileName)?.[1]?.toLowerCase();
  const type = extension && Object.hasOwn(PRIVATE_ATTACHMENT_EXTENSIONS, extension) ? PRIVATE_ATTACHMENT_EXTENSIONS[extension] : undefined;
  return type && (ATTACHMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(type) ? type : undefined;
}

export const PrivateSendSchema = z
  .strictObject({
    conversationId: PrivateConversationIdSchema,
    text: z.string().trim().max(PRIVATE_MESSAGE_MAX_LENGTH),
    /** Chosen once per message by the renderer, so a repeated send stores it once. */
    clientId: z.string().uuid(),
    /** Files `attach` already copied into this Mico's folder. */
    attachments: z.array(PrivateAttachmentPathSchema).max(ATTACHMENT_MAX_COUNT).optional(),
  })
  .refine((value) => value.text.length > 0 || Boolean(value.attachments?.length), { message: "Write a message" });
export type PrivateSend = z.input<typeof PrivateSendSchema>;

export const PrivateKeySchema = z.strictObject({
  provider: PrivateMicoKeyProviderSchema,
  key: z.string().trim().min(1).max(4096),
});

export const PrivateCreditsSchema = z.strictObject({ id: PrivateMicoIdSchema, allowed: z.boolean() });

/** One model of the account's Mycellios Credits catalog, as the Private Mico picker lists it. */
export interface PrivateCreditModel {
  id: string;
  label: string;
}

/**
 * A local stdio MCP server the owner set up on this PC for Private Micos. Its command runs here
 * with these arguments; environment values may hold credentials and never return to the page.
 */
export const PRIVATE_MCP_MAX_ARGS = 64;
export const PRIVATE_MCP_MAX_ENV = 32;
export const PRIVATE_MCP_MAX_SERVERS = 32;
export const PrivateMcpServerInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  command: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine((value) => !/[\0\r\n]/.test(value), "Invalid command"),
  args: z
    .array(z.string().max(4096).refine((value) => !/[\0\r\n]/.test(value), "Invalid argument"))
    .max(PRIVATE_MCP_MAX_ARGS)
    .default([]),
  env: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), z.string().max(8192).refine((value) => !value.includes("\0"), "Invalid value"))
    .refine((value) => Object.keys(value).length <= PRIVATE_MCP_MAX_ENV, "Too many variables")
    .default({}),
});
export type PrivateMcpServerInput = z.input<typeof PrivateMcpServerInputSchema>;

/** What the page sees of a local MCP server: credentials in arguments hidden, values never shown. */
export interface PrivateMcpServer {
  id: string;
  name: string;
  command: string;
  args: string[];
  envNames: string[];
  createdAt: string;
}

const passphrase = z.string().min(PRIVATE_EXPORT_PASSPHRASE_MIN_LENGTH).max(1024);
export const PrivateExportSchema = z.strictObject({ id: PrivateMicoIdSchema, passphrase });
export const PrivateImportFileSchema = z.strictObject({ passphrase });

/**
 * A cloud Mico's content as the renderer read it from the cloud, to be kept on this PC. The
 * renderer removes the cloud copy only after this PC stored and read back its private copy.
 */
export const PrivateCloudImportSchema = z.strictObject({
  name,
  instructions: instructions.default(""),
  engine: PrivateMicoEngineSchema,
  notes: z
    .array(z.strictObject({ path: notePath, content: z.string().max(PRIVATE_NOTE_MAX_LENGTH) }))
    .max(PRIVATE_IMPORT_MAX_NOTES)
    .default([]),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(PRIVATE_MESSAGE_MAX_LENGTH),
        createdAt: z.string().max(64),
      }),
    )
    .max(PRIVATE_IMPORT_MAX_MESSAGES)
    .default([]),
});
export type PrivateCloudImport = z.input<typeof PrivateCloudImportSchema>;

/** Every part of one Private Mico, as its encrypted backup file holds it. */
export const PrivateMicoArchiveSchema = z.strictObject({
  name,
  instructions,
  engine: PrivateMicoEngineSchema,
  notes: z
    .array(z.strictObject({ path: notePath, content: z.string().max(PRIVATE_NOTE_MAX_LENGTH) }))
    .max(PRIVATE_IMPORT_MAX_NOTES),
  conversations: z
    .array(
      z.strictObject({
        title: z.string().max(200),
        createdAt: z.string().max(64),
        messages: z
          .array(
            z.strictObject({
              role: z.enum(["user", "assistant"]),
              text: z.string().max(PRIVATE_MESSAGE_MAX_LENGTH),
              createdAt: z.string().max(64),
              incomplete: z.literal(true).optional(),
            }),
          )
          .max(PRIVATE_IMPORT_MAX_MESSAGES),
      }),
    )
    .max(1_000),
});
export type PrivateMicoArchive = z.infer<typeof PrivateMicoArchiveSchema>;

/** What the cloud receives when the person confirmed moving a Private Mico there. */
export interface PrivateCloudCopy {
  name: string;
  instructions: string;
  notes: Array<{ path: string; content: string }>;
  conversations: Array<{ title: string; messages: Array<{ role: "user" | "assistant"; text: string; createdAt: string }> }>;
}

export type PrivateMicoEvent =
  | { type: "message"; message: PrivateMessage }
  /** The answer written so far; each event replaces the previous one. */
  | { type: "draft"; conversationId: string; text: string }
  /** A short tool or engine activity line, never tool output. */
  | { type: "activity"; conversationId: string; text: string }
  | {
      type: "state";
      conversationId: string;
      state: "queued" | "running" | "idle";
      /** Messages waiting behind the running one. */
      waiting: number;
      error?: string;
    }
  /** Private Micos or their conversations changed; read them again. */
  | { type: "changed" };

export type PrivateMicosStatus =
  | { available: true }
  /** signed-out: no account on this PC; unsupported: this Desktop lacks the local database. */
  | { available: false; reason: "signed-out" | "unsupported" | "locked" };

export interface PrivateMicoEngineOptions {
  /** CLIs installed and signed in on this PC. */
  native: NativeCodingEngineId[];
  /** Models installed for Desktop's own local server. */
  device: Array<{ id: string; label: string }>;
  /** Providers with a key saved on this PC (the keys themselves never leave native main). */
  keys: PrivateMicoKeyProvider[];
  /** Whether this Desktop can make Credit model calls for Private Micos (the server may still refuse). */
  credits: boolean;
}

/** Desktop main frame only (specs/private-mico/spec.md). Absent in browsers and older releases. */
export interface PrivateMicosBridge {
  status(): Promise<PrivateMicosStatus>;
  list(): Promise<PrivateMico[]>;
  create(input: PrivateMicoCreate): Promise<PrivateMico>;
  update(input: PrivateMicoUpdate): Promise<PrivateMico>;
  /** Asks for native confirmation; false when the person declined. */
  remove(id: string): Promise<boolean>;
  conversations(micoId: string): Promise<PrivateConversation[]>;
  createConversation(micoId: string): Promise<PrivateConversation>;
  messages(input: { conversationId: string; afterSeq?: number }): Promise<PrivateMessage[]>;
  send(input: PrivateSend): Promise<PrivateMessage>;
  /** Desktop's own file dialog; copies the chosen files into the Mico's folder. Empty when cancelled. */
  attach(conversationId: string): Promise<PrivateAttachment[]>;
  stop(conversationId: string): Promise<void>;
  notes(micoId: string): Promise<PrivateNote[]>;
  saveNote(input: { micoId: string; path: string; content: string }): Promise<PrivateNote>;
  removeNote(input: { micoId: string; path: string }): Promise<void>;
  engines(): Promise<PrivateMicoEngineOptions>;
  setKey(input: { provider: PrivateMicoKeyProvider; key: string }): Promise<void>;
  removeKey(provider: PrivateMicoKeyProvider): Promise<void>;
  /** Allowing asks in Desktop's own dialog first; false when the person declined. */
  setCredits(input: { id: string; allowed: boolean }): Promise<boolean>;
  /** The account's Credits models, read only for a Mico that allowed Credits. */
  creditModels(micoId: string): Promise<PrivateCreditModel[]>;
  mcpServers(): Promise<PrivateMcpServer[]>;
  /** Desktop shows the command in its own dialog first; null when the person declined. */
  addMcpServer(input: PrivateMcpServerInput): Promise<PrivateMcpServer | null>;
  /** Removes the server and disables it for every Private Mico. */
  removeMcpServer(id: string): Promise<void>;
  /** Writes an encrypted file chosen in a native save dialog; false when cancelled. */
  exportFile(input: { id: string; passphrase: string }): Promise<boolean>;
  /** Reads an encrypted file chosen in a native open dialog; null when cancelled. */
  importFile(input: { passphrase: string }): Promise<PrivateMico | null>;
  importFromCloud(input: PrivateCloudImport): Promise<PrivateMico>;
  /** Native confirmation first; returns the content to upload, or null when declined. */
  prepareCloudMove(id: string): Promise<PrivateCloudCopy | null>;
  /** Removes the private copy once the cloud copy exists. */
  finishCloudMove(id: string): Promise<void>;
  onEvent(listener: (event: PrivateMicoEvent) => void): () => void;
  /** The account signed out: every Private Mico on this PC is deleted. */
  signedOut(): Promise<void>;
}
