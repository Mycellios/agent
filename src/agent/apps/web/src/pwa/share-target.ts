import {
  boundSharedText,
  SHARE_ID_PATTERN,
  SHARED_MAX_FILES,
  SHARED_MAX_TOTAL_BYTES,
  sharedFileName,
  type SharedContent,
} from "../lib/shared-content";

/**
 * Web Share Target for the installed PWA. The service worker keeps the shared form
 * in its own cache (never the versioned shell cache) until the app opens it once.
 */
export const SHARE_TARGET_PATH = "share-target";
export const SHARE_CACHE = "mycellios-share-inbox";
export const SHARE_TTL_MS = 10 * 60_000;
const SHARED_AT = "x-mycellios-shared-at";
/** Multipart framing on top of the file bytes; anything larger is refused unread. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;

type ShareCaches = Pick<CacheStorage, "open">;

export function isShareTargetRequest(request: Pick<Request, "method" | "url">, origin: string, prefix: string): boolean {
  if (request.method !== "POST") return false;
  const url = new URL(request.url);
  return url.origin === origin && url.pathname === `${prefix}/${SHARE_TARGET_PATH}`;
}

function entryUrl(origin: string, prefix: string, id: string): string {
  return `${origin}${prefix}/__share/${id}`;
}

/** Bounded copy of the shared form: text fields and up to SHARED_MAX_FILES files. */
export function boundSharedForm(form: FormData): FormData | null {
  const bounded = new FormData();
  for (const key of ["title", "text", "url"] as const) {
    const value = boundSharedText(form.get(key));
    if (value) bounded.set(key, value);
  }
  let total = 0;
  let count = 0;
  for (const entry of form.getAll("files")) {
    if (typeof entry === "string" || count >= SHARED_MAX_FILES) continue;
    if (total + entry.size > SHARED_MAX_TOTAL_BYTES) continue;
    total += entry.size;
    count += 1;
    bounded.append("files", entry, sharedFileName(entry.name));
  }
  return [...bounded.keys()].length ? bounded : null;
}

/** Stores the share and sends the window to the app, which opens the Mico picker. */
export async function storeSharedForm(
  caches: ShareCaches & Pick<CacheStorage, "delete">,
  request: Request,
  origin: string,
  prefix: string,
  now = Date.now(),
  id: string = crypto.randomUUID(),
): Promise<Response> {
  const app = `${origin}${prefix}/app`;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > SHARED_MAX_TOTAL_BYTES + FORM_OVERHEAD_BYTES) {
    return Response.redirect(`${app}?share=rejected`, 303);
  }
  let form: FormData | null;
  try {
    form = boundSharedForm(await request.formData());
  } catch {
    form = null;
  }
  if (!form) return Response.redirect(`${app}?share=rejected`, 303);
  // One pending share at a time: a new one replaces anything not yet opened.
  await caches.delete(SHARE_CACHE);
  const cache = await caches.open(SHARE_CACHE);
  await cache.put(entryUrl(origin, prefix, id), new Response(form, { headers: { [SHARED_AT]: String(now) } }));
  return Response.redirect(`${app}?share=${encodeURIComponent(id)}`, 303);
}

/** Reads a stored share once; expired, missing or malformed entries return null. */
export async function takeSharedContent(
  id: string,
  origin: string,
  prefix: string,
  caches: (ShareCaches & Pick<CacheStorage, "delete">) | undefined =
    typeof globalThis.caches === "undefined" ? undefined : globalThis.caches,
  now = Date.now(),
): Promise<SharedContent | null> {
  if (!caches || !SHARE_ID_PATTERN.test(id)) return null;
  try {
    const response = await (await caches.open(SHARE_CACHE)).match(entryUrl(origin, prefix, id));
    if (!response) return null;
    // Read once: the share leaves browser storage as soon as the app holds it in memory.
    await caches.delete(SHARE_CACHE);
    const sharedAt = Number(response.headers.get(SHARED_AT));
    if (!Number.isFinite(sharedAt) || now - sharedAt > SHARE_TTL_MS || sharedAt - now > 60_000) return null;
    const form = await response.formData();
    const files = form.getAll("files").filter((entry): entry is File => typeof entry !== "string")
      .slice(0, SHARED_MAX_FILES);
    return {
      title: boundSharedText(form.get("title")),
      text: boundSharedText(form.get("text")),
      url: boundSharedText(form.get("url")),
      files,
    };
  } catch {
    return null;
  }
}
