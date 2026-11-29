import { getLogger } from "@mycellios/logging";
import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  ChatInstance,
  FetchOptions,
  FetchResult,
  FileUpload,
  FormattedContent,
  WebhookOptions,
} from "chat";
import { Message, NotImplementedError, parseMarkdown, stringifyMarkdown } from "chat";
import { DISCORD_API_ORIGIN } from "./api.js";
import { DiscordGateway, type DiscordGatewayConnect } from "./discord-gateway.js";
import { DISCORD_MESSAGE_LIMIT } from "./format.js";
import { type DiscordThreadId, decodeDiscordThreadId, encodeDiscordThreadId } from "./thread-id.js";

/**
 * The deployment's own bot (DISCORD_BOT_TOKEN, specs/discord-messaging/spec.md). People's own
 * bots use the Interactions endpoint and their own gateway runtime instead
 * (specs/agent-discord-channel/spec.md); both share Discord's API origin and message limit.
 */
export const DISCORD_API_BASE = DISCORD_API_ORIGIN;
/** Channel names for the approval prompt: bounded, refreshed after a while, failures retried soon. */
const CHANNEL_NAME_ENTRIES = 256;
const CHANNEL_NAME_TTL_MS = 30 * 60_000;
const CHANNEL_NAME_RETRY_MS = 60_000;
/** The default upload limit for a bot in any server or DM. */
export const DISCORD_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
/** Inbound files the Mico may store; larger ones stay links. */
const DISCORD_INBOUND_FILE_MAX_BYTES = 25 * 1024 * 1024;
const DISCORD_CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
/** Message types that carry a person's text: DEFAULT and REPLY. */
const PERSON_MESSAGE_TYPES = new Set([0, 19]);
/** Replayed events after a gateway RESUME are dropped by id before they reach the SDK. */
const RECENT_MESSAGE_IDS = 512;

export interface DiscordTransport {
  /** REST boundary; tests point it at the emulator. */
  fetch?: typeof fetch;
  apiBase?: string;
  /** Gateway boundary; tests point it at the emulator. */
  connect?: DiscordGatewayConnect;
}

export interface DiscordAdapterConfig {
  botToken: string;
  /**
   * Opens the gateway connection that receives DMs and mentions. Only the process that registers
   * the inbound sink may do this: a second connection would receive every event a second time.
   */
  gateway: boolean;
  transport?: DiscordTransport;
}

/** A Discord REST failure without the request (it carries the bot token). */
export class DiscordApiError extends Error {
  override readonly name = "DiscordApiError";
  constructor(
    readonly status: number,
    readonly code: number | null,
    /** Seconds, as the outbox's send-error classification expects. */
    readonly retryAfter: number | null,
  ) {
    super(`Discord API error ${status}${code === null ? "" : ` (${code})`}`);
  }
}

/** Errors a retry cannot fix: a revoked token, no access to the channel, or a person who blocks DMs. */
const PERMANENT_CODES = new Set([10003, 10008, 10013, 50001, 50007, 50013, 50035, 40005]);
export function isDiscordPermanentError(error: unknown): boolean {
  if (!(error instanceof DiscordApiError)) return false;
  if (error.status === 401) return true;
  if (error.code !== null && PERMANENT_CODES.has(error.code)) return true;
  return error.status === 403 || error.status === 404 || error.status === 413;
}

interface DiscordUser {
  id: string;
  username?: string;
  global_name?: string | null;
  bot?: boolean;
}

export interface DiscordMessagePayload {
  id: string;
  channel_id: string;
  guild_id?: string;
  type?: number;
  content?: string;
  timestamp?: string;
  edited_timestamp?: string | null;
  webhook_id?: string;
  author: DiscordUser;
  mentions?: DiscordUser[];
  mention_everyone?: boolean;
  attachments?: {
    id: string;
    filename: string;
    size: number;
    url: string;
    content_type?: string;
    width?: number | null;
    height?: number | null;
  }[];
  referenced_message?: { author?: DiscordUser } | null;
}

/**
 * Discord bot for the Chat SDK: inbound DMs and @-mentions over the gateway (no privileged
 * intents, so channel messages that do not mention the bot never arrive), outbound replies over
 * REST in the same channel or thread. Thread ids are `discord:@me:<channel>` for DMs and
 * `discord:<guild>:<channel>` for server channels and threads, so isDM needs no state.
 */
export class DiscordAdapter implements Adapter<DiscordThreadId, DiscordMessagePayload> {
  readonly name = "discord";
  private chat: ChatInstance | undefined;
  private botId = "";
  private botName = "discord";
  private gateway: DiscordGateway | undefined;
  private readonly recent = new Set<string>();
  private readonly channelNames = new Map<string, { name: string | null; expires: number }>();
  private readonly fetcher: typeof fetch;
  private readonly apiBase: string;

