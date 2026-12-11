import * as z from "zod";
import { HostedWebDbRules } from "./hosted-web-db.js";

export const HOSTED_WEB_LIMITS = {
  files: 100,
  fileBytes: 1024 * 1024,
  totalBytes: 4 * 1024 * 1024,
  sites: 20,
  revisions: 100,
} as const;
export const HostedWebSlug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/);
/**
 * Optional browser rights an owner grants one frozen revision. Absent means none;
 * the sandbox still never gains same-origin, forms, popups or navigation.
 */
// Screen capture is deliberately absent: Chromium rejects getDisplayMedia from the
// opaque origin this sandbox requires, and allow-same-origin is never granted.
// `storage` changes no header: it enables the host's per-user data bridge.
// `files` (large per-user files) stays unavailable unless the operator enables it.
// `user` lets the page ask who is viewing: owner or not, the viewer's role, an opaque per-app
// id and the display names of people with access. Public-only visitors get `null`.
// `connectors` calls the viewer's own connected MCP/Composio tools listed in the bundle's
// `connectors` allowlist; `model` asks the deployment's default model, billed to the viewer.
// Both stay unavailable unless the operator enables them (specs/hosted-web-platform phase 6).
// New names go last: the canonical order keeps every existing bundle's digest.
// `db` gives documents and collections shared per app and Space, guarded by the bundle's `dbRules`.
// `self` lets a viewer with `interact` or more save a regenerated page as a new live revision;
// viewers without it get `null` and render a read-only page. `room` adds short-lived presence`n// and text among the people viewing one app (off by default).
export const HOSTED_WEB_CAPABILITIES = [
  "downloads",
  "storage",
  "files",
  "user",
  "db",
  "connectors",
  "model",
  "self",
  "room",
  "assets",
  "video",
] as const;
// `video` records a narrated demo of a public website through the Credit-billed recorder: the host
// asks the viewer for a price card per recording and the server keeps the purchase key.
export const HostedWebCapability = z.enum(HOSTED_WEB_CAPABILITIES);
export type HostedWebCapability = z.infer<typeof HostedWebCapability>;
/**
 * Page ↔ host messages (specs/hosted-web-platform/spec.md, Page API). The host-served runtime
 * (`_mycellios/runtime.js`, relative to the page) wraps them; raw messages stay accepted.
 * `mycellios.use` `{ type, id, name }` is answered `{ type, id, ok, available }`, or first
 * `{ type, id, state: "asking" }` while the host asks the viewer for consent.
 */
export const HOSTED_WEB_STORAGE_MESSAGE = "mycellios.storage";
export const HOSTED_WEB_USE_MESSAGE = "mycellios.use";
export const HOSTED_WEB_RUNTIME_DIR = "_mycellios";
export const HOSTED_WEB_RUNTIME_PATH = `${HOSTED_WEB_RUNTIME_DIR}/runtime.js`;
/** Capabilities the viewer must accept in the host before a page first uses them. */
export const HOSTED_WEB_CONSENT_CAPABILITIES = ["storage", "files"] as const satisfies readonly HostedWebCapability[];
/**
 * Connector tools an app may call (phase 6), frozen into the revision: `mcp:<slug>` names the
 * viewer's own MCP server with that slug, `composio:<toolkit>` their Composio connection.
 */
export const HOSTED_WEB_CONNECTOR_LIMITS = {
  servers: 8,
  toolsPerServer: 32,
  inputBytes: 64 * 1024,
  outputBytes: 256 * 1024,
  timeoutMs: 30_000,
  callsPerMinute: 30,
  concurrent: 4,
} as const;
export const HostedWebConnectorServer = z
  .string()
  .regex(/^(?:mcp|composio):[a-z0-9][a-z0-9_-]{0,63}$/);
export const HostedWebConnectorTool = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
export const HostedWebConnectorGrant = z
  .object({
    server: HostedWebConnectorServer,
    tools: z.array(HostedWebConnectorTool).min(1).max(HOSTED_WEB_CONNECTOR_LIMITS.toolsPerServer),
  })
  .strict();
