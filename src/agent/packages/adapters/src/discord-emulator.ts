import type { MessagingPlatform } from "./chat-sdk-surface.js";
import { DISCORD_API_ORIGIN } from "./discord/api.js";
import type { DiscordMessagePayload, DiscordTransport } from "./discord/discord-adapter.js";
import type { DiscordGatewayConnect } from "./discord/discord-gateway.js";
import { messagingPlatformsFromEnv } from "./messaging-platforms.js";

const API = "https://discord.emulator.test/api/v10";
const GATEWAY = "wss://gateway.emulator.test";

export interface DiscordEmulatorSend {
  channelId: string;
  content: string;
  files: string[];
  allowedMentions: unknown;
}

export interface DiscordEmulatorInbound {
  channelId: string;
  /** Absent for a DM. */
  guildId?: string;
  authorId: string;
  authorName?: string;
  content: string;
  /** Adds the bot to `mentions` (as Discord does for `<@bot>`). */
  mentionBot?: boolean;
  bot?: boolean;
  webhook?: boolean;
  type?: number;
  id?: string;
  attachments?: DiscordMessagePayload["attachments"];
}

/**
 * Deterministic Discord boundary: answers the REST calls the adapter makes over an injected
 * fetch, plays the gateway (Hello, READY/RESUMED, heartbeat ACKs) over an injected connect, and
 * dispatches MESSAGE_CREATE events. Nothing reaches Discord.
 */
export class DiscordEmulator {
  botToken: string;
  readonly botId: string;
  readonly botName: string;
  readonly applicationId: string;
  /** The application's Ed25519 public key (hex), as GET /applications/@me reports it. */
  readonly verifyKey: string;
  /** Server channel names GET /channels/{id} answers with; others are refused (no access). */
  readonly channels = new Map<string, string>();
  readonly channelLookups: string[] = [];
  /** The last command set registered with PUT /applications/{id}/commands. */
  commands: unknown[] | null = null;
  readonly sent: DiscordEmulatorSend[] = [];
  readonly typing: string[] = [];
  readonly reactions: string[] = [];
  readonly dmChannels = new Map<string, string>();
  /** Gateway frames the client sent (identify, resume, heartbeats), parsed. */
  readonly frames: { op: number; d: unknown }[] = [];
  readonly connections: string[] = [];
  readonly files = new Map<string, Uint8Array>();
  heartbeatInterval = 45_000;
  /** When false, heartbeats get no ACK (a zombie connection). */
  ackHeartbeats = true;
  private failures: { status: number; code?: number; retryAfter?: number }[] = [];
  private handlers: Parameters<DiscordGatewayConnect>[1] | undefined;
  private sequence = 0;
  private messageId = 1_000;
  private sessions = 0;

  constructor(
    options: {
      botToken?: string;
      botId?: string;
      botName?: string;
      applicationId?: string;
      verifyKey?: string;
    } = {},
  ) {
    this.botToken = options.botToken ?? "discord-emulator-token";
    this.botId = options.botId ?? "900000000000000001";
    this.botName = options.botName ?? "mico-bot";
    this.applicationId = options.applicationId ?? this.botId;
    this.verifyKey = options.verifyKey ?? "ab".repeat(32);
  }