  constructor(private readonly config: DiscordAdapterConfig) {
    this.fetcher = config.transport?.fetch ?? fetch;
    this.apiBase = config.transport?.apiBase ?? DISCORD_API_BASE;
  }

  get userName() {
    return this.botName;
  }
  get botUserId() {
    return this.botId || undefined;
  }

  encodeThreadId = encodeDiscordThreadId;
  decodeThreadId = decodeDiscordThreadId;
  channelIdFromThreadId(threadId: string) {
    return decodeDiscordThreadId(threadId).channelId;
  }
  isDM(threadId: string) {
    return decodeDiscordThreadId(threadId).guildId === null;
  }
  renderFormatted(content: FormattedContent) {
    return stringifyMarkdown(content);
  }

  async initialize(chat: ChatInstance) {
    this.chat = chat;
    const me = await this.request<DiscordUser>("GET", "/users/@me");
    this.botId = me.id;
    this.botName = me.username ?? "discord";
    if (!this.config.gateway || this.gateway) return;
    const gateway = await this.request<{ url?: string }>("GET", "/gateway/bot").catch(() => ({
      url: undefined,
    }));
    this.gateway = new DiscordGateway({
      token: this.config.botToken,
      url:
        typeof gateway.url === "string" && gateway.url.startsWith("wss://")
          ? gateway.url
          : "wss://gateway.discord.gg",
      ...(this.config.transport?.connect ? { connect: this.config.transport.connect } : {}),
      onDispatch: (type, data) => this.dispatch(type, data),
    });
    this.gateway.start();
  }

  /** Stops the gateway; the surface calls this on shutdown and before a failed start is retried. */
  async stopPolling() {
    const gateway = this.gateway;
    this.gateway = undefined;
    await gateway?.stop();
  }

  async disconnect() {
    await this.stopPolling();
    this.recent.clear();
    this.channelNames.clear();
  }

  /** Name of a server channel or thread, cached before its message reaches the surface. */
  cachedChannelName(raw: unknown): string | null {
    const channelId =
      raw && typeof raw === "object" ? (raw as { channel_id?: unknown }).channel_id : undefined;
    return typeof channelId === "string" ? (this.channelNames.get(channelId)?.name ?? null) : null;
  }

  private async channelName(channelId: string): Promise<void> {
    const cached = this.channelNames.get(channelId);
    if (cached && cached.expires > Date.now()) return;
    let name: string | null = null;
    try {
      const channel = await this.request<{ name?: unknown } | null>(
        "GET",
        `/channels/${snowflake(channelId)}`,
        undefined,
        undefined,
        5_000,
      );
      if (typeof channel?.name === "string" && channel.name.trim())
        name = `#${channel.name.trim().slice(0, 100)}`;
    } catch {
      // Without access to the channel the prompt says "a group chat"; retried after a minute.
    }
    this.channelNames.delete(channelId);
    this.channelNames.set(channelId, {
      name,
      expires: Date.now() + (name ? CHANNEL_NAME_TTL_MS : CHANNEL_NAME_RETRY_MS),
    });
    if (this.channelNames.size > CHANNEL_NAME_ENTRIES)
      this.channelNames.delete(this.channelNames.keys().next().value!);
  }

  /** Inbound arrives over the gateway; there is no webhook to verify. */
  async handleWebhook(_request: Request, _options?: WebhookOptions): Promise<Response> {
    return new Response("Discord messages arrive over the gateway", { status: 404 });
  }

  private dispatch(type: string, data: unknown) {
    if (type !== "MESSAGE_CREATE") return;
    const raw = data as DiscordMessagePayload;
    if (!raw || typeof raw.id !== "string" || typeof raw.channel_id !== "string" || !raw.author?.id)
      return;
    // Our own posts, other bots and webhooks never wake a Mico, so two bots cannot loop.
    if (raw.author.id === this.botId || raw.author.bot || raw.webhook_id) return;
    if (raw.type !== undefined && !PERSON_MESSAGE_TYPES.has(raw.type)) return;
    const direct = !raw.guild_id;
    if (!direct && !this.mentionsBot(raw)) return;
    if (this.recent.has(raw.id)) return;
    this.recent.add(raw.id);
    if (this.recent.size > RECENT_MESSAGE_IDS)
      this.recent.delete(this.recent.values().next().value!);
    const chat = this.chat;
    if (!chat) return;
    const threadId = this.encodeThreadId({
      guildId: raw.guild_id ?? null,
      channelId: raw.channel_id,
    });
    // The channel approval prompt names the server channel; DMs need no lookup.
    void (raw.guild_id ? this.channelName(raw.channel_id) : Promise.resolve())
      .then(() => chat.processMessage(this, threadId, this.parseMessage(raw)))
      .catch(() => {
        // The SDK already reports processing errors; content and ids stay out of this log.
        getLogger().warn("discord inbound message was not processed", { provider: "discord" });
      });
  }

