import { MessagingSendError } from "../chat-sdk-surface.js";

export const DISCORD_API_ORIGIN = "https://discord.com/api/v10";
const DISCORD_REQUEST_TIMEOUT_MS = 10_000;
/** Bound every Discord answer we read; none of them is large. */
const DISCORD_RESPONSE_MAX_BYTES = 256 * 1024;

/**
 * Discord error codes a retry cannot fix: unknown channel/user, missing
 * access, cannot DM this user, missing permissions.
 */
const PERMANENT_CODES = new Set([10003, 10013, 50001, 50007, 50013]);

/** A Discord REST failure with only the status and Discord's numeric code (never the body). */
export class DiscordApiError extends Error {
  override readonly name = "DiscordApiError";
  constructor(
    readonly status: number,
    readonly code: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(`Discord request failed (${status}${code === null ? "" : `, code ${code}`})`);
  }
}

export interface DiscordApplication {
  id: string;
  name: string;
  /** The application's Ed25519 public key for interaction signatures. */
  verifyKey: string;
}

/** The few Discord REST calls the channel needs, with the bot token kept here. */
export class DiscordApi {
  constructor(
    private readonly botToken: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async application(): Promise<DiscordApplication> {
    const body = record(await this.request("GET", "/applications/@me"));
    const id = typeof body?.id === "string" ? body.id : "";
    const verifyKey = typeof body?.verify_key === "string" ? body.verify_key : "";
    if (!/^\d{1,20}$/.test(id) || !/^[0-9a-f]{64}$/i.test(verifyKey))
      throw new Error("Discord returned an unexpected application");
    const name = typeof body?.name === "string" && body.name.trim() ? body.name.trim() : "Discord";
    return { id, name: name.slice(0, 100), verifyKey: verifyKey.toLowerCase() };
  }

  async registerCommands(applicationId: string, commands: unknown[]): Promise<void> {
    await this.request("PUT", `/applications/${applicationId}/commands`, commands);
  }

  /** Posts one message; mentions are never parsed from model text. */
  async createMessage(channelId: string, content: string): Promise<string> {
    const body = record(
      await this.request("POST", `/channels/${channelId}/messages`, {
        content,
        allowed_mentions: { parse: [] },
      }),
    );
    if (typeof body?.id !== "string") throw new Error("Discord returned no message id");
    return body.id;
  }

  /** The bot's own user, so the gateway can tell mentions of it and its own posts apart. */
  async currentUser(): Promise<{ id: string; name: string }> {
    const body = record(await this.request("GET", "/users/@me"));
    const id = typeof body?.id === "string" ? body.id : "";
    if (!/^\d{1,20}$/.test(id) || body?.bot !== true)
      throw new Error("Discord returned an unexpected bot user");
    const name = typeof body?.username === "string" && body.username ? body.username : id;
    return { id, name: name.slice(0, 100) };
  }

  /** Where this bot's gateway connection opens; Discord's default when it says nothing usable. */
  async gatewayUrl(): Promise<string> {
    const body = record(await this.request("GET", "/gateway/bot").catch(() => null));
    return typeof body?.url === "string" && body.url.startsWith("wss://")
      ? body.url
      : "wss://gateway.discord.gg";
  }

  /** A server channel or thread's name for the approval prompt; null without access. */
  async channelName(channelId: string): Promise<string | null> {
    if (!/^\d{1,20}$/.test(channelId)) return null;
    const body = record(await this.request("GET", `/channels/${channelId}`));
    return typeof body?.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 100)
      : null;
  }

  /** The DM channel with a user the bot shares a server with. */
  async openDm(userId: string): Promise<string> {
    const body = record(
      await this.request("POST", "/users/@me/channels", { recipient_id: userId }),
    );
    if (typeof body?.id !== "string" || !/^\d{1,20}$/.test(body.id))
      throw new Error("Discord returned no DM channel");
    return body.id;
  }

  private async request(method: string, path: string, json?: unknown): Promise<unknown> {
    const response = await this.fetcher(`${DISCORD_API_ORIGIN}${path}`, {
      method,
      headers: {
        authorization: `Bot ${this.botToken}`,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      redirect: "error",
      signal: AbortSignal.timeout(DISCORD_REQUEST_TIMEOUT_MS),
    });
    const text = await boundedText(response);
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const body = record(parsed);
      const code = typeof body?.code === "number" ? body.code : null;
      const retryAfter =
        typeof body?.retry_after === "number"
          ? body.retry_after
          : Number(response.headers.get("retry-after") ?? NaN);
      throw new DiscordApiError(
        response.status,
        code,
        response.status === 429 && Number.isFinite(retryAfter)
          ? Math.ceil(retryAfter * 1000)
          : null,
      );
    }
    return parsed;
  }
}

/** Map a Discord failure to the outbox's retry policy. */
export function discordSendError(error: unknown): MessagingSendError {
  if (error instanceof DiscordApiError) {
    // 400 is a rejected payload (too long, malformed): resending it cannot succeed.
    const permanent =
      error.status === 400 ||
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404 ||
      (error.code !== null && PERMANENT_CODES.has(error.code));
    return new MessagingSendError(error, { permanent, retryAfterMs: error.retryAfterMs });
  }
  return new MessagingSendError(error, { permanent: false, retryAfterMs: null });
}

async function boundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > DISCORD_RESPONSE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Discord response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