export type HostedWebConnectorGrant = z.infer<typeof HostedWebConnectorGrant>;
export const HostedWebConnectorAllowlist = z
  .array(HostedWebConnectorGrant)
  .min(1)
  .max(HOSTED_WEB_CONNECTOR_LIMITS.servers);
export const HostedWebBundle = z
  .object({
    capabilities: z
      .array(HostedWebCapability)
      .max(HOSTED_WEB_CAPABILITIES.length)
      .optional(),
    /**
     * The author's `db` rules (hosted-web-db.ts), frozen with the revision like capabilities.
     * Only with `db` declared; absent means the defaults. Kept before `files` in the canonical
     * bundle and omitted when absent, so existing bundles keep their digest.
     */
    dbRules: HostedWebDbRules.optional(),
    /** Required with `connectors` and refused without it; never empty. */
    connectors: HostedWebConnectorAllowlist.optional(),
    files: z
      .array(
        z
          .object({
            path: z.string().min(1).max(240),
            base64: z.string().max(1_398_104),
          })
          .strict(),
      )
      .min(1)
      .max(HOSTED_WEB_LIMITS.files),
  })
  .strict();
/**
 * Who may open an app (specs/hosted-web-platform/spec.md, Sharing and roles): only its owner
 * (`private`, the default), everyone in its Space (`space`, at `spaceRole`), chosen Space
 * members (`people`, each with a role) or anyone (`public`, the published revision's public
 * URL). Publishing a revision never changes the visibility.
 */
export const HOSTED_WEB_VISIBILITIES = ["private", "space", "people", "public"] as const;
export const HostedWebVisibility = z.enum(HOSTED_WEB_VISIBILITIES);
export type HostedWebVisibility = z.infer<typeof HostedWebVisibility>;
/** Roles a person can be given; the owner is implicit. `view` < `interact` < `edit` < `owner`. */
export const HOSTED_WEB_MEMBER_ROLES = ["view", "interact", "edit"] as const;
export const HostedWebMemberRole = z.enum(HOSTED_WEB_MEMBER_ROLES);
export type HostedWebMemberRole = z.infer<typeof HostedWebMemberRole>;
export const HOSTED_WEB_ROLES = [...HOSTED_WEB_MEMBER_ROLES, "owner"] as const;
export const HostedWebRole = z.enum(HOSTED_WEB_ROLES);
export type HostedWebRole = z.infer<typeof HostedWebRole>;
/** Whether `role` reaches at least `minimum`; no role reaches nothing. */
export function hostedWebRoleAtLeast(
  role: HostedWebRole | null | undefined,
  minimum: HostedWebRole,
): boolean {
  return role != null && HOSTED_WEB_ROLES.indexOf(role) >= HOSTED_WEB_ROLES.indexOf(minimum);
}
/** The higher of two roles. */
export function hostedWebMaxRole<T extends HostedWebRole | null>(a: T, b: T): T {
  if (a == null) return b;
  if (b == null) return a;
  return HOSTED_WEB_ROLES.indexOf(a) >= HOSTED_WEB_ROLES.indexOf(b) ? a : b;
}
/** At most this many people per app, like the Space member ceiling. */
export const HOSTED_WEB_MEMBER_LIMIT = 100;
export const HostedWebSharingPerson = z.object({
  userId: z.string().min(1),
  name: z.string(),
  role: HostedWebMemberRole.nullable(),
});
export type HostedWebSharingPerson = z.infer<typeof HostedWebSharingPerson>;
/** The owner's view of who an app is shared with, and the Space members it can be shared with. */
export const HostedWebSharing = z.object({
  id: z.string(),
  visibility: HostedWebVisibility,
  spaceRole: HostedWebMemberRole,
  /** False in a Personal Space: only `private` and `public` apply there. */
  spaceShared: z.boolean(),
  /** Every other member of the app's Space; `role` is null for people it is not shared with. */
  people: z.array(HostedWebSharingPerson).max(HOSTED_WEB_MEMBER_LIMIT),
});
export type HostedWebSharing = z.infer<typeof HostedWebSharing>;
export const HostedWebSharingSet = z
  .object({
    id: z.string().uuid(),
    visibility: HostedWebVisibility,
    spaceRole: HostedWebMemberRole.default("view"),
    members: z
      .array(z.object({ userId: z.string().min(1), role: HostedWebMemberRole }).strict())
      .max(HOSTED_WEB_MEMBER_LIMIT),
  })
  .strict()
  .refine(
    (input) => new Set(input.members.map((member) => member.userId)).size === input.members.length,
    { message: "Each person appears once." },
  );
