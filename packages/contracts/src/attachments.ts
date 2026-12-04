/** Default for deployments and clients connected to older servers. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/**
 * Attachments per message. Files upload as separate artifacts, so this bounds the
 * composer and the reference list, not the request body. Twenty matches what other
 * chat clients accept for a batch of documents.
 */
export const ATTACHMENT_MAX_COUNT = 20;
/** Shared photo preparation policy for web and mobile composers. */
export const ATTACHMENT_IMAGE_MAX_EDGE = 1_600;
export const ATTACHMENT_IMAGE_QUALITY = 0.7;
export const ARTIFACT_NAME_MAX_LENGTH = 255;
export const ARTIFACT_DESCRIPTION_MAX_LENGTH = 280;
/** Base64 expands payload by 4/3; cap before decode to reject oversize uploads cheaply. */
export const ATTACHMENT_MAX_BASE64_LENGTH = Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4;

export const ATTACHMENT_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export const ATTACHMENT_AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
] as const;

/** Word documents (.docx). The web previews them as sanitized HTML converted in the browser. */
export const ATTACHMENT_DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Excel workbooks (.xlsx). Attached as a file; previews stay a download, never parsed HTML. */
export const ATTACHMENT_XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const ATTACHMENT_FILE_MIME_TYPES = [
  ...ATTACHMENT_AUDIO_MIME_TYPES,
  "video/mp4",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "application/json",
  "application/zip",
  ATTACHMENT_DOCX_MIME_TYPE,
  ATTACHMENT_XLSX_MIME_TYPE,
] as const;

export const ATTACHMENT_ALLOWED_MIME_TYPES = [
  ...ATTACHMENT_IMAGE_MIME_TYPES,
  ...ATTACHMENT_FILE_MIME_TYPES,
] as const;

/** Stored type of a file outside the known list: always downloaded, never previewed. */
export const ATTACHMENT_OPAQUE_MIME_TYPE = "application/octet-stream";

/** Every type an attachment is stored with: the known list plus the opaque type. */
export const ATTACHMENT_STORED_MIME_TYPES = [
  ...ATTACHMENT_ALLOWED_MIME_TYPES,
  ATTACHMENT_OPAQUE_MIME_TYPE,
] as const;

/** Attachments accept any well-formed type; these lists only drive previews and warnings. */
export type AttachmentMimeType = string;

const ATTACHMENT_MIME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

export function isAcceptableAttachmentMimeType(mimeType: string): boolean {
  return (
    mimeType.length <= 255 &&
    mimeType === mimeType.trim() &&
    ATTACHMENT_MIME_PATTERN.test(mimeType)
  );
}

export function isAttachmentImageMimeType(mimeType: string): boolean {
  return (ATTACHMENT_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function isAttachmentAudioMimeType(mimeType: string): boolean {
  return (ATTACHMENT_AUDIO_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function isAllowedAttachmentMimeType(
  mimeType: string,
): mimeType is (typeof ATTACHMENT_ALLOWED_MIME_TYPES)[number] {
  return (ATTACHMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function validateThreadsSendInput(input: {
  text?: string;
  artifactIds?: string[];
}): boolean {
  const text = input.text?.trim() ?? "";
  const artifactIds = input.artifactIds ?? [];
  return Boolean(text || artifactIds.length);
}

/** Effective per-file upload limit advertised in me/bootstrap. */
export function attachmentMaxBytes(config?: { maxUploadSizeBytes?: number } | null): number {
  return config?.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;
}

export function attachmentSizeLabel(maxBytes: number): string {
  return `${maxBytes / (1024 * 1024)} MiB`;
}
