import type { KeyObject } from "node:crypto";
import type {
  AdapterContext,
  AdapterDescriptor,
  MessagingCapabilities,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingPlatformDescriptor,
  MessagingSendRequest,
  MessagingSendResult,
  MessagingSurface,
} from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { MESSAGING_WEBHOOK_MAX_BODY_BYTES, MessagingSendError } from "../chat-sdk-surface.js";
import { DiscordApi, discordSendError } from "./api.js";
import { DISCORD_MESSAGE_LIMIT } from "./format.js";
import { discordPublicKey, parseDiscordInteraction, verifyDiscordRequest } from "./interactions.js";

export const DISCORD_PROVIDER = "discord";
/** Server channels arrive over the gateway (mentions only) and use channel approval. */
export const DISCORD_CAPABILITIES: MessagingCapabilities = {
  direct: true,
  groups: true,
  receipt: null,
};

/** Discord answers an interaction only if we reply within three seconds. */
const DISCORD_SINK_WAIT_MS = 2_500;
const EPHEMERAL = 1 << 6;
/** When the answer is not ready within Discord's window; the result follows as a DM. */
const CONTROL_PENDING = {
  link: "Checking the code. A confirmation follows here if it is valid.",
  new: "Starting a new conversation.",
  stop: "Stopping.",
} as const;

/** What a connected bot's sealed credential holds. */
export interface DiscordCredential {
  applicationId: string;
  publicKey: string;
  botToken: string;
}

export function serializeDiscordCredential(credential: DiscordCredential): string {
  return JSON.stringify({ v: 1, ...credential });
}

export function parseDiscordCredential(value: string): DiscordCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Invalid Discord credential");
  }
  const record = parsed as Partial<DiscordCredential> & { v?: unknown };
  if (
    record?.v !== 1 ||
    typeof record.applicationId !== "string" ||
    !/^\d{1,20}$/.test(record.applicationId) ||
    typeof record.publicKey !== "string" ||
    typeof record.botToken !== "string" ||
    !record.botToken
  )
    throw new Error("Invalid Discord credential");
  return {
    applicationId: record.applicationId,
    publicKey: record.publicKey,
    botToken: record.botToken,
  };
}

/** The same answer for every refused request, so a probe learns nothing. */
export function discordRejection(): Response {
  return new Response("invalid request signature", { status: 401 });
}

/**
 * One connected Discord bot. Inbound is Discord's signed Interactions
 * endpoint (the `/ask` command in the bot's DMs); outbound posts with the bot
 * token. No Gateway socket is held (specs/agent-discord-channel/spec.md).
 */
export class DiscordMessagingSurface implements MessagingSurface {
  private readonly credential: DiscordCredential;
  private readonly key: KeyObject;
  private readonly api: DiscordApi;
  private sink: ((event: MessagingInboundEvent) => Promise<void>) | undefined;

  constructor(
    credential: string,
    private readonly options: { fetch?: typeof fetch; now?: () => number } = {},
  ) {
    this.credential = parseDiscordCredential(credential);
    this.key = discordPublicKey(this.credential.publicKey);
    this.api = new DiscordApi(this.credential.botToken, options.fetch);
  }

  describe(): AdapterDescriptor<{ providers: string[] }> {
    return {
      id: "discord-interactions",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { providers: [DISCORD_PROVIDER] },
    };
  }

  platforms(): MessagingPlatformDescriptor[] {
    return [{ provider: DISCORD_PROVIDER, capabilities: DISCORD_CAPABILITIES }];
  }

  onInbound(sink: (event: MessagingInboundEvent) => Promise<void>): void {
    this.sink = sink;
  }

  handleWebhook(provider: string, request: Request): Promise<Response> | null {
    if (provider !== DISCORD_PROVIDER) return null;
    return this.webhook(request);
  }