export type HostedWebSharingSet = z.infer<typeof HostedWebSharingSet>;
/**
 * What the `user` capability answers for the viewer of one app. `id` is opaque, stable per
 * (app, person) and never the account id; the whole answer is null for public-only visitors.
 */
export const HostedWebViewer = z.object({
  isOwner: z.boolean(),
  role: HostedWebRole,
  id: z.string(),
});
export type HostedWebViewer = z.infer<typeof HostedWebViewer>;
export const HOSTED_WEB_PROFILE_LIMIT = 50;
/** An opaque per-app person id: 32 lowercase hex characters. */
export const HostedWebPersonId = z.string().regex(/^[0-9a-f]{32}$/);
export const HostedWebViewerInput = z.object({ id: z.string().uuid(), preview: z.boolean() }).strict();
export const HostedWebProfilesInput = z
  .object({
    id: z.string().uuid(),
    preview: z.boolean(),
    ids: z.array(HostedWebPersonId).max(HOSTED_WEB_PROFILE_LIMIT),
  })
  .strict();
/** Display names only, and only for people who currently have access to the app. */
export const HostedWebProfiles = z.object({
  profiles: z.array(z.object({ id: HostedWebPersonId, name: z.string() })),
});
export type HostedWebProfiles = z.infer<typeof HostedWebProfiles>;
export const HOSTED_WEB_COVER_FILES = {"image/png":"mycellios-cover.png","image/jpeg":"mycellios-cover.jpg","image/webp":"mycellios-cover.webp"} as const;
export const HostedWebCard = z.object({
  id: z.string(),
  slug: HostedWebSlug,
  title: z.string(),
  summary: z.string(),
  published: z.boolean(),
  revision: z.number().int(),
  views: z.number().int().nonnegative(),
  recentViews: z.number().int().nonnegative(),
  pinned: z.boolean(),
  owned: z.boolean(),
  updatedAt: z.string(),
  forkedFrom: z.string().nullable(),
  coverPath:z.enum(["mycellios-cover.png","mycellios-cover.jpg","mycellios-cover.webp"]).nullable().optional(),
  coverRevisionId:z.string().uuid().nullable().optional(),
  capabilities: z.array(HostedWebCapability).optional(),
  /** The viewer's role; absent from servers before sharing. */
  role: HostedWebRole.optional(),
  /** Who may open the app: for its owner and editors, otherwise only `public` or absent. */
  visibility: HostedWebVisibility.optional(),
});
export const HostedWebDraft = z.object({
  id: z.string(),
  slug: HostedWebSlug,
  title: z.string(),
  summary: z.string(),
  bundle: HostedWebBundle,
  version: z.number().int().positive(),
  published: z.boolean(),
  /** `owner`, or `edit` for a person the owner lets edit and publish. */
  role: HostedWebRole.optional(),
  visibility: HostedWebVisibility.optional(),
});
export const HostedWebAgent = z.object({
  botId: z.string(),
  threadId: z.string(),
  name: z.string(),
  color: z.string().nullable(),
});
export type HostedWebAgent = z.infer<typeof HostedWebAgent>;

/**
 * A transient sign that a Mico is reading or writing an app draft, published by the
 * server only while it runs app_read/app_write. Never stored; never carries content.
 * A frame without botId is a liveness heartbeat.
 */
export const HostedWebPresence = z.object({
  siteId: z.string(),
  at: z.string(),
  botId: z.string().optional(),
  runId: z.string().optional(),
  path: z.string().max(512).nullable().optional(),
  phase: z.enum(["reading", "writing"]).optional(),
  target: z
    .object({ kind: z.enum(["selector", "file"]), value: z.string().max(512) })
    .optional(),
});
export type HostedWebPresence = z.infer<typeof HostedWebPresence>;

