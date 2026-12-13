/**
 * X replies through the Mycellios browser extension (specs/composio-x-extension-parity, phase 2).
 * The extension's content script reads an x.com page the person already has open and its service
 * worker posts what it read to the Agent API, which hands it to the person's X Mico. The server
 * never calls the X API and nothing here acts on X. The extension is plain JavaScript and cannot
 * import this file, so a contract test feeds its real payloads through these parsers.
 */

/** The handle a reply must mention for the extension to arm its button. One constant, mirrored in the extension. */
export const BROWSER_X_HANDLE = "@mycellios";
/**
 * The stable marker of an X Mico: its idempotency key (`Bot.spawnKey`) starts with this. The key is
 * set when the template creates the Mico, is unique per Space and cannot be edited afterwards.
 */
export const X_AGENT_SPAWN_PREFIX = "template:x-replies:";
export const isXAgentSpawnKey = (key: string | null | undefined): boolean => typeof key === "string" && key.startsWith(X_AGENT_SPAWN_PREFIX);

type XAgentCandidate = { id: string; createdAt: string | Date; archivedAt?: string | Date | null; spawnKey?: string | null };
/**
 * The X Mico of one person when they have several: the oldest active one made from the template, ties
 * broken by id. The server and the app both use this rule, so the extension and Integrations always
 * name the same Mico.
 */
export function pickXAgent<T extends XAgentCandidate>(bots: readonly T[] | undefined): T | undefined {
  const time = (value: string | Date | undefined) => {
    const ms = value instanceof Date ? value.getTime() : Date.parse(value ?? "");
    return Number.isNaN(ms) ? 0 : ms;
  };
  return bots
    ?.filter((bot) => !bot.archivedAt && isXAgentSpawnKey(bot.spawnKey))
    .sort((a, b) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
}

/**
 * The deployment's shared Composio account no longer offers X (specs/composio-x-extension-parity, phase 3):
 * X replies go through the browser extension and a person's own Composio account brings its own apps. A
 * connection that already exists keeps working; only new ones are refused.
 */
export const isRetiredSharedXToolkit = (connectorId: string, slug: string): boolean =>
  connectorId === "composio" && slug.toLowerCase().replace(/[^a-z0-9]/g, "") === "twitter";
export const SHARED_X_RETIRED_MESSAGE =
  "X is no longer offered through the shared account. Reply to X posts with the Mycellios Chrome extension (Integrations → X), or connect your own Composio account.";

export const BROWSER_X_MAX_BYTES = 256 * 1024;
export const BROWSER_X_MAX_POSTS = 25;
export const BROWSER_X_MAX_TEXT_CHARS = 25_000;
export const BROWSER_X_MAX_MESSAGE_CHARS = 2_000;
export const BROWSER_X_MAX_MEDIA = 8;
/** The existing Mico message input limit (`TaskInboxSendSchema`). */
export const BROWSER_X_MESSAGE_LIMIT = 16_000;
/** The default request when the person wrote nothing besides the mention. */
export const BROWSER_X_EMPTY_REQUEST = "Read this post from X.";
export const BROWSER_X_STATUS_REASONS = ["signed-out", "no-x-agent", "no-model", "server-failed"] as const;
export type BrowserXStatusReason = (typeof BROWSER_X_STATUS_REASONS)[number];
export type BrowserXStatus = { ready: true } | { ready: false; reason: BrowserXStatusReason; hint: string };

export interface BrowserXPost {
  /** The status id, when the page shows one. */
  id?: string;
  name: string;
  handle: string;
  /** ISO time, from the post's datetime attribute or derived from its status id. */
  time?: string;
  url?: string;
  text: string;
  media: string[];
}
export interface BrowserXPayload {
  /** What the person wrote, without the mention. May be empty. */
  message: string;
  /** The page the reply was written on. */
  url: string;
  /** The post the reply answers. */
  post: BrowserXPost;
  /** Posts shown before it, oldest first. */
  earlier: BrowserXPost[];
  /** The same author's posts that continue the answered one. */
  following: BrowserXPost[];
  /** The long-form article text of the answered post, when it is one. */
  article?: string;
}
export interface BrowserXSend {
  clientMessageId: string;
  payload: BrowserXPayload;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class Invalid extends Error {}

function text(value: unknown, max: number, field: string, required = false): string {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") throw new Invalid(field);
  if (value.length > max) throw new Invalid(field);
  if (required && !value.trim()) throw new Invalid(field);
  return value;
}

/** An https address on x.com or twitter.com for a post or page; nothing else is stored as a link. */
export function xAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const ours = host === "x.com" || host === "twitter.com" || host === "www.x.com" || host === "www.twitter.com" || host === "mobile.twitter.com";
    if (url.protocol !== "https:" || !ours || url.username || url.password) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

/** A picture on X's own image host; profile pictures and emoji are never pictures of the post. */
export function xPicture(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 600) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "pbs.twimg.com" || url.username || url.password) return undefined;
    if (/^\/(profile_images|emoji|profile_banners)\//.test(url.pathname)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function post(input: unknown, field: string): BrowserXPost {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Invalid(field);
  const value = input as Record<string, unknown>;
  const handle = text(value.handle, 40, `${field}.handle`).replace(/^@/, "");
  if (handle && !/^\w{1,15}$/.test(handle)) throw new Invalid(`${field}.handle`);
  const id = value.id === undefined ? undefined : text(value.id, 24, `${field}.id`);
  if (id !== undefined && !/^\d{1,24}$/.test(id)) throw new Invalid(`${field}.id`);
  const time = value.time === undefined ? undefined : text(value.time, 40, `${field}.time`);
  if (time !== undefined && Number.isNaN(Date.parse(time))) throw new Invalid(`${field}.time`);
  const media = Array.isArray(value.media) ? value.media : value.media === undefined ? [] : null;
  if (!media || media.length > BROWSER_X_MAX_MEDIA) throw new Invalid(`${field}.media`);
  const url = value.url === undefined ? undefined : xAddress(value.url);
  if (value.url !== undefined && !url) throw new Invalid(`${field}.url`);
  return {
    ...(id ? { id } : {}),
    name: text(value.name, 200, `${field}.name`),
    handle,
    ...(time ? { time: new Date(time).toISOString() } : {}),
    ...(url ? { url } : {}),
    text: text(value.text, BROWSER_X_MAX_TEXT_CHARS, `${field}.text`),
    media: media.map((item) => {
      const picture = xPicture(item);
      if (!picture) throw new Invalid(`${field}.media`);
      return picture;
    }),
  };
}

function posts(input: unknown, field: string): BrowserXPost[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > BROWSER_X_MAX_POSTS) throw new Invalid(field);
  return input.map((item, index) => post(item, `${field}[${index}]`));
}

