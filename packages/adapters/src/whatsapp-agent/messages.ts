import type { MessagingInboundAttachment, MessagingInboundMessage } from "@mycellios/adapter-kit";
import { whatsappAgentExtension } from "./media.js";

export const WHATSAPP_AGENT_PROVIDER = "whatsapp-agent";
/** The sender id the service gives (`user:<digits>`); also what a reply is addressed to. */
export const WHATSAPP_AGENT_SENDER = /^[A-Za-z0-9._:+-]{1,128}$/;
/** Messages older than this are not answered. */
export const WHATSAPP_AGENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT = 8_000;
const MEDIA_TYPES = ["image", "audio", "video", "document", "sticker"] as const;
type MediaType = (typeof MEDIA_TYPES)[number];
const DEFAULT_NAMES: Record<MediaType, string> = {
  image: "image",
  audio: "audio",
  video: "video",
  document: "document",
  sticker: "sticker",
};

/**
 * One page of updates as unscoped inbound messages (`whatsapp-agent:<sender>`), in the order
 * the service delivered them. Reactions, messages older than a day, kinds with nothing to
 * read (location, contacts, …) and malformed entries are dropped; a person's text and files
 * are kept. Files are fetched only when the attachment is read, through `fetchMedia`.
 */
export function whatsappAgentMessages(
  page: unknown,
  options: {
    workspaceId: string;
    fetchMedia: (mediaId: string) => Promise<Uint8Array>;
    now?: number;
  },
): MessagingInboundMessage[] {
  const now = options.now ?? Date.now();
  const events: MessagingInboundMessage[] = [];
  for (const entry of array(record(page)?.entry)) {
    for (const change of array(record(entry)?.changes)) {
      const value = record(record(change)?.value);
      if (!value) continue;
      const names = contactNames(value.contacts);
      for (const raw of array(value.messages)) {
        const event = convert(raw, names, options, now);
        if (event) events.push(event);
      }
    }
  }
  return events;
}

function convert(
  raw: unknown,
  names: { byId: Map<string, string>; only: string | null },
  options: { workspaceId: string; fetchMedia: (mediaId: string) => Promise<Uint8Array> },
  now: number,
): MessagingInboundMessage | null {
  const message = record(raw);
  const id = text(message?.id);
  const from = text(message?.from);
  const type = text(message?.type);
  if (!message || !id || !from || !type || !WHATSAPP_AGENT_SENDER.test(from)) return null;
  if (!/^[A-Za-z0-9._=+/-]{1,256}$/.test(id) || type === "reaction") return null;
  const seconds = Number(message.timestamp);
  if (
    message.timestamp !== undefined &&
    Number.isFinite(seconds) &&
    now - seconds * 1000 > WHATSAPP_AGENT_MAX_AGE_MS
  )
    return null;

  let content = "";
  const attachments: MessagingInboundAttachment[] = [];
  if (type === "text") {
    content = text(record(message.text)?.body) ?? "";
  } else if (MEDIA_TYPES.includes(type as MediaType)) {
    const media = record(message[type]);
    const mediaId = text(media?.id);
    if (!media || !mediaId) return null;
    content = text(media.caption) ?? "";
    const mimeType = text(media.mime_type) ?? "application/octet-stream";
    attachments.push({
      name: attachmentName(type as MediaType, media, mimeType),
      mimeType,
      fetch: () => options.fetchMedia(mediaId),
    });
  } else {
    return null;
  }
  content = [...content].slice(0, MAX_TEXT).join("").trim();
  if (!content && attachments.length === 0) return null;
  return {
    type: "message",
    provider: WHATSAPP_AGENT_PROVIDER,
    handle: id,
    threadId: `${WHATSAPP_AGENT_PROVIDER}:${from}`,
    isDirect: true,
    from,
    fromLabel: names.byId.get(from) ?? names.only,
    channelName: null,
    participants: [],
    content,
    mediaUrl: null,
    ...(attachments.length ? { attachments } : {}),
    workspaceId: options.workspaceId,
    conversationKey: from,
  };
}

function attachmentName(type: MediaType, media: Record<string, unknown>, mimeType: string): string {
  // A sender-chosen name never carries a path separator or a control character.
  const filename = [...(text(media.filename) ?? "")]
    .map((char) =>
      char === "\\" || char === "/" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
        ? "_"
        : char,
    )
    .slice(0, 120)
    .join("")
    .trim();
  if (filename) return filename;
  const extension = whatsappAgentExtension(mimeType);
  return type === "audio" && media.voice === true
    ? `voice-message.${extension}`
    : `${DEFAULT_NAMES[type]}.${extension}`;
}

/** Sender names by id; a lone contact also names a message whose id it does not repeat. */
function contactNames(contacts: unknown): { byId: Map<string, string>; only: string | null } {
  const byId = new Map<string, string>();
  const all: string[] = [];
  for (const contact of array(contacts)) {
    const entry = record(contact);
    const name = text(record(entry?.profile)?.name)?.slice(0, 100);
    if (!name) continue;
    all.push(name);
    const id = text(entry?.wa_id);
    if (id) byId.set(id, name);
  }
  return { byId, only: all.length === 1 ? all[0]! : null };
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
