import { androidHostNotice, androidHostRequest, takeAndroidShareOffer } from "./android-host";
import {
  boundSharedText,
  SHARE_ID_PATTERN,
  SHARED_MAX_FILES,
  SHARED_MAX_TOTAL_BYTES,
  sharedFileName,
  type SharedContent,
} from "./shared-content";

/** Matches SharePolicy.FILE_MAX_BYTES in the Android host. */
export const ANDROID_SHARE_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Base64 of one native chunk stays below the page's 64 KiB message bound. */
const CHUNK_BASE64_MAX_LENGTH = 60_000;
const MIME_TYPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i;

type ShareFileMeta = { name: string; type: string; size: number };
export type AndroidShareMeta = { id: string; title: string; text: string; files: ShareFileMeta[] };

/** Validates the host's metadata: bounded text and a bounded list of file sizes and names. */
export function parseAndroidShare(id: string, raw: string): AndroidShareMeta | null {
  if (!SHARE_ID_PATTERN.test(id) || raw.length > 65_536) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const files: ShareFileMeta[] = [];
  let total = 0;
  for (const entry of Array.isArray(record.files) ? record.files.slice(0, SHARED_MAX_FILES) : []) {
    if (!entry || typeof entry !== "object") continue;
    const { name, type, size } = entry as Record<string, unknown>;
    if (typeof name !== "string" || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) continue;
    if (size > ANDROID_SHARE_FILE_MAX_BYTES || total + size > SHARED_MAX_TOTAL_BYTES) continue;
    total += size;
    files.push({
      name: sharedFileName(name),
      type: typeof type === "string" && MIME_TYPE.test(type) ? type.toLowerCase() : "",
      size,
    });
  }
  const meta = { id, title: boundSharedText(record.title), text: boundSharedText(record.text), files };
  return meta.title || meta.text || files.length ? meta : null;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function readFile(shareId: string, index: number, meta: ShareFileMeta): Promise<File> {
  const parts: Uint8Array[] = [];
  let offset = 0;
  while (offset < meta.size) {
    const chunk = await androidHostRequest("share-read", { share: shareId, file: index, offset }, "share-data");
    if (!chunk || chunk.length > CHUNK_BASE64_MAX_LENGTH) throw new Error("Invalid shared file chunk.");
    const bytes = decodeBase64(chunk);
    if (!bytes.length || offset + bytes.length > meta.size) throw new Error("Invalid shared file chunk.");
    parts.push(bytes);
    offset += bytes.length;
  }
  return new File(parts as BlobPart[], meta.name, { type: meta.type });
}

/**
 * Takes the share Android offered to this chat page, pulls each file in bounded chunks and
 * releases the native copy. Files that cannot be read are reported by name and left out.
 */
export async function takeAndroidShare(): Promise<{ content: SharedContent; failed: string[] } | null> {
  const offer = takeAndroidShareOffer();
  if (!offer) return null;
  const meta = parseAndroidShare(offer.id, offer.meta);
  if (!meta) {
    androidHostNotice("share-done", { share: offer.id });
    return null;
  }
  const files: File[] = [];
  const failed: string[] = [];
  try {
    for (const [index, file] of meta.files.entries()) {
      try { files.push(await readFile(meta.id, index, file)); }
      catch { failed.push(file.name); }
    }
  } finally {
    androidHostNotice("share-done", { share: meta.id });
  }
  return { content: { title: meta.title, text: meta.text, url: "", files }, failed };
}