  /** Reset Token in the developer portal: the old token stops working at once. */
  rotateToken(token: string) {
    this.botToken = token;
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname === "cdn.discordapp.com") {
      const data = this.files.get(url.pathname);
      return data ? new Response(Buffer.from(data)) : new Response("missing", { status: 404 });
    }
    // The deployment bot uses the emulator base; owners' bots call Discord's real origin.
    const base = [API, DISCORD_API_ORIGIN].find((origin) => url.href.startsWith(origin));
    if (!base) throw new Error(`Discord emulator received unexpected URL ${url.origin}`);
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Bot ${this.botToken}`)
      return Response.json({ message: "401: Unauthorized", code: 0 }, { status: 401 });
    const path = url.pathname.slice(new URL(base).pathname.length);
    const method = init?.method?.toUpperCase() ?? "GET";
    if (method === "GET" && path === "/users/@me")
      return Response.json({ id: this.botId, username: this.botName, bot: true });
    if (method === "GET" && path === "/gateway/bot")
      return Response.json({ url: GATEWAY, shards: 1 });
    if (method === "GET" && path === "/applications/@me")
      return Response.json({
        id: this.applicationId,
        name: this.botName,
        verify_key: this.verifyKey,
      });
    const commands = /^\/applications\/(\d+)\/commands$/.exec(path);
    if (commands && method === "PUT") {
      if (commands[1] !== this.applicationId)
        return Response.json({ message: "Unknown Application", code: 10002 }, { status: 404 });
      const { body } = await readBody(init?.body);
      this.commands = Array.isArray(body) ? body : [];
      return Response.json(this.commands);
    }
    const channel = /^\/channels\/(\d+)$/.exec(path);
    if (channel && method === "GET") {
      this.channelLookups.push(channel[1]!);
      const name = this.channels.get(channel[1]!);
      return name
        ? Response.json({ id: channel[1], type: 0, name })
        : Response.json({ message: "Missing Access", code: 50001 }, { status: 403 });
    }
    const failure = method !== "GET" ? this.failures.shift() : undefined;
    if (failure) {
      return Response.json(
        {
          message: "emulated failure",
          code: failure.code ?? 0,
          ...(failure.retryAfter ? { retry_after: failure.retryAfter } : {}),
        },
        { status: failure.status },
      );
    }
    let match = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (match && method === "POST") {
      const { body, files } = await readBody(init?.body);
      const id = String(++this.messageId);
      this.sent.push({
        channelId: match[1]!,
        content: String(body.content ?? ""),
        files,
        allowedMentions: body.allowed_mentions,
      });
      return Response.json({
        id,
        channel_id: match[1],
        content: body.content,
        author: { id: this.botId, bot: true },
      });
    }
    match = /^\/channels\/(\d+)\/typing$/.exec(path);
    if (match && method === "POST") {
      this.typing.push(match[1]!);
      return new Response(null, { status: 204 });
    }
    match = /^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/.exec(path);
    if (match && method === "PUT") {
      this.reactions.push(`${match[2]}:${decodeURIComponent(match[3]!)}`);
      return new Response(null, { status: 204 });
    }
    if (path === "/users/@me/channels" && method === "POST") {
      const { body } = await readBody(init?.body);
      const recipient = String(body.recipient_id ?? "");
      const channel =
        this.dmChannels.get(recipient) ??
        String(800_000_000_000_000_000n + BigInt(this.dmChannels.size + 1));
      this.dmChannels.set(recipient, channel);
      return Response.json({ id: channel, type: 1 });
    }
    return Response.json({ message: "404: Not Found", code: 0 }, { status: 404 });
  };

  readonly connect: DiscordGatewayConnect = (url, handlers) => {
    this.connections.push(url);
    this.handlers = handlers;
    queueMicrotask(() => this.frame({ op: 10, d: { heartbeat_interval: this.heartbeatInterval } }));
    return {
      send: (data) => {
        const frame = JSON.parse(data) as { op: number; d: unknown };
        this.frames.push(frame);
        if (frame.op === 1 && this.ackHeartbeats) this.frame({ op: 11 });
        if (frame.op === 2) {
          this.sessions += 1;
          this.frame({
            op: 0,
            t: "READY",
            s: ++this.sequence,
            d: {
              session_id: `session-${this.sessions}`,
              resume_gateway_url: `${GATEWAY}/resume`,
              user: { id: this.botId, username: this.botName, bot: true },
            },
          });
        }
        if (frame.op === 6) this.frame({ op: 0, t: "RESUMED", s: ++this.sequence, d: {} });
      },
      close: () => {
        if (this.handlers === handlers) this.handlers = undefined;
      },
    };
  };

  transport(): DiscordTransport {
    return { fetch: this.fetch, apiBase: API, connect: this.connect };
  }

  /** The platform as the API mounts it, with the gateway open. */
  platform(options: { gateway?: boolean } = {}): MessagingPlatform {
    const [platform] = messagingPlatformsFromEnv(
      { discordBotToken: this.botToken },
      { pollInboundMessages: options.gateway ?? true, discordTransport: this.transport() },
    );
    if (!platform) throw new Error("Discord platform did not mount");
    return platform;
  }

  /** Makes the next non-GET REST calls fail with these statuses, in order. */
  failNext(...failures: { status: number; code?: number; retryAfter?: number }[]) {
    this.failures.push(...failures);
  }

  /** Sends MESSAGE_CREATE over the live gateway and returns the message id. */
  dispatchMessage(input: DiscordEmulatorInbound): string {
    const id = input.id ?? String(++this.messageId);
    const payload: DiscordMessagePayload = {
      id,
      channel_id: input.channelId,
      ...(input.guildId ? { guild_id: input.guildId } : {}),
      type: input.type ?? 0,
      content: input.content,
      timestamp: new Date(1_700_000_000_000).toISOString(),
      author: {
        id: input.authorId,
        username: input.authorName ?? `user${input.authorId}`,
        ...(input.bot ? { bot: true } : {}),
      },
      mentions: input.mentionBot ? [{ id: this.botId, username: this.botName, bot: true }] : [],
      ...(input.webhook ? { webhook_id: "700000000000000001" } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
    };
    this.frame({ op: 0, t: "MESSAGE_CREATE", s: ++this.sequence, d: payload });
    return id;
  }

  /** Replays an event after a resume, as Discord does for missed events. */
  replay(frame: { t: string; d: unknown }) {
    this.frame({ op: 0, ...frame, s: ++this.sequence });
  }

  /** Discord closing the connection with this code. */
  closeGateway(code: number) {
    const handlers = this.handlers;
    this.handlers = undefined;
    handlers?.close(code);
  }

  /** Discord asking the client to reconnect (op 7). */
  requestReconnect() {
    this.frame({ op: 7, d: null });
  }

  get connected() {
    return Boolean(this.handlers);
  }

  private frame(frame: Record<string, unknown>) {
    this.handlers?.message(JSON.stringify(frame));
  }
}

async function readBody(
  body: BodyInit | null | undefined,
): Promise<{ body: Record<string, unknown>; files: string[] }> {
  if (body instanceof FormData) {
    const payload = body.get("payload_json");
    const files = [...body.entries()].flatMap(([key, value]) =>
      key.startsWith("files[") && typeof value !== "string" ? [value.name] : [],
    );
    return { body: typeof payload === "string" ? JSON.parse(payload) : {}, files };
  }
  return { body: typeof body === "string" && body ? JSON.parse(body) : {}, files: [] };
}