  private mentionsBot(raw: DiscordMessagePayload) {
    return (
      Boolean(this.botId) &&
      ((raw.mentions ?? []).some((user) => user.id === this.botId) ||
        raw.referenced_message?.author?.id === this.botId)
    );
  }

  parseMessage(raw: DiscordMessagePayload) {
    const direct = !raw.guild_id;
    const names = new Map((raw.mentions ?? []).map((user) => [user.id, displayName(user)]));
    names.set(this.botId, this.botName);
    // <@id> and <@!id> become @name so the model reads who was addressed.
    const text = (raw.content ?? "").replace(/<@!?(\d{1,20})>/g, (token, id: string) =>
      names.has(id) ? `@${names.get(id)}` : token,
    );
    const author = raw.author;
    const name = displayName(author);
    return new Message<DiscordMessagePayload>({
      id: raw.id,
      threadId: this.encodeThreadId({ guildId: raw.guild_id ?? null, channelId: raw.channel_id }),
      text,
      formatted: parseMarkdown(text),
      raw,
      author: {
        userId: author.id,
        userName: author.username ?? author.id,
        fullName: name,
        isBot: Boolean(author.bot),
        isMe: author.id === this.botId,
      },
      attachments: (raw.attachments ?? []).flatMap((file) => this.attachment(file)),
      isMention: direct || this.mentionsBot(raw),
      metadata: {
        dateSent: new Date(raw.timestamp ?? Date.now()),
        edited: Boolean(raw.edited_timestamp),
      },
    });
  }

  private attachment(
    file: NonNullable<DiscordMessagePayload["attachments"]>[number],
  ): Attachment[] {
    let url: URL;
    try {
      url = new URL(file.url);
    } catch {
      return [];
    }
    if (url.protocol !== "https:" || !DISCORD_CDN_HOSTS.has(url.hostname)) return [];
    const mimeType = file.content_type ?? "application/octet-stream";
    const type = mimeType.startsWith("image/")
      ? "image"
      : mimeType.startsWith("video/")
        ? "video"
        : mimeType.startsWith("audio/")
          ? "audio"
          : "file";
    const fetcher = this.fetcher;
    return [
      {
        type,
        name: file.filename,
        mimeType,
        size: file.size,
        url: file.url,
        ...(file.width ? { width: file.width } : {}),
        ...(file.height ? { height: file.height } : {}),
        // CDN links are signed and public; the file is read only when the Mico stores it.
        ...(file.size <= DISCORD_INBOUND_FILE_MAX_BYTES
          ? {
              fetchData: async () => {
                const response = await fetcher(url, {
                  redirect: "error",
                  signal: AbortSignal.timeout(30_000),
                });
                if (!response.ok) throw new Error("Discord file download failed");
                const data = Buffer.from(await response.arrayBuffer());
                if (data.byteLength > DISCORD_INBOUND_FILE_MAX_BYTES)
                  throw new Error("Discord file is too large");
                return data;
              },
            }
          : {}),
      },
    ];
  }

  async postMessage(threadId: string, message: AdapterPostableMessage) {
    const { channelId } = decodeDiscordThreadId(threadId);
    const sent = await this.request<DiscordMessagePayload>(
      "POST",
      `/channels/${channelId}/messages`,
      outboundBody(message, this.renderFormatted.bind(this)),
      outboundFiles(message),
    );
    return { id: sent.id, threadId, raw: sent };
  }

  async editMessage(threadId: string, messageId: string, message: AdapterPostableMessage) {
    const { channelId } = decodeDiscordThreadId(threadId);
    const sent = await this.request<DiscordMessagePayload>(
      "PATCH",
      `/channels/${channelId}/messages/${snowflake(messageId)}`,
      outboundBody(message, this.renderFormatted.bind(this)),
    );
    return { id: sent.id, threadId, raw: sent };
  }

  async deleteMessage(threadId: string, messageId: string) {
    const { channelId } = decodeDiscordThreadId(threadId);
    await this.request("DELETE", `/channels/${channelId}/messages/${snowflake(messageId)}`);
  }

  async startTyping(threadId: string) {
    const { channelId } = decodeDiscordThreadId(threadId);
    await this.request("POST", `/channels/${channelId}/typing`);
  }

