const CHAT_ID = "[a-zA-Z0-9_-]{1,160}";
const CHAT_PATH = new RegExp(`^/app(?:/(?:g/)?${CHAT_ID})?$`);
const BOT_PATH = new RegExp(`^/app/${CHAT_ID}$`);
const ID = new RegExp(`^${CHAT_ID}$`);

export function notificationTarget(value: unknown, origin: string, base: string): string | null {
  if (typeof value !== "string" || value.length > 800) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password || url.hash ||
      !url.pathname.startsWith(`${base}/app`) || !CHAT_PATH.test(url.pathname.slice(base.length))) return null;
    if (url.searchParams.has("followUps")) {
      const space = url.searchParams.get("noticeSpace");
      return url.pathname === base + "/app" && space && ID.test(space) &&
        url.searchParams.size === 4 && url.searchParams.get("space") === space &&
        url.searchParams.get("settings") === "proactivity" && url.searchParams.get("followUps") === "list"
        ? url.href : null;
    }
    if (url.searchParams.has("look") && (!url.searchParams.has("noticeSpace") || url.searchParams.has("m") ||
      !BOT_PATH.test(url.pathname.slice(base.length)))) return null;
    for (const [key, id] of url.searchParams) {
      if (!["task", "noticeSpace", "m", "look"].includes(key) || !ID.test(id) ||
        url.searchParams.getAll(key).length !== 1) return null;
    }
    return url.href;
  } catch {
    return null;
  }
}
