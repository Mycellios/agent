import type { KeyObject } from "node:crypto";
import { createPublicKey, verify } from "node:crypto";

/** Discord signs `timestamp + raw body`; older or future posts are refused. */
export const DISCORD_SIGNATURE_MAX_SKEW_SECONDS = 300;

/** The one slash command a connected bot registers (bot DMs only). */
export const DISCORD_ASK_COMMAND = "ask";
export const DISCORD_ASK_OPTION = "message";
/** Discord caps a string option at 6,000 characters. */
export const DISCORD_ASK_MAX_LENGTH = 6000;

/** Interaction types and contexts this adapter understands. */
export const DISCORD_INTERACTION_PING = 1;
export const DISCORD_INTERACTION_COMMAND = 2;
export const DISCORD_CONTEXT_BOT_DM = 1;

// DER prefix of an Ed25519 SubjectPublicKeyInfo; Discord hands out the raw 32 bytes.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** A Discord application public key (64 hex characters) as a Node key object. */
export function discordPublicKey(hex: string): KeyObject {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("Invalid Discord public key");
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(hex, "hex")]),
    format: "der",
    type: "spki",
  });
}

/** Reads at most `maxBytes` of the body as raw bytes; null when it is larger. */
export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Verifies a Discord Interactions request before anything parses it. Returns
 * the raw body only when the Ed25519 signature over `timestamp + body` matches
 * the application's key and the timestamp is fresh; every failure is null so
 * callers answer all of them the same way.
 */
export async function verifyDiscordRequest(
  request: Request,
  publicKey: KeyObject,
  options: { maxBytes: number; nowMs?: number },
): Promise<Buffer | null> {
  if (request.method !== "POST") return null;
  const signature = request.headers.get("x-signature-ed25519") ?? "";
  const timestamp = request.headers.get("x-signature-timestamp") ?? "";
  if (!/^[0-9a-f]{128}$/i.test(signature) || !/^\d{1,12}$/.test(timestamp)) return null;
  const nowSeconds = (options.nowMs ?? Date.now()) / 1000;
  if (Math.abs(nowSeconds - Number(timestamp)) > DISCORD_SIGNATURE_MAX_SKEW_SECONDS) return null;
  const body = await readBoundedBytes(request, options.maxBytes);
  if (!body) return null;
  try {
    const signed = Buffer.concat([Buffer.from(timestamp, "utf8"), body]);
    return verify(null, signed, publicKey, Buffer.from(signature, "hex")) ? body : null;
  } catch {
    return null;
  }
}

/** The fields of a verified interaction that the channel uses. */
export type DiscordInteraction =
  | { kind: "ping" }
  | {
      kind: "ask";
      id: string;
      applicationId: string;
      channelId: string;
      userId: string;
      userLabel: string | null;
      text: string;
    }
  /** A command outside a bot DM (a server channel, a group DM). */
  | { kind: "outside_dm"; applicationId: string }
  | { kind: "unsupported"; applicationId: string | null };

const SNOWFLAKE = /^\d{1,20}$/;

/** Parses an already verified interaction body; never trusts unknown shapes. */
export function parseDiscordInteraction(body: Buffer): DiscordInteraction | null {
  let payload: unknown;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  const root = record(payload);
  if (!root) return null;
  if (root.type === DISCORD_INTERACTION_PING) return { kind: "ping" };
  const applicationId = snowflake(root.application_id);
  if (root.type !== DISCORD_INTERACTION_COMMAND || !applicationId)
    return { kind: "unsupported", applicationId };
  const data = record(root.data);
  if (data?.name !== DISCORD_ASK_COMMAND) return { kind: "unsupported", applicationId };
  // A bot DM carries `user` and no guild; server use carries `member` and a guild id.
  if (
    root.guild_id !== undefined ||
    (root.context !== undefined && root.context !== DISCORD_CONTEXT_BOT_DM)
  )
    return { kind: "outside_dm", applicationId };
  const user = record(root.user);
  const id = snowflake(root.id);
  const channelId = snowflake(root.channel_id) ?? snowflake(record(root.channel)?.id);
  const userId = snowflake(user?.id);
  if (!id || !channelId || !userId || user?.bot === true)
    return { kind: "unsupported", applicationId };
  const option = (Array.isArray(data.options) ? data.options : [])
    .map(record)
    .find((entry) => entry?.name === DISCORD_ASK_OPTION);
  const text =
    typeof option?.value === "string" ? option.value.slice(0, DISCORD_ASK_MAX_LENGTH).trim() : "";
  if (!text) return { kind: "unsupported", applicationId };
  const label = [user?.global_name, user?.username].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  return {
    kind: "ask",
    id,
    applicationId,
    channelId,
    userId,
    userLabel: label?.slice(0, 100) ?? null,
    text,
  };
}

/** The command body registered with `PUT /applications/{id}/commands`. */
export function discordCommandDefinitions() {
  return [
    {
      name: DISCORD_ASK_COMMAND,
      type: 1,
      description: "Send a message to the Mico connected to this bot",
      // Guild install (the bot joins a server you are in); usable only in its DMs.
      integration_types: [0],
      contexts: [DISCORD_CONTEXT_BOT_DM],
      options: [
        {
          type: 3,
          name: DISCORD_ASK_OPTION,
          description: "What to send",
          required: true,
          max_length: DISCORD_ASK_MAX_LENGTH,
        },
      ],
    },
  ];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function snowflake(value: unknown): string | null {
  return typeof value === "string" && SNOWFLAKE.test(value) ? value : null;
}