/** Micos with work on an app's delegation tree right now, from real run states. */
export const HostedWebTeamMember = z.object({
  botId: z.string(),
  name: z.string(),
  color: z.string().nullable(),
  state: z.enum(["running", "queued"]),
});
export type HostedWebTeamMember = z.infer<typeof HostedWebTeamMember>;
export const HostedWebTeam = z.object({ members: z.array(HostedWebTeamMember) });
export type HostedWebTeam = z.infer<typeof HostedWebTeam>;
export const HostedWebSave = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
    slug: HostedWebSlug,
    title: z.string().trim().min(1).max(80),
    summary: z.string().trim().max(240),
    bundle: HostedWebBundle,
  })
  .strict();
/**
 * Per-user app data, reached only through the Hifa Store host bridge. The app never
 * sees the session or user: the host scopes every call to (app, user, Space).
 */
export const HOSTED_WEB_DATA_LIMITS = {
  keys: 1000,
  valueBytes: 1024 * 1024,
  totalBytes: 5 * 1024 * 1024,
  listPage: 200,
} as const;
export const HostedWebDataKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.:/-]+$/);
const dataTarget = { id: z.string().uuid(), preview: z.boolean() };
export const HostedWebDataGet = z.object({ ...dataTarget, key: HostedWebDataKey }).strict();
export const HostedWebDataSet = z
  .object({ ...dataTarget, key: HostedWebDataKey, value: z.json() })
  .strict();
export const HostedWebDataList = z
  .object({ ...dataTarget, prefix: z.string().max(200).regex(/^[A-Za-z0-9_.:/-]*$/).default("") })
  .strict();
