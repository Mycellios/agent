/** A DM has no guild; a server channel or thread carries its guild so isDM needs no lookup. */
export interface DiscordThreadId {
  guildId: string | null;
  channelId: string;
}

const SNOWFLAKE = /^\d{1,20}$/;

export function encodeDiscordThreadId({ guildId, channelId }: DiscordThreadId): string {
  if (!SNOWFLAKE.test(channelId) || (guildId !== null && !SNOWFLAKE.test(guildId)))
    throw new Error("Invalid Discord id");
  return `discord:${guildId ?? "@me"}:${channelId}`;
}

export function decodeDiscordThreadId(threadId: string): DiscordThreadId {
  const [prefix, guild, channel, ...rest] = threadId.split(":");
  if (prefix !== "discord") throw new Error(`Invalid thread ID prefix: ${prefix}`);
  if (
    rest.length ||
    !channel ||
    !SNOWFLAKE.test(channel) ||
    !guild ||
    (guild !== "@me" && !SNOWFLAKE.test(guild))
  )
    throw new Error("Invalid Discord thread ID");
  return { guildId: guild === "@me" ? null : guild, channelId: channel };
}