  async addReaction(threadId: string, messageId: string, emoji: unknown) {
    const { channelId } = decodeDiscordThreadId(threadId);
    await this.request(
      "PUT",
      `/channels/${channelId}/messages/${snowflake(messageId)}/reactions/${encodeURIComponent(reactionEmoji(emoji))}/@me`,
    );
  }

  async removeReaction(threadId: string, messageId: string, emoji: unknown) {
    const { channelId } = decodeDiscordThreadId(threadId);
    await this.request(
      "DELETE",
      `/channels/${channelId}/messages/${snowflake(messageId)}/reactions/${encodeURIComponent(reactionEmoji(emoji))}/@me`,
    );
  }

  async openDM(userId: string) {
    const channel = await this.request<{ id: string }>("POST", "/users/@me/channels", {
      recipient_id: snowflake(userId),
    });
    return this.encodeThreadId({ guildId: null, channelId: snowflake(channel.id) });
  }

  /** Oldest first, as the surface expects; at most 100 per Discord request. */
  async fetchMessages(
    threadId: string,
    options: FetchOptions = {},
  ): Promise<FetchResult<DiscordMessagePayload>> {
    const { channelId } = decodeDiscordThreadId(threadId);
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    const query = new URLSearchParams({ limit: String(limit) });
    if (options.cursor) query.set("before", snowflake(options.cursor));
    const page = await this.request<DiscordMessagePayload[]>(
      "GET",
      `/channels/${channelId}/messages?${query}`,
    );
    const messages = (Array.isArray(page) ? page : [])
      .slice()
      .reverse()
      .map((raw) => this.parseMessage(raw));
    return {
      messages,
      ...(messages.length === limit && messages[0] ? { nextCursor: messages[0].id } : {}),
    };
  }

  async fetchThread(): Promise<never> {
    throw new NotImplementedError("Discord thread metadata is not supported");
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    files?: FileUpload[],
    timeoutMs = 10_000,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bot ${this.config.botToken}`,
      "User-Agent": "DiscordBot (https://mycellios.com, 1)",
    };
    let payload: BodyInit | undefined;
    if (files?.length) {
      const form = new FormData();
      form.set(
        "payload_json",
        JSON.stringify({
          ...(body as object),
          attachments: files.map((file, id) => ({ id, filename: file.filename })),
        }),
      );
      files.forEach((file, index) => {
        const blob =
          file.data instanceof Blob
            ? file.data
            : new Blob(
                [file.data instanceof ArrayBuffer ? file.data : new Uint8Array(file.data)],
                file.mimeType ? { type: file.mimeType } : {},
              );
        if (blob.size > DISCORD_UPLOAD_MAX_BYTES) throw new DiscordApiError(413, 40005, null);
        form.set(`files[${index}]`, blob, file.filename);
      });
      payload = form;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await this.fetcher(`${this.apiBase}${path}`, {
      method,
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const record =
        parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      const retryAfter =
        typeof record.retry_after === "number"
          ? record.retry_after
          : Number(response.headers.get("retry-after")) || null;
      throw new DiscordApiError(
        response.status,
        typeof record.code === "number" ? record.code : null,
        response.status === 429 ? retryAfter : null,
      );
    }
    return parsed as T;
  }
}

function displayName(user: DiscordUser) {
  return user.global_name || user.username || user.id;
}

/** Snowflakes are decimal ids; anything else never reaches a request path. */
function snowflake(value: string) {
  if (!/^\d{1,20}$/.test(value)) throw new Error("Invalid Discord id");
  return value;
}

const REACTION_NAMES: Record<string, string> = {
  eyes: "👀",
  white_check_mark: "✅",
  thumbsup: "👍",
};
function reactionEmoji(emoji: unknown) {
  const name =
    typeof emoji === "string"
      ? emoji
      : emoji && typeof emoji === "object" && "name" in emoji
        ? String((emoji as { name: unknown }).name)
        : "";
  return REACTION_NAMES[name] ?? (name || "👀");
}

/**
 * Discord renders Markdown itself. Mentions in the Mico's text never ping anyone: a reply cannot
 * reach @everyone, a role or a person the model named.
 */
function outboundBody(
  message: AdapterPostableMessage,
  render: (content: FormattedContent) => string,
) {
  const content =
    typeof message === "string"
      ? message
      : "markdown" in message
        ? message.markdown
        : "raw" in message
          ? message.raw
          : "ast" in message
            ? render(message.ast)
            : "";
  if (content.length > DISCORD_MESSAGE_LIMIT) throw new DiscordApiError(400, 50035, null);
  return { content, allowed_mentions: { parse: [] } };
}

function outboundFiles(message: AdapterPostableMessage): FileUpload[] {
  if (typeof message === "string" || !("files" in message) || !Array.isArray(message.files))
    return [];
  return message.files;
}