export const HostedWebDataEntry = z.object({
  key: HostedWebDataKey,
  bytes: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export const HostedWebDataUsage = z.object({
  keys: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
/**
 * Large per-user files for apps (videos, images). Off by default: the operator must
 * set MYCELLIOS_HOSTED_WEB_FILES_ENABLED=true and configure object storage.
 */
export const HOSTED_WEB_FILE_DEFAULTS = {
  fileBytes: 25 * 1024 * 1024,
  quotaBytes: 250 * 1024 * 1024,
  files: 200,
} as const;
const fileTarget = { id: z.string().uuid(), preview: z.boolean() };
export const HostedWebFileName = HostedWebDataKey;
export const HostedWebFileRef = z.object({ ...fileTarget, name: HostedWebFileName }).strict();
export const HostedWebFilePut = z
  .object({
    ...fileTarget,
    name: HostedWebFileName,
    mimeType: z.string().max(120).regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i),
    // Hard ceiling; the server applies the smaller configured per-file limit.
    contentBase64: z.string().max(Math.ceil((HOSTED_WEB_FILE_DEFAULTS.fileBytes * 4) / 3) + 4),
  })
  .strict();
export const HostedWebFileEntry = z.object({
  name: HostedWebFileName,
  mimeType: z.string(),
  bytes: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export const HostedWebFilesStatus = z.object({
  available: z.boolean(),
  fileBytes: z.number().int().nonnegative(),
  quotaBytes: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
});
export const HostedWebFilesUsage = z.object({
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
const capabilityTarget = { id: z.string().uuid(), preview: z.boolean() };
export const HostedWebCapabilityTarget = z.object(capabilityTarget).strict();
/** Why a `connectors` or `model` call was refused; the page receives only this code. */
export const HOSTED_WEB_CALL_ERRORS = [
  "unavailable",
  "not_allowed",
  "not_connected",
  "rate_limited",
  "too_large",
  "timeout",
  "failed",
  "allowance_exhausted",
  "insufficient_credits",
  "invalid",
  "not_found",
] as const;
export type HostedWebCallError = (typeof HOSTED_WEB_CALL_ERRORS)[number];
export const HostedWebCallResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.json() }),
  z.object({ ok: z.literal(false), error: z.enum(HOSTED_WEB_CALL_ERRORS), message: z.string() }),
]);
export type HostedWebCallResult = z.infer<typeof HostedWebCallResult>;
export const HostedWebCapabilityStatus = z.object({ available: z.boolean() });
export const HostedWebConnectorDescribeInput = z
  .object({ ...capabilityTarget, server: HostedWebConnectorServer })
  .strict();
/** One allowlisted server as the host's consent prompt shows it; `readOnly` null when unknown. */
export const HostedWebConnectorDescription = z.object({
  server: HostedWebConnectorServer,
  name: z.string(),
  connected: z.boolean(),
  tools: z.array(z.object({ name: HostedWebConnectorTool, readOnly: z.boolean().nullable() })),
});
export type HostedWebConnectorDescription = z.infer<typeof HostedWebConnectorDescription>;
export const HostedWebConnectorCall = z
  .object({
    ...capabilityTarget,
    server: HostedWebConnectorServer,
    tool: HostedWebConnectorTool,
    input: z.record(z.string(), z.json()),
  })
  .strict();
/** `model`: the default model only, bounded both ways, at most this per person and app per UTC day. */
export const HOSTED_WEB_MODEL_LIMITS = {
  inputChars: 32_000,
  messages: 40,
  outputTokens: 2048,
  outputChars: 32_000,
  timeoutMs: 90_000,
  asksPerMinute: 10,
  dailyAllowanceMicros: 1_000_000,
} as const;
const modelMessage = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(HOSTED_WEB_MODEL_LIMITS.inputChars),
  })
  .strict();
export const HostedWebModelInput = z
  .union([
    z.string().trim().min(1).max(HOSTED_WEB_MODEL_LIMITS.inputChars),
    z.array(modelMessage).min(1).max(HOSTED_WEB_MODEL_LIMITS.messages),
  ])
  .refine(
    (input) =>
      typeof input === "string" ||
      (input.at(-1)?.role === "user" &&
        input.reduce((total, message) => total + message.content.length, 0) <=
          HOSTED_WEB_MODEL_LIMITS.inputChars),
    { message: "End with a user message within the input limit." },
  );
export type HostedWebModelInput = z.infer<typeof HostedWebModelInput>;
export const HostedWebModelAsk = z.object({ ...capabilityTarget, input: HostedWebModelInput }).strict();
export const HostedWebModelStatus = z.object({
  available: z.boolean(),
  /** What the viewer may still spend on this app today, in Credit microunits. */
  allowanceLeftMicros: z.number().int().nonnegative(),
});
/**
 * `video`: a narrated demo of a public website, recorded by the Mycellios recorder and paid from
 * the viewer's own Credits. The page asks for a price and for a recording; the host shows the
 * price card and the server keeps the purchase key, so the page never chooses or sees it.
 */
export const HOSTED_WEB_VIDEO_LIMITS = {
  /** The screenplay as the page sends it (the Mico tool's own JSON shape). */
  screenplayChars: 100_000,
  /** Recordings a person keeps unreleased per app. */
  recordings: 3,
  quotesPerMinute: 12,
  startsPerMinute: 4,
  readsPerMinute: 120,
  filesPerMinute: 6,
  /** The recorder's own ceiling, until the service says otherwise. */
  maxSeconds: 180,
  /** A purchase whose answer is missing keeps being read this long before it counts as not sent. */
  graceMs: 3 * 60_000,
  /** The service keeps a finished job 24 h; the saved record goes shortly after. */
  retentionMs: 25 * 60 * 60_000,
} as const;
export const HostedWebVideoQuote = z
  .object({ ...capabilityTarget, screenplay: z.string().min(2).max(HOSTED_WEB_VIDEO_LIMITS.screenplayChars) })
  .strict();
export const HostedWebVideoStart = z
  .object({
    ...capabilityTarget,
    screenplay: z.string().min(2).max(HOSTED_WEB_VIDEO_LIMITS.screenplayChars),
    quoteToken: z.string().min(1).max(2048),
    /** From the quote the viewer saw; the server clamps it to what it can still be. */
    expiresAt: z.number().int().nonnegative(),
  })
  .strict();
export const HostedWebVideoRef = z.object({ ...capabilityTarget, recording: z.string().uuid() }).strict();
export const HostedWebVideoStatus = z.object({
  available: z.boolean(),
  maxSeconds: z.number().int().positive(),
  serviceFeeBasisPoints: z.number().int().nonnegative(),
});
export type HostedWebVideoStatus = z.infer<typeof HostedWebVideoStatus>;
export const HOSTED_WEB_VIDEO_STATUSES = ["recording", "ready", "failed", "not_started"] as const;
/** `self`: a viewer with `interact` or more replaces the page's files as a new live revision. */
export const HOSTED_WEB_SELF_LIMITS = {
  files: 100,
  fileBytes: 1024 * 1024,
  totalBytes: 4 * 1024 * 1024,
  savesPerMinute: 12,
} as const;
const selfFile = z
  .object({
    path: z.string().min(1).max(240),
    /** UTF-8 text (HTML/CSS/JS/JSON/SVG) or raw bytes for assets; exactly one of them. */
    content: z.string().max(HOSTED_WEB_SELF_LIMITS.fileBytes).optional(),
    base64: z
      .string()
      .max(Math.ceil((HOSTED_WEB_SELF_LIMITS.fileBytes * 4) / 3) + 4)
      .optional(),
  })
  .strict()
  .refine((file) => (file.content === undefined) !== (file.base64 === undefined), {
    message: "Send content or base64, once.",
  });
export const HostedWebSelfFile = selfFile;
export type HostedWebSelfFile = z.infer<typeof HostedWebSelfFile>;
/**
 * The page does not choose its base: the host bridge supplies the revision it rendered, so a
 * stale page is refused with CONFLICT instead of overwriting a newer one.
 */
export const HostedWebSelfSave = z
  .object({
    id: z.string().uuid(),
    baseRevision: z.number().int().positive(),
    files: z.array(HostedWebSelfFile).min(1).max(HOSTED_WEB_SELF_LIMITS.files),
  })
  .strict();
export type HostedWebSelfSave = z.infer<typeof HostedWebSelfSave>;
export const HostedWebSelfSaved = z.object({ revision: z.number().int().positive() });
export type HostedWebSelfSaved = z.infer<typeof HostedWebSelfSaved>;
/** `room`: ephemeral presence and text among the people viewing one app (off by default). */
export const HOSTED_WEB_ROOM_LIMITS = {
  messageChars: 500,
  messagesPerMinute: 12,
  pollMs: 3000,
  history: 50,
  ttlSeconds: 3600,
  presentSeconds: 15,
  sessions: 200,
} as const;
const roomSession = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
export const HostedWebRoomSession = z.object({ id: z.string().uuid(), session: roomSession }).strict();
export type HostedWebRoomSession = z.infer<typeof HostedWebRoomSession>;
export const HostedWebRoomPost = z
  .object({
    id: z.string().uuid(),
    session: roomSession,
    text: z.string().trim().min(1).max(HOSTED_WEB_ROOM_LIMITS.messageChars),
  })
  .strict();
export type HostedWebRoomPost = z.infer<typeof HostedWebRoomPost>;
export const HostedWebRoomPoll = z
  .object({
    id: z.string().uuid(),
    session: roomSession,
    /** Only messages newer than this ISO instant; absent returns the recent history. */
    after: z.string().datetime().optional(),
  })
  .strict();
export type HostedWebRoomPoll = z.infer<typeof HostedWebRoomPoll>;
export const HostedWebRoomMessage = z.object({
  id: z.string(),
  at: z.string(),
  role: z.enum(["view", "interact", "edit", "owner"]),
  text: z.string(),
});
export type HostedWebRoomMessage = z.infer<typeof HostedWebRoomMessage>;
export const HostedWebRoomState = z.object({
  messages: z.array(HostedWebRoomMessage),
  present: z.number().int().nonnegative(),
});
export type HostedWebRoomState = z.infer<typeof HostedWebRoomState>;
/** One private draft snapshot; restoring creates a new draft version. */
export const HostedWebSnapshot = z.object({
  id: z.string().uuid(),
  version: z.number().int().positive(),
  source: z.enum(["manual", "mico", "restore"]),
  title: z.string(),
  createdAt: z.string(),
  bytes: z.number().int().nonnegative(),
  current: z.boolean(),
});
export type HostedWebSnapshot = z.infer<typeof HostedWebSnapshot>;
export type HostedWebBundle = z.infer<typeof HostedWebBundle>;
export type HostedWebCard = z.infer<typeof HostedWebCard>;
export type HostedWebDraft = z.infer<typeof HostedWebDraft>;