/** Validates what the extension sent. Throws on anything outside the caps. */
export function parseBrowserXSend(input: unknown): BrowserXSend {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Invalid("body");
  const value = input as Record<string, unknown>;
  if (typeof value.clientMessageId !== "string" || !UUID.test(value.clientMessageId)) throw new Invalid("clientMessageId");
  const raw = value.payload;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Invalid("payload");
  const body = raw as Record<string, unknown>;
  const url = xAddress(body.url);
  if (!url) throw new Invalid("payload.url");
  const payload: BrowserXPayload = {
    message: text(body.message, BROWSER_X_MAX_MESSAGE_CHARS, "payload.message"),
    url,
    post: post(body.post, "payload.post"),
    earlier: posts(body.earlier, "payload.earlier"),
    following: posts(body.following, "payload.following"),
    ...(body.article === undefined ? {} : { article: text(body.article, BROWSER_X_MAX_TEXT_CHARS, "payload.article") }),
  };
  if (1 + payload.earlier.length + payload.following.length > BROWSER_X_MAX_POSTS) throw new Invalid("payload.posts");
  const total =
    payload.message.length +
    [payload.post, ...payload.earlier, ...payload.following].reduce((sum, item) => sum + item.text.length, 0) +
    (payload.article?.length ?? 0);
  if (total > BROWSER_X_MAX_TEXT_CHARS + BROWSER_X_MAX_MESSAGE_CHARS) throw new Invalid("payload.text");
  const media = [payload.post, ...payload.earlier, ...payload.following].reduce((sum, item) => sum + item.media.length, 0);
  if (media > BROWSER_X_MAX_MEDIA) throw new Invalid("payload.media");
  return { clientMessageId: value.clientMessageId.toLowerCase(), payload };
}

const clip = (value: string, max: number) => (max <= 0 ? "" : value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`);
const quote = (value: string) => value.split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join("\n");
const label = (item: BrowserXPost) => {
  const who = [item.name, item.handle ? `@${item.handle}` : ""].filter(Boolean).join(" ");
  return [who, item.time].filter(Boolean).join(", ");
};
function quoted(item: BrowserXPost, budget = Infinity) {
  const head = `${label(item) || "Post"}:`;
  const body = clip(item.text, budget - head.length - 3);
  return `${head}\n${quote(body)}`;
}

/**
 * The text a Mico receives for one post: the reply text (or a default request), earlier posts and the
 * answered post as quotes, the author's continuation, the article, picture addresses, and last the
 * link. When it exceeds `limit`, the answered post, the request and the link stay; the rest is cut
 * in that order: following, earlier, article, pictures.
 */
export function composeXMessage(payload: BrowserXPayload, limit = BROWSER_X_MESSAGE_LIMIT): string {
  const request = clip(payload.message.trim() || BROWSER_X_EMPTY_REQUEST, 4_000);
  const link = `Link to the post: ${payload.post.url ?? payload.url}`;
  const pictures = [...new Set([payload.post, ...payload.earlier, ...payload.following].flatMap((item) => item.media))];
  const sep = "\n\n";
  const fixedOverhead = request.length + link.length + sep.length * 2;
  // The answered post keeps at least a useful part of the room, whatever else was captured.
  const answeredTitle = "Answered post:\n";
  const answered = `${answeredTitle}${quoted(payload.post, Math.max(200, limit - fixedOverhead - answeredTitle.length))}`;
  let room = limit - fixedOverhead - answered.length - sep.length;
  const optional = (title: string, build: (budget: number) => string, fits: boolean) => {
    if (!fits || room <= sep.length + title.length + 8) return "";
    const section = clip(`${title}\n${build(room - sep.length - title.length - 1)}`, room - sep.length);
    room -= section.length + sep.length;
    return section;
  };
  const following = optional(
    "Continuation by the same author:",
    (budget) => clip(payload.following.map((item) => quoted(item)).join("\n\n"), budget),
    payload.following.length > 0,
  );
  const earlier = optional(
    "Earlier posts:",
    (budget) => clip(payload.earlier.map((item) => quoted(item)).join("\n\n"), budget),
    payload.earlier.length > 0,
  );
  const article = optional("Article text:", (budget) => clip(payload.article ?? "", budget), Boolean(payload.article?.trim()));
  const pictureList = optional("Pictures:", (budget) => clip(pictures.map((url) => `- ${url}`).join("\n"), budget), pictures.length > 0);
  return [request, earlier, answered, following, article, pictureList, link]
    .filter(Boolean)
    .join(sep)
    .slice(0, limit);
}
