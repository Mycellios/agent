import type { MessagingInboundMessage } from "@mycellios/adapter-kit";
import { DISCORD_PROVIDER } from "./surface.js";

const SNOWFLAKE = /^\d{1,20}$/;
/** Message types that carry a person's text: DEFAULT and REPLY. */
const PERSON_MESSAGE_TYPES = new Set([0, 19]);
const CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const MAX_TEXT = 6000;

interface GatewayUser {
  id?: unknown;
  username?: unknown;
  global_name?: unknown;
  bot?: unknown;
}

/**
 * A gateway MESSAGE_CREATE for an installed bot as an unscoped inbound message
 * (`discord:<channel>`, as the Interactions path uses). Without the privileged
 * MESSAGE_CONTENT intent Discord sends text only for DMs and messages that mention
 * the bot, which is exactly what is kept: DMs, and server messages that mention or
 * reply to the bot. The bot's own posts, other bots, webhooks and system messages
 * are dropped so two bots cannot loop. Returns null for anything else.
 */
export function discordGatewayMessage(
  data: unknown,
  bot: { userId: string; userName: string; applicationId: string },
  channelName: string | null,
): MessagingInboundMessage | null {
  const raw = record(data);
  if (!raw) return null;
  const id = snowflake(raw.id);
  const channelId = snowflake(raw.channel_id);
  const author = record(raw.author) as GatewayUser | null;
  const authorId = snowflake(author?.id);
  if (!id || !channelId || !author || !authorId) return null;
  if (authorId === bot.userId || author.bot === true || raw.webhook_id !== undefined) return null;
  if (raw.type !== undefined && !PERSON_MESSAGE_TYPES.has(raw.type as number)) return null;
  const guildId = snowflake(raw.guild_id);
  const mentions = (Array.isArray(raw.mentions) ? raw.mentions : []).map(record);
  const repliedTo = snowflake(record(record(raw.referenced_message)?.author)?.id);
  const mentionsBot =
    mentions.some((user) => snowflake(user?.id) === bot.userId) || repliedTo === bot.userId;
  if (guildId && !mentionsBot) return null;

  const names = new Map<string, string>([[bot.userId, bot.userName]]);
  for (const user of mentions) {
    const userId = snowflake(user?.id);
    if (userId && !names.has(userId)) names.set(userId, label(user as GatewayUser) ?? userId);
  }
  // <@id> and <@!id> become @name so the Mico reads who was addressed.
  const text = (typeof raw.content === "string" ? raw.content : "")
    .replace(/<@!?(\d{1,20})>/g, (token, userId: string) =>
      names.has(userId) ? `@${names.get(userId)}` : token,
    )
    .slice(0, MAX_TEXT)
    .trim();
  // Files stay links on the Discord CDN; nothing is downloaded here.
  const files = (Array.isArray(raw.attachments) ? raw.attachments : [])
    .map((file) => record(file)?.url)
    .filter((url): url is string => typeof url === "string" && isCdnUrl(url))
    .slice(0, 10);
  const content = [text, ...files].filter(Boolean).join("\n");
  if (!content) return null;
  return {
    type: "message",
    provider: DISCORD_PROVIDER,
    handle: id,
    threadId: `${DISCORD_PROVIDER}:${channelId}`,
    isDirect: !guildId,
    from: authorId,
    fromLabel: label(author),
    channelName: guildId ? channelName : null,
    participants: [],
    content,
    mediaUrl: files[0] ?? null,
    workspaceId: bot.applicationId,
    conversationKey: channelId,
    ...(guildId ? { mentionsBot: true, kind: "mention" as const, replyThreadId: null } : {}),
  };
}

function label(user: GatewayUser): string | null {
  const value = [user.global_name, user.username].find(
    (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
  );
  return value?.slice(0, 100) ?? null;
}

function isCdnUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && CDN_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function snowflake(value: unknown): string | null {
  return typeof value === "string" && SNOWFLAKE.test(value) ? value : null;
}
