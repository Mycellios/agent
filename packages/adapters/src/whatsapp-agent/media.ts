import type { WhatsAppAgentMediaType } from "./api.js";

/** Largest jpeg/png the service accepts as an image. */
export const WHATSAPP_AGENT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Largest video, audio or document. */
export const WHATSAPP_AGENT_FILE_MAX_BYTES = 16 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

/** The file extension for a MIME type (parameters ignored), `bin` when unknown. */
export function whatsappAgentExtension(mimeType: string | undefined): string {
  const base = (mimeType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  return EXTENSIONS[base] ?? "bin";
}

/**
 * How an outbound file is sent: jpeg/png as an image, mp4/3gp as a video, audio as audio and
 * everything else (WebP, GIF, PDF, …) as a document the person can open.
 */
export function whatsappAgentMediaKind(mimeType: string): WhatsAppAgentMediaType {
  const base = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  if (base === "image/jpeg" || base === "image/png") return "image";
  if (base === "video/mp4" || base === "video/3gpp") return "video";
  if (base.startsWith("audio/")) return "audio";
  return "document";
}

/** The size ceiling for a file sent as `kind`. */
export function whatsappAgentMaxBytes(kind: WhatsAppAgentMediaType): number {
  return kind === "image" ? WHATSAPP_AGENT_IMAGE_MAX_BYTES : WHATSAPP_AGENT_FILE_MAX_BYTES;
}