  private async webhook(request: Request): Promise<Response> {
    const body = await verifyDiscordRequest(request, this.key, {
      maxBytes: MESSAGING_WEBHOOK_MAX_BODY_BYTES,
      nowMs: this.options.now?.(),
    });
    if (!body) return discordRejection();
    const interaction = parseDiscordInteraction(body);
    if (!interaction) return discordRejection();
    if (interaction.kind === "ping") return Response.json({ type: 1 });
    // A valid signature from this key names this application; anything else is not ours.
    if (interaction.applicationId !== this.credential.applicationId) return discordRejection();
    if (interaction.kind === "outside_dm")
      return ephemeral("Use /ask in a direct message with this bot.");
    if (interaction.kind === "unsupported") return ephemeral("That command is not supported.");
    if (interaction.kind === "control") {
      // /link, /new and /stop act on the person's linked Mico; only they see the answer.
      let answer: string | null = null;
      await this.deliver({
        type: "message",
        provider: DISCORD_PROVIDER,
        handle: interaction.id,
        threadId: `${DISCORD_PROVIDER}:${interaction.channelId}`,
        isDirect: true,
        from: interaction.userId,
        fromLabel: interaction.userLabel,
        channelName: null,
        participants: [],
        content: interaction.text,
        mediaUrl: null,
        workspaceId: interaction.applicationId,
        conversationKey: interaction.channelId,
        command: interaction.command,
        reply: (text) => {
          answer ??= text.slice(0, DISCORD_MESSAGE_LIMIT);
        },
      });
      return ephemeral(answer ?? CONTROL_PENDING[interaction.command]);
    }

    const event: MessagingInboundMessage = {
      type: "message",
      provider: DISCORD_PROVIDER,
      handle: interaction.id,
      threadId: `${DISCORD_PROVIDER}:${interaction.channelId}`,
      isDirect: true,
      from: interaction.userId,
      fromLabel: interaction.userLabel,
      channelName: null,
      participants: [],
      content: interaction.text,
      mediaUrl: null,
      workspaceId: interaction.applicationId,
      conversationKey: interaction.channelId,
    };
    await this.deliver(event);
    // The request stays visible in the DM; the Mico's reply follows as its own message.
    return Response.json({
      type: 4,
      data: { content: quote(interaction.text), allowed_mentions: { parse: [] } },
    });
  }

  /** Hand the message on, but answer Discord in time even when that is slow. */
  private async deliver(event: MessagingInboundMessage): Promise<void> {
    const delivered = (this.sink?.(event) ?? Promise.resolve()).catch((error: unknown) => {
      getLogger().error("discord inbound delivery failed", error);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      delivered,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DISCORD_SINK_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  async sendToThread(
    request: MessagingSendRequest,
    _context: AdapterContext,
  ): Promise<MessagingSendResult> {
    const channelId = channelOf(request.threadId);
    // Bodies are split before they are queued; never let one oversized row fail forever.
    const content =
      request.body.length > DISCORD_MESSAGE_LIMIT
        ? `${clip(request.body, DISCORD_MESSAGE_LIMIT - 1)}…`
        : request.body;
    if (!content.trim()) throw permanentSendError("Empty Discord message");
    try {
      return { handle: await this.api.createMessage(channelId, content) };
    } catch (error) {
      throw discordSendError(error);
    }
  }

  async openDirectThread(provider: string, address: string): Promise<string> {
    if (provider !== DISCORD_PROVIDER || !/^\d{1,20}$/.test(address))
      throw new Error("Invalid Discord address");
    return `${DISCORD_PROVIDER}:${await this.api.openDm(address)}`;
  }

  async acknowledge(): Promise<void> {
    // Interactions are answered inline; Discord has no separate read receipt for bots.
  }
}

function channelOf(threadId: string): string {
  const match = /^discord:(\d{1,20})$/.exec(threadId);
  if (!match) throw permanentSendError("Invalid Discord thread");
  return match[1]!;
}

function permanentSendError(message: string): MessagingSendError {
  return new MessagingSendError(new Error(message), { permanent: true, retryAfterMs: null });
}

function quote(text: string): string {
  const limit = DISCORD_MESSAGE_LIMIT - 100;
  const clipped = text.length > limit ? `${clip(text, limit)}…` : text;
  return clipped
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function ephemeral(content: string): Response {
  return Response.json({
    type: 4,
    data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
  });
}

/** Cut to at most `limit` UTF-16 units without splitting a surrogate pair. */
function clip(text: string, limit: number): string {
  const end = /[�-�]/.test(text[limit - 1] ?? "") ? limit - 1 : limit;
  return text.slice(0, end);
}
