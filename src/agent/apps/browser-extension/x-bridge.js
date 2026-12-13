// X replies in the service worker (specs/composio-x-extension-parity, phase 2). It answers the X
// content script's status question, keeps the person's replies in the outbox until the server accepts
// them, and registers the content script only while the person has granted x.com access. It reads the
// Mycellios Agent API with the browser's own session and never calls X.
import { chromeStore, createOutbox, OUTBOX_ALARM } from "./x-outbox.js";

export const API = "https://www.mycellios.com/agent/api/browser-x";
export const X_ORIGINS = ["https://x.com/*", "https://twitter.com/*"];
export const SCRIPT_ID = "mycellios-x";
export const SCRIPT_FILES = ["x-selectors.js", "x-reader.js", "x-content.js"];
const REASONS = ["signed-out", "no-x-agent", "no-model", "server-failed"];
const MAX_BODY_CHARS = 240_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUS_CACHE_MS = 3_000;
const headers = { "content-type": "application/json", accept: "application/json", "x-mycellios-extension": "1" };

/** Whether an address is a page of X itself; only those pages may talk to this worker as the X script. */
export function isXAddress(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"].includes(url.hostname);
  } catch {
    return false;
  }
}

const fail = (reason, hint = "") => ({ ready: false, reason, hint });

