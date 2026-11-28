/**
 * Content the phone's share sheet handed to the app (installed PWA or Android host).
 * It only ever becomes an editable draft; nothing here sends a message.
 */
export type SharedContent = {
  title: string;
  text: string;
  url: string;
  files: File[];
};

export const SHARED_TEXT_MAX_LENGTH = 32_000;
/** Same as ATTACHMENT_MAX_COUNT; the composer still applies its own admission. */
export const SHARED_MAX_FILES = 20;
export const SHARED_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const SHARED_FILE_NAME_MAX_LENGTH = 255;
/** Share ids are random UUIDs minted by the service worker or the Android host. */
export const SHARE_ID_PATTERN = /^[a-zA-Z0-9-]{8,64}$/;

export function boundSharedText(value: unknown, max = SHARED_TEXT_MAX_LENGTH): string {
  return typeof value === "string" ? value.slice(0, max).trim() : "";
}

export function sharedFileName(value: string, fallback = "shared-file"): string {
  // eslint-disable-next-line no-control-regex
  const name = value.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim();
  return (name || fallback).slice(0, SHARED_FILE_NAME_MAX_LENGTH);
}

export function hasSharedContent(content: SharedContent): boolean {
  return Boolean(content.title || content.text || content.url || content.files.length);
}

/**
 * One draft block: apps often repeat the title or link inside the text, so
 * those parts are added only when the text does not already contain them.
 */
export function sharedDraftText(content: Pick<SharedContent, "title" | "text" | "url">): string {
  const text = content.text.trim();
  const parts: string[] = [];
  const title = content.title.trim();
  const url = content.url.trim();
  if (title && !text.includes(title)) parts.push(title);
  if (text) parts.push(text);
  if (url && !text.includes(url)) parts.push(url);
  return parts.join("\n").slice(0, SHARED_TEXT_MAX_LENGTH);
}