/** The server's answer to "may a reply be sent now?", always one of the blocked reasons or ready. */
export async function readStatus(fetchImpl = fetch) {
  try {
    // A POST: Chrome sends no Origin on an extension's GET, and the server accepts only the extension's origin.
    const response = await fetchImpl(`${API}/status`, {
      method: "POST",
      body: "{}",
      credentials: "include",
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ready === true) return { ready: true };
    if (body?.ready === false && REASONS.includes(body.reason)) return fail(body.reason, String(body.hint ?? "").slice(0, 200));
    return fail(response.status === 401 ? "signed-out" : "server-failed");
  } catch {
    return fail("server-failed");
  }
}

/** One attempt to hand a reply to the server. See createOutbox for the answer shapes. */
export async function deliverReply(item, { fetchImpl = fetch, online = globalThis.navigator?.onLine } = {}) {
  try {
    const response = await fetchImpl(`${API}/send`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers,
      body: JSON.stringify({ clientMessageId: item.id, payload: item.payload }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ok === true) return { outcome: "delivered" };
    // The server refused it for what it is (malformed, too large): sending it again cannot help.
    if (response.status === 400 || response.status === 413) return { outcome: "rejected", error: body?.error ?? `http_${response.status}` };
    return {
      outcome: "retry",
      error: body?.error ?? `http_${response.status}`,
      // A server error or a refusal that says it got the post may have started the conversation.
      maybeArrived: body?.reached === true || response.status >= 500,
    };
  } catch {
    // Timeouts and broken connections may have happened after the server accepted the request; being
    // offline cannot have.
    return { outcome: "retry", error: "network", maybeArrived: online !== false };
  }
}

const t = (api, key) => api.i18n.getMessage(key) || key;

export function installXBridge(api = chrome) {
  let cached = null;
  const status = () => {
    if (cached && Date.now() - cached.at < STATUS_CACHE_MS) return cached.answer;
    const answer = readStatus();
    cached = { at: Date.now(), answer };
    return answer;
  };

  const NOTICE = { delivered: ["xDeliveredLateTitle", "xDeliveredLateMessage"], dropped: ["xDroppedTitle", "xDroppedMessage"],
    unconfirmed: ["xUnconfirmedTitle", "xUnconfirmedMessage"] };
  async function notify(kind, item) {
    const allowed = await api.permissions.contains({ permissions: ["notifications"] }).catch(() => false);
    if (!allowed) return;
    const post = item.payload?.post;
    const about = [post?.name, post?.handle ? `@${post.handle}` : ""].filter(Boolean).join(" ");
    api.notifications.create(`mycellios-x-${kind}-${item.id}`, {
      type: "basic",
      iconUrl: api.runtime.getURL("icons/icon-128.png"),
      title: t(api, NOTICE[kind]?.[0] ?? "xDroppedTitle"),
      message: `${t(api, NOTICE[kind]?.[1] ?? "xDroppedMessage")}${about ? ` ${about}` : ""}`.slice(0, 200),
    });
  }

  const outbox = createOutbox({
    store: chromeStore(api.storage.local),
    alarms: api.alarms,
    notify,
    deliver: (item) => deliverReply(item),
  });

  const granted = () => api.permissions.contains({ origins: X_ORIGINS }).catch(() => false);

  /** Registers the content script while x.com access is granted, and removes it when it is not. */
  async function syncScripts({ inject = false } = {}) {
    const [allowed, registered] = await Promise.all([
      granted(),
      api.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] }).catch(() => []),
    ]);
    if (!allowed) {
      if (registered.length) await api.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] }).catch(() => {});
      return;
    }
    if (!registered.length) {
      await api.scripting
        .registerContentScripts([
          { id: SCRIPT_ID, matches: X_ORIGINS, js: SCRIPT_FILES, runAt: "document_idle", persistAcrossSessions: true },
        ])
        .catch(() => {});
      inject = true;
    }
    // Tabs opened before the grant never ran the registered script; a second copy stands down by itself.
    if (inject) {
      const tabs = await api.tabs.query({ url: X_ORIGINS }).catch(() => []);
      for (const tab of tabs) {
        if (typeof tab.id !== "number" || tab.incognito) continue;
        api.scripting.executeScript({ target: { tabId: tab.id }, files: SCRIPT_FILES }).catch(() => {});
      }
    }
  }

  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || typeof message?.type !== "string" || !message.type.startsWith("mycellios-x:")) return false;
    const fromX = Boolean(sender.tab) && isXAddress(sender.url ?? sender.tab?.url);
    const fromPanel = typeof sender.url === "string" && sender.url.startsWith(api.runtime.getURL("sidepanel.html"));
    const answer = (work) => {
      work.then(respond, () => respond({ error: "failed" }));
      return true;
    };
    switch (message.type) {
      case "mycellios-x:status":
        return fromX || fromPanel ? answer(status()) : false;
      case "mycellios-x:send": {
        if (!fromX || typeof message.id !== "string" || !UUID.test(message.id)) return false;
        const payload = message.payload;
        if (typeof payload !== "object" || payload === null || JSON.stringify(payload).length > MAX_BODY_CHARS) return false;
        return answer(outbox.enqueue(message.id.toLowerCase(), payload).then(() => ({ queued: true })));
      }
      case "mycellios-x:flush":
        return fromPanel ? answer(outbox.flush({ force: true }).then((left) => ({ left }))) : false;
      case "mycellios-x:state":
        return fromPanel
          ? answer(Promise.all([granted(), status(), outbox.list()]).then(([has, ready, items]) => ({ granted: has, status: ready, waiting: items.length })))
          : false;
      default:
        return false;
    }
  });

  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === OUTBOX_ALARM) outbox.flush().catch(() => {});
  });
  api.permissions.onAdded.addListener((added) => {
    if (added.origins?.some((origin) => X_ORIGINS.includes(origin))) syncScripts({ inject: true }).catch(() => {});
  });
  api.permissions.onRemoved.addListener((removed) => {
    if (removed.origins?.some((origin) => X_ORIGINS.includes(origin))) syncScripts().catch(() => {});
  });
  const boot = () => {
    syncScripts().catch(() => {});
    outbox.flush().catch(() => {});
  };
  api.runtime.onInstalled.addListener(boot);
  api.runtime.onStartup.addListener(boot);
  // The worker also starts to deliver an alarm or message; make sure an overdue outbox is not forgotten.
  boot();
  return { outbox, syncScripts, status };
}
